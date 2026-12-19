import { blitCachedSprite } from "./cache.js";
import { clamp, dampedSpring, darkBackgroundShadows, packRgba, rotZXY } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { createStage } from "./stage.js";
import type {
  FrameSource,
  Light,
  OutlineOptions,
  RenderView,
  ShadingModel,
  ShadowInstance,
  ShadowOptions,
  SpanSprite,
  Stage,
  TurntableCache,
  Vec2,
  Volume,
} from "./types.js";

/**
 * Pre-project an instance's ground shadow once into unique integer pixel offsets
 * (`dx, dy, level` triples, level 2 = near, 1 = far) relative to the stage anchor
 * `(round(originX + bx'), round(originY + by' * squash))`, for reuse via `ShadowOptions.baked`.
 * Matches `drawProjectedShadow` exactly when the anchor is an integer pixel. `inst.bx/by/bz` are
 * relative to the anchor (i.e. exclude the entity's world position).
 */
export function bakeShadowPoints(
  inst: ShadowInstance,
  { squash = 0.68, shiftX = 0.40, shiftY = 0.22, stride: strideOverride }: Pick<ShadowOptions, "squash" | "shiftX" | "shiftY" | "stride"> = {},
): Int16Array {
  const { vol, M, bx, by, bz, sliceSpread = 1.0, spreadZ0 = 0.0, swayX = 0.0, swayY = 0.0, swayPow = 1.85 } = inst;
  const surf = vol.surf;
  const stride = strideOverride != null && strideOverride >= 1 ? Math.floor(strideOverride) : (surf.count > 2200 ? 2 : 1);
  const hasSway = Math.abs(swayX) > 0.02 || Math.abs(swayY) > 0.02;
  const invH = 1.0 / Math.max(1, vol.h - 1);
  const seen = new Map<number, number>();
  for (let k = 0; k < surf.count; k += stride) {
    const lx = surf.x[k], ly = surf.y[k], lz = surf.z[k];
    let wx = bx + M[0] * lx + M[1] * ly + M[2] * lz;
    let wy = by + M[3] * lx + M[4] * ly + M[5] * lz;
    let wz = bz + M[6] * lx + M[7] * ly + M[8] * lz;
    if (hasSway) {
      const kSw = Math.pow(lz * invH, swayPow);
      wx += swayX * kSw; wy += swayY * kSw;
    }
    if (sliceSpread > 1.01) wz = spreadZ0 + (wz - spreadZ0) * sliceSpread;
    wz = Math.max(0, wz);
    const dx = Math.round(wx + wz * shiftX);
    const dy = Math.round((wy + wz * shiftY) * squash);
    // Offsets are packed into 16 bits; anything this far away can never land on a stage anyway.
    if (dx < -32767 || dx > 32767 || dy < -32767 || dy > 32767) continue;
    const key = (dx + 32768) * 65536 + (dy + 32768);
    const val = wz < 9 ? 2 : 1;
    const prev = seen.get(key);
    if (prev === undefined || val > prev) seen.set(key, val);
  }
  const out = new Int16Array(seen.size * 3);
  let o = 0;
  for (const [key, val] of seen) {
    out[o++] = Math.floor(key / 65536) - 32768;
    out[o++] = (key % 65536) - 32768;
    out[o++] = val;
  }
  return out;
}

/**
 * Look up the span-sprite pixel at offset (dx, dy): returns its baked relative depth, or null when
 * uncovered. Sets `spanInk` when the pixel is outline ink (covers what's behind but isn't pickable).
 */
let spanInk = false;
function spanDepthAt(sp: SpanSprite, dx: number, dy: number): number | null {
  if (dx < sp.minDx || dx > sp.maxDx || dy < sp.minDy || dy > sp.maxDy) return null;
  const { runs, runCount, flags, dz } = sp;
  let off = 0;
  for (let r = 0; r < runCount; r++) {
    const ro = r * 3, len = runs[ro + 2], ry = runs[ro];
    if (ry === dy) {
      const k = dx - runs[ro + 1];
      if (k >= 0 && k < len) {
        spanInk = !!flags && !(flags[off + k] & 1);
        return dz[off + k];
      }
    }
    off += len;
  }
  return null;
}

export interface CameraBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface CameraOptions {
  x?: number;
  y?: number;
  squash?: number;
  lift?: number;
  followFreq?: number;
  followZeta?: number;
  bounds?: CameraBounds | null;
}

export interface Camera2D {
  x: number;
  y: number;
  vx: number;
  vy: number;
  squash: number;
  lift: number;
  sinE: number;
  cosE: number;
  bounds: CameraBounds | null;
  /** Integer-locked world origin and sub-pixel remainder for jitter-free art-pixel panning. */
  quantizedOrigin(aw: number, ah: number, scale: number): { originX: number; originY: number; offsetX: number; offsetY: number };
  project(wx: number, wy: number, wz: number, aw: number, ah: number): { x: number; y: number; depth: number };
  unproject(sx: number, sy: number, wz: number, aw: number, ah: number): Vec2;
  depthOf(wy: number, wz: number): number;
  follow(targetX: number, targetY: number, dt: number): void;
  snap(targetX: number, targetY: number): void;
}

export function createCamera({
  x = 0,
  y = 0,
  squash = 0.68,
  lift = 1.0,
  followFreq = 3.2,
  followZeta = 0.92,
  bounds = null,
}: CameraOptions = {}): Camera2D {
  const elev = Math.asin(clamp(squash, 0.2, 1.0));
  const sinE = Math.sin(elev);
  const cosE = Math.cos(elev);

  const cam: Camera2D = {
    x, y, vx: 0, vy: 0, squash, lift, sinE, cosE, bounds,
    quantizedOrigin(aw, ah, scale) {
      const sy = cam.y * cam.squash;
      const ix = Math.floor(cam.x);
      const iy = Math.floor(sy);
      return {
        originX: Math.floor(aw * 0.5) - ix,
        originY: Math.floor(ah * 0.5) - iy,
        offsetX: -(cam.x - ix) * scale,
        offsetY: -(sy - iy) * scale,
      };
    },
    project(wx, wy, wz, aw, ah) {
      return {
        x: aw * 0.5 + (wx - cam.x),
        y: ah * 0.5 + (wy - cam.y) * cam.squash - wz * cam.lift,
        depth: wy * cam.cosE + wz * cam.sinE,
      };
    },
    unproject(sx, sy, wz, aw, ah) {
      const wx = sx - aw * 0.5 + cam.x;
      const wy = (sy - ah * 0.5 + wz * cam.lift) / cam.squash + cam.y;
      return [wx, wy];
    },
    depthOf(wy, wz) {
      return wy * cam.cosE + wz * cam.sinE;
    },
    follow(targetX, targetY, dt) {
      [cam.x, cam.vx] = dampedSpring(cam.x, cam.vx, targetX, dt, followFreq, followZeta);
      [cam.y, cam.vy] = dampedSpring(cam.y, cam.vy, targetY, dt, followFreq, followZeta);
      if (cam.bounds) {
        cam.x = clamp(cam.x, cam.bounds.minX, cam.bounds.maxX);
        cam.y = clamp(cam.y, cam.bounds.minY, cam.bounds.maxY);
      }
    },
    snap(targetX, targetY) {
      cam.x = cam.bounds ? clamp(targetX, cam.bounds.minX, cam.bounds.maxX) : targetX;
      cam.y = cam.bounds ? clamp(targetY, cam.bounds.minY, cam.bounds.maxY) : targetY;
      cam.vx = 0;
      cam.vy = 0;
    },
  };
  return cam;
}

export interface SceneEntityInput {
  id: string;
  /**
   * Source voxels. Drawn live when the entity has no `cache`, or when it is pitched, rolled,
   * swaying or exploded. With a `cache`, it is still used to cast the ground shadow.
   */
  volume?: Volume;
  /**
   * Pre-rendered turntable sprite used while the entity only yaws. Cached entities are pickable
   * and keep emissive flags. If `volume` is also set they cast a ground shadow, which assumes the
   * cache's renderFn draws the volume pivot at the cache anchor with the scene camera's squash
   * (as in the README). Grounded entities (`z = 0`) reuse one baked shadow per cache step
   * (about 3 µs per entity); set `shadow: false` to skip it. Caches without `quantize` fall back to
   * per-voxel shadows at the raw yaw, which may sit up to half a step off the sprite.
   */
  cache?: TurntableCache;
  /**
   * Animated frames (e.g. a flipbook from `ply2d/anim`): the entity draws `frames.volume`. The scene
   * doesn't advance it; call `frames.update(dt)` in your game loop. Animated entities draw live.
   */
  frames?: FrameSource;
  x?: number;
  y?: number;
  z?: number;
  yaw?: number;
  pitch?: number;
  roll?: number;
  radius?: number;
  shadow?: boolean;
  visible?: boolean;
  swayX?: number;
  swayY?: number;
  sliceSpread?: number;
  data?: Record<string, unknown>;
}

export interface SceneEntity {
  id: string;
  /** Numeric part ID written into `stage.idBuf` (1..511) for pixel-exact picking. */
  pickId: number;
  volume?: Volume;
  cache?: TurntableCache;
  frames?: FrameSource;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  radius: number;
  shadow: boolean;
  visible: boolean;
  swayX: number;
  swayY: number;
  sliceSpread: number;
  data: Record<string, unknown>;
}

export interface SceneOptions {
  background?: number;
  squash?: number;
  lift?: number;
  light?: Light;
  outline?: boolean;
  outlineOpts?: OutlineOptions;
  shadows?: boolean;
  /**
   * Packed ground-shadow colours `[near, far]`. Default: 0.1.x colours on light and transparent
   * backgrounds, a darker tone of the background on dark opaque ones.
   */
  shadowColors?: [near: number, far: number];
  planeHysteresis?: number;
  /**
   * Cel-shading model for the default light (ignored when `light` is given; set `light.shading` instead).
   * Cached entities keep whatever light their cache's renderFn used, so give the cache the same model.
   */
  shading?: ShadingModel;
  /** Use entities' baked ambient occlusion when present (default `true`). */
  ao?: boolean;
  /**
   * Runs at the end of every `render()` (after `onAfterOutlines`), e.g. `(st) => applyBloom(st)`.
   * `view` is the frame's projection, for `applyLighting` from `ply2d/lights`.
   */
  postProcess?: (stage: Stage, view: RenderView) => void;
}

export interface Scene {
  stage: Stage;
  camera: Camera2D;
  light: Light;
  background: number;
  outline: boolean;
  outlineOpts?: OutlineOptions;
  shadows: boolean;
  /**
   * Packed ground-shadow colours `[near, far]`. Default: 0.1.x colours on light and transparent
   * backgrounds, a darker tone of the background on dark opaque ones.
   */
  shadowColors?: [near: number, far: number];
  planeHysteresis: number;
  ao: boolean;
  postProcess?: (stage: Stage, view: RenderView) => void;
  add(input: SceneEntityInput): SceneEntity;
  remove(id: string): boolean;
  get(id: string): SceneEntity | undefined;
  list(): SceneEntity[];
  clear(): void;
  pick(artX: number, artY: number): SceneEntity | null;
  render(opts?: { scale?: number; onBeforeEntities?: (stage: Stage, originX: number, originY: number) => void; onAfterOutlines?: (stage: Stage, originX: number, originY: number) => void }): { offsetX: number; offsetY: number; originX: number; originY: number };
  resize(aw: number, ah: number): void;
}

/** Maximum simultaneous entities per scene: `idBuf` packs a 9-bit part ID above a 7-bit slice ID. */
export const MAX_SCENE_ENTITIES = 511;

export function createScene(aw: number, ah: number, opts: SceneOptions = {}): Scene {
  const squash = opts.squash ?? 0.68;
  const lift = opts.lift ?? 1.0;
  let stage = createStage(aw, ah);
  const camera = createCamera({ squash, lift });
  const light = opts.light ?? makeLight([-0.52, -0.40, 0.75], squash, opts.shading ? { shading: opts.shading } : undefined);
  const entities = new Map<string, SceneEntity>();
  // Baked cached-entity shadows per volume for the current camera squash, keyed by quantized yaw.
  // Reset when squash changes; capped so a cache whose quantize() doesn't quantize can't grow it forever.
  const shadowBake = new WeakMap<Volume, { sq: number; ver: number; byYaw: Map<number, Int16Array> }>();
  const bakedShadowFor = (vol: Volume, qYaw: number, M: ReturnType<typeof rotZXY>, bx: number, by: number, bz: number, sq: number): Int16Array => {
    let entry = shadowBake.get(vol);
    const ver = vol.version ?? 0;
    if (!entry || entry.sq !== sq || entry.ver !== ver) { entry = { sq, ver, byYaw: new Map() }; shadowBake.set(vol, entry); }
    let pts = entry.byYaw.get(qYaw);
    if (!pts) {
      if (entry.byYaw.size >= 1024) entry.byYaw.clear();
      pts = bakeShadowPoints({ vol, M, bx, by, bz }, { squash: sq });
      entry.byYaw.set(qYaw, pts);
    }
    return pts;
  };
  const byPickId = new Map<number, SceneEntity>();
  let nextPickId = 1;
  // Cached sprites drawn in the last render(), back to front, for lazy picking.
  // Pooled records (reused every frame); only the first `cachedCount` are current.
  const cachedDraws: Array<{ entity: SceneEntity; sp: SpanSprite; cx: number; cy: number; depth: number }> = [];
  let cachedCount = 0;
  let cachedHadLive = false;

  const allocPickId = (): number => {
    for (let tries = 0; tries < MAX_SCENE_ENTITIES; tries++) {
      const candidate = nextPickId;
      nextPickId = nextPickId >= MAX_SCENE_ENTITIES ? 1 : nextPickId + 1;
      if (!byPickId.has(candidate)) return candidate;
    }
    throw new RangeError(
      `createScene supports at most ${MAX_SCENE_ENTITIES} entities at once (pick IDs are 9-bit); ` +
      `remove entities or batch static props into one volume or cache`,
    );
  };

  const scene: Scene = {
    get stage() { return stage; },
    set stage(s: Stage) { stage = s; },
    camera,
    light,
    background: opts.background ?? packRgba(244, 242, 236),
    outline: opts.outline ?? true,
    outlineOpts: opts.outlineOpts,
    shadows: opts.shadows ?? true,
    shadowColors: opts.shadowColors,
    planeHysteresis: opts.planeHysteresis ?? 0,
    ao: opts.ao ?? true,
    postProcess: opts.postProcess,
    add(input) {
      if (entities.has(input.id)) {
        scene.remove(input.id);
      }
      const pickId = allocPickId();
      const v0 = input.frames?.volume ?? input.volume;
      const defaultR = v0 ? Math.max(v0.w, v0.l) * 0.5 : 8;
      const entity: SceneEntity = {
        id: input.id,
        pickId,
        volume: input.volume,
        cache: input.cache,
        frames: input.frames,
        x: input.x ?? 0,
        y: input.y ?? 0,
        z: input.z ?? 0,
        yaw: input.yaw ?? 0,
        pitch: input.pitch ?? 0,
        roll: input.roll ?? 0,
        radius: input.radius ?? defaultR,
        shadow: input.shadow ?? true,
        visible: input.visible ?? true,
        swayX: input.swayX ?? 0,
        swayY: input.swayY ?? 0,
        sliceSpread: input.sliceSpread ?? 1,
        data: input.data ? { ...input.data } : {},
      };
      entities.set(entity.id, entity);
      byPickId.set(pickId, entity);
      return entity;
    },
    remove(id) {
      const e = entities.get(id);
      if (!e) return false;
      entities.delete(id);
      byPickId.delete(e.pickId);
      return true;
    },
    get(id) { return entities.get(id); },
    list() { return Array.from(entities.values()); },
    clear() {
      entities.clear();
      byPickId.clear();
      nextPickId = 1;
    },
    pick(artX, artY) {
      const hit = stage.pick(artX, artY);
      // A visible live pixel keeps its id; cached blits write id 0 wherever they win.
      if (hit) return byPickId.get(hit.partId) ?? null;
      if (cachedCount === 0) return null;
      const ix = Math.floor(artX), iy = Math.floor(artY);
      if (ix < 0 || iy < 0 || ix >= stage.aw || iy >= stage.ah) return null;
      // Resolve cached sprites lazily (zero per-frame cost): with live entities present the blit was
      // depth-tested, so the deepest-in-front solid sprite pixel won; otherwise the last drawn won.
      let best: SceneEntity | null = null, bestDepth = -Infinity;
      if (!cachedHadLive) {
        // Unsorted opaque writes: the last drawn sprite covering the pixel wins; its ink hides what's below.
        for (let k = cachedCount - 1; k >= 0; k--) {
          const d = cachedDraws[k];
          if (spanDepthAt(d.sp, ix - d.cx, iy - d.cy) === null) continue;
          best = spanInk ? null : d.entity;
          break;
        }
      } else {
        // Depth-tested writes in draw order: the strictly nearer pixel wins, ties keep the earlier draw.
        // Ink pixels compete with their baked depth but aren't pickable.
        for (let k = 0; k < cachedCount; k++) {
          const d = cachedDraws[k];
          const dz = spanDepthAt(d.sp, ix - d.cx, iy - d.cy);
          if (dz === null) continue;
          // Compare in float32 like the blit did against zBuf.
          const z = Math.fround(d.depth + dz);
          if (z > bestDepth) { bestDepth = z; best = spanInk ? null : d.entity; }
        }
        // Anything else that wrote depth with id 0 (hooks, fx, terrain) may still cover the winner.
        if (best && stage.zBuf[iy * stage.aw + ix] !== bestDepth) best = null;
      }
      return best && scene.get(best.id) === best ? best : null;
    },
    render({ scale = 1, onBeforeEntities, onAfterOutlines } = {}) {
      const q = camera.quantizedOrigin(stage.aw, stage.ah, scale);
      stage.clear(scene.background);
      if (onBeforeEntities) onBeforeEntities(stage, q.originX, q.originY);

      const shadowList: ShadowInstance[] = [];
      const bakedList: Array<{ x: number; y: number; points: Int16Array }> = [];
      const liveList: Array<{ entity: SceneEntity; vol: Volume; M: ReturnType<typeof rotZXY>; bx: number; by: number; bz: number }> = [];
      const cachedList: SceneEntity[] = [];

      for (const e of entities.values()) {
        if (!e.visible) continue;
        if (e.cache && !e.frames && Math.abs(e.pitch) < 1e-4 && Math.abs(e.roll) < 1e-4 && e.sliceSpread <= 1.01 && Math.abs(e.swayX) < 0.02 && Math.abs(e.swayY) < 0.02) {
          cachedList.push(e);
          // Cached sprites still cast a ground shadow when the source volume is known (see the
          // `SceneEntityInput.cache` docs for the assumptions). Grounded entities (z = 0) with a
          // quantizing cache reuse a per-step baked shadow; others project voxel by voxel.
          if (scene.shadows && e.shadow && e.volume) {
            const qYaw = e.cache.quantize ? e.cache.quantize(e.yaw) : e.yaw;
            const Mc = rotZXY(qYaw, 0, 0);
            const [cpx, cpy, cpz] = e.volume.pivot;
            const rbx = -(Mc[0] * cpx + Mc[1] * cpy + Mc[2] * cpz);
            const rby = -(Mc[3] * cpx + Mc[4] * cpy + Mc[5] * cpz);
            const rbz = -(Mc[6] * cpx + Mc[7] * cpy + Mc[8] * cpz);
            if (e.cache.quantize && e.z === 0) {
              bakedList.push({
                x: q.originX + e.x,
                y: q.originY + e.y * camera.squash,
                points: bakedShadowFor(e.volume, qYaw, Mc, rbx, rby, rbz, camera.squash),
              });
            } else {
              // Snap the entity anchor to the same integer pixel the sprite blits at, so the shadow
              // doesn't shift by a pixel when an entity leaves z = 0.
              const ax = Math.round(q.originX + e.x) - q.originX;
              const ay = Math.round(q.originY + e.y * camera.squash) - q.originY;
              shadowList.push({ vol: e.volume, M: Mc, bx: ax + rbx, by: ay / camera.squash + rby, bz: e.z + rbz });
            }
          }
          continue;
        }
        const vol = e.frames ? e.frames.volume : e.volume;
        if (!vol) continue;
        const M = rotZXY(e.yaw, e.pitch, e.roll);
        const [px, py, pz] = vol.pivot;
        const bx = e.x - (M[0] * px + M[1] * py + M[2] * pz);
        const by = e.y - (M[3] * px + M[4] * py + M[5] * pz);
        const bz = e.z - (M[6] * px + M[7] * py + M[8] * pz);
        liveList.push({ entity: e, vol, M, bx, by, bz });
        if (scene.shadows && e.shadow) {
          shadowList.push({ vol, M, bx, by, bz, swayX: e.swayX, swayY: e.swayY, sliceSpread: e.sliceSpread });
        }
      }

      if (shadowList.length > 0 || bakedList.length > 0) {
        const dark = scene.shadowColors ?? darkBackgroundShadows(scene.background);
        drawProjectedShadow(stage, shadowList, {
          originX: q.originX, originY: q.originY, squash: camera.squash, baked: bakedList,
          ...(dark ? { nearCol: dark[0], farCol: dark[1] } : {}),
        });
      }
      const drawCtx = {
        originX: q.originX,
        originY: q.originY,
        squash: camera.squash,
        lift: camera.lift,
        light: scene.light,
        planeHysteresis: scene.planeHysteresis,
        ao: scene.ao,
      };
      for (const item of liveList) {
        drawVolumeInverse(stage, item.vol, {
          M: item.M, bx: item.bx, by: item.by, bz: item.bz,
          partId: item.entity.pickId,
          swayX: item.entity.swayX,
          swayY: item.entity.swayY,
          sliceSpread: item.entity.sliceSpread,
        }, drawCtx);
      }
      if (scene.outline) applyOutlines(stage, scene.outlineOpts);

      cachedCount = 0;
      const hasLiveAny = liveList.length > 0;
      if (cachedList.length > 0) {
        cachedList.sort((a, b) => camera.depthOf(a.y, a.z) - camera.depthOf(b.y, b.z));
        const hasLive = liveList.length > 0;
        // Once something in this frame may have set emissive flags (an emissive cached sprite, or a hook),
        // later cached blits must clear the flags they cover or bloom would glow from the wrong sprite.
        let emiDirty = !!onBeforeEntities;
        for (const e of cachedList) {
          if (!e.cache) continue;
          const sp = e.cache.get(e.yaw);
          const sx = q.originX + e.x;
          const sy = q.originY + e.y * camera.squash - e.z * camera.lift;
          const bd = camera.depthOf(e.y, e.z);
          blitCachedSprite(stage, sp, sx, sy, bd, { ignoreZ: !hasLive, writeMeta: emiDirty });
          if (sp.hasEmissive) emiDirty = true;
          let rec = cachedDraws[cachedCount];
          if (!rec) { rec = { entity: e, sp, cx: 0, cy: 0, depth: 0 }; cachedDraws.push(rec); }
          rec.entity = e; rec.sp = sp; rec.cx = Math.round(sx); rec.cy = Math.round(sy); rec.depth = bd;
          cachedCount++;
        }
      }
      cachedHadLive = hasLiveAny;
      if (onAfterOutlines) onAfterOutlines(stage, q.originX, q.originY);
      if (scene.postProcess) scene.postProcess(stage, { originX: q.originX, originY: q.originY, squash: camera.squash, lift: camera.lift, sinE: scene.light.sinE, cosE: scene.light.cosE });
      return q;
    },
    resize(newAw, newAh) {
      if (newAw === stage.aw && newAh === stage.ah) return;
      const old = stage;
      stage = createStage(newAw, newAh);
      if (old.gbuf) old.gbuf.rebind(stage); // keep ply2d/lights working after a resize
      cachedCount = 0;
    },
  };
  return scene;
}

/**
 * Push overlapping orthographic bodies apart in 2D screen space (prevents actors at different
 * heights from appearing to pass through each other).
 */
export function resolveOverlaps2D(
  bodies: Array<{ x: number; y: number; radius: number; fixed?: boolean }>,
  { squash = 0.68, iterations = 2, padding = 0 }: { squash?: number; iterations?: number; padding?: number } = {},
): number {
  let contacts = 0;
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];
      for (let j = i + 1; j < bodies.length; j++) {
        const b = bodies[j];
        if (a.fixed && b.fixed) continue;
        const dx = b.x - a.x;
        const dy = (b.y - a.y) * squash;
        const minD = a.radius + b.radius + padding;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD) continue;
        contacts++;
        const d = Math.sqrt(d2) || 1e-4;
        const push = (minD - d) / d;
        const px = dx * push;
        const py = (dy * push) / squash;
        if (a.fixed) {
          b.x += px; b.y += py;
        } else if (b.fixed) {
          a.x -= px; a.y -= py;
        } else {
          a.x -= px * 0.5; a.y -= py * 0.5;
          b.x += px * 0.5; b.y += py * 0.5;
        }
      }
    }
  }
  return contacts;
}

export interface FixedLoop {
  readonly running: boolean;
  start(): void;
  stop(): void;
  step(dt: number): void;
}

/**
 * Fixed-timestep game loop (`requestAnimationFrame`) with accumulator clamping so tab switches
 * never produce giant physics jumps.
 */
export function createLoop(
  onTick: (dt: number, elapsed: number) => void,
  onRender: (alpha: number, elapsed: number) => void,
  { fixedDt = 1 / 60, maxFrameDt = 0.1 }: { fixedDt?: number; maxFrameDt?: number } = {},
): FixedLoop {
  let rafId = 0;
  let running = false;
  let lastMs = 0;
  let accum = 0;
  let elapsed = 0;

  const advance = (frameDt: number) => {
    accum += clamp(frameDt, 0, maxFrameDt);
    while (accum >= fixedDt - 1e-9) {
      elapsed += fixedDt;
      onTick(fixedDt, elapsed);
      accum -= fixedDt;
    }
    onRender(clamp(accum / fixedDt, 0, 1), elapsed);
  };

  const frame = (nowMs: number) => {
    if (!running) return;
    const dt = lastMs === 0 ? fixedDt : (nowMs - lastMs) / 1000;
    lastMs = nowMs;
    advance(dt);
    rafId = globalThis.requestAnimationFrame(frame);
  };

  return {
    get running() { return running; },
    start() {
      if (running || typeof globalThis.requestAnimationFrame !== "function") return;
      running = true;
      lastMs = 0;
      rafId = globalThis.requestAnimationFrame(frame);
    },
    stop() {
      if (!running) return;
      running = false;
      if (typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
      }
      rafId = 0;
    },
    step(dt: number) {
      advance(dt);
    },
  };
}
