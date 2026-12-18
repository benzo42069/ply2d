import { rotZXY } from "./math.js";
import { applyOutlines, defaultShadeVoxel, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { createStage } from "./stage.js";
import type {
  BlitCachedOptions,
  Light,
  OutlineOptions,
  RgbaImage,
  SpanSprite,
  Stage,
  TurntableCache,
  TurntableCacheOptions,
  Volume,
} from "./types.js";

/**
 * Pack the non-transparent pixels of `stage` into tight contiguous horizontal spans
 * with relative depths so cached sprites still depth-interleave with other actors.
 */
export function bakeSpanSprite(stage: Stage, anchorX: number, anchorY: number, baseDepth = 0): SpanSprite {
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const ax = Math.round(anchorX), ay = Math.round(anchorY);
  const full = !!stage._dirtyAll || stage.dirtyX0 === undefined;
  const x0 = full ? 0 : Math.max(0, stage.dirtyX0);
  const y0 = full ? 0 : Math.max(0, stage.dirtyY0);
  const x1 = full ? aw - 1 : Math.min(aw - 1, stage.dirtyX1);
  const y1 = full ? ah - 1 : Math.min(ah - 1, stage.dirtyY1);
  const runsL: number[] = [];
  const pxL: number[] = [];
  const dzL: number[] = [];
  const flL: number[] = [];
  let anyEmi = false;
  let minDx = 1e9, minDy = 1e9, maxDx = -1e9, maxDy = -1e9;
  for (let y = y0; y <= y1; y++) {
    const row = y * aw;
    let x = x0;
    while (x <= x1) {
      while (x <= x1 && (buf32[row + x] >>> 24) === 0) x++;
      if (x > x1) break;
      const xs = x;
      while (x <= x1 && (buf32[row + x] >>> 24) !== 0) {
        const i = row + x;
        pxL.push(buf32[i]);
        const e = emiBuf[i] !== 0;
        if (e) anyEmi = true;
        flL.push((idBuf[i] !== 0 ? 1 : 0) | (e ? 2 : 0));
        let z = zBuf[i];
        if (idBuf[i] === 0 && z < -1e8) {
          let nz = -Infinity;
          if (x > 0 && idBuf[i - 1] !== 0 && zBuf[i - 1] > nz) nz = zBuf[i - 1];
          if (x + 1 < aw && idBuf[i + 1] !== 0 && zBuf[i + 1] > nz) nz = zBuf[i + 1];
          if (y > 0 && idBuf[i - aw] !== 0 && zBuf[i - aw] > nz) nz = zBuf[i - aw];
          if (y + 1 < ah && idBuf[i + aw] !== 0 && zBuf[i + aw] > nz) nz = zBuf[i + aw];
          z = nz > -1e8 ? nz : baseDepth;
        }
        dzL.push(z - baseDepth);
        x++;
      }
      const len = x - xs;
      const dy = y - ay, dx = xs - ax;
      runsL.push(dy, dx, len);
      if (dx < minDx) minDx = dx;
      if (dx + len - 1 > maxDx) maxDx = dx + len - 1;
      if (dy < minDy) minDy = dy;
      if (dy > maxDy) maxDy = dy;
    }
  }
  const empty = minDx > maxDx;
  const rMinDx = empty ? 0 : minDx, rMinDy = empty ? 0 : minDy;
  const rMaxDx = empty ? -1 : maxDx, rMaxDy = empty ? -1 : maxDy;
  const wide = aw > 32767 || ah > 32767 || rMinDx < -32768 || rMaxDx > 32767 || rMinDy < -32768 || rMaxDy > 32767;
  return {
    runCount: runsL.length / 3,
    runs: wide ? new Int32Array(runsL) : new Int16Array(runsL),
    px: new Uint32Array(pxL),
    dz: new Float32Array(dzL),
    flags: new Uint8Array(flL),
    hasEmissive: anyEmi,
    minDx: rMinDx,
    minDy: rMinDy,
    maxDx: rMaxDx,
    maxDy: rMaxDy,
  };
}

/**
 * Lazy quantized-yaw sprite cache backed by span-packed RLE sprites.
 */
export function createTurntableCache(
  renderFn: (stage: Stage, angleRad: number, anchorX: number, anchorY: number) => void,
  { steps = 72, size = 128, anchorX = size >> 1, anchorY = size >> 1, outline = true, outlineOpts }: TurntableCacheOptions = {},
): TurntableCache {
  if (!Number.isInteger(steps) || steps < 1) {
    throw new RangeError(`createTurntableCache steps must be a positive integer, got ${steps}`);
  }
  const tau = Math.PI * 2;
  const scratch = createStage(size, size);
  const slots: Array<SpanSprite | null> = new Array(steps).fill(null);
  const invStep = steps / tau;
  let misses = 0, hits = 0;
  const slotOf = (angleRad: number): number => {
    let bi = Math.round((angleRad % tau) * invStep) % steps;
    if (bi < 0) bi += steps;
    return bi;
  };
  return {
    steps,
    quantize(angleRad: number) {
      return (slotOf(angleRad) * tau) / steps;
    },
    get(angleRad: number) {
      if (!Number.isFinite(angleRad)) {
        throw new RangeError(`createTurntableCache.get angleRad must be finite, got ${angleRad}`);
      }
      const bi = slotOf(angleRad);
      let sp = slots[bi];
      if (sp) { hits++; return sp; }
      misses++;
      scratch.clear(0);
      const qAngle = (bi * tau) / steps;
      renderFn(scratch, qAngle, anchorX, anchorY);
      if (outline) applyOutlines(scratch, outlineOpts);
      scratch._dirtyAll = true;
      sp = bakeSpanSprite(scratch, anchorX, anchorY, 0);
      slots[bi] = sp;
      return sp;
    },
    clear() {
      slots.fill(null);
      hits = 0;
      misses = 0;
    },
    stats() { return { hits, misses, steps }; },
  };
}

/**
 * Blit a span-packed sprite into `stage` at integer `(x, y)`. Set `ignoreZ: true` when instances
 * are already Y-sorted for pure opaque-run writes with zero depth reads/writes. Pass `id`
 * (`partId << 7`) to make the sprite pickable via `stage.pick`; emissive flags baked into the
 * sprite are restored into `emiBuf` either way.
 */
export function blitCachedSprite(
  stage: Stage,
  sp: SpanSprite,
  x: number,
  y: number,
  baseDepth = 0,
  { ignoreZ = false, id = 0, writeMeta = false }: BlitCachedOptions = {},
): void {
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const cx = Math.round(x), cy = Math.round(y);
  const bx0 = cx + sp.minDx, by0 = cy + sp.minDy, bx1 = cx + sp.maxDx, by1 = cy + sp.maxDy;
  if (sp.runCount === 0 || !(bx1 >= 0 && by1 >= 0 && bx0 < aw && by0 < ah)) return;
  const { runCount, runs, px, dz } = sp;
  const flags = sp.flags;
  // Metadata (id/emissive) only needs writing when the caller asked for picking or the sprite glows.
  const meta = flags !== undefined && (id !== 0 || writeMeta || sp.hasEmissive === true);
  const inside = bx0 >= 0 && by0 >= 0 && bx1 < aw && by1 < ah;
  let off = 0;
  if (!meta) {
    // Legacy fast paths (byte-for-byte the 0.1.x loops): no id/emissive bookkeeping.
    if (inside && ignoreZ) {
      for (let r = 0; r < runCount; r++) {
        const ro = r * 3;
        const dst = (cy + runs[ro]) * aw + cx + runs[ro + 1];
        const len = runs[ro + 2];
        for (let k = 0; k < len; k++) buf32[dst + k] = px[off + k];
        off += len;
      }
    } else if (inside) {
      for (let r = 0; r < runCount; r++) {
        const ro = r * 3;
        const dst = (cy + runs[ro]) * aw + cx + runs[ro + 1];
        const len = runs[ro + 2];
        for (let k = 0; k < len; k++) {
          const d = baseDepth + dz[off + k];
          const di = dst + k;
          if (d > zBuf[di]) { zBuf[di] = d; buf32[di] = px[off + k]; idBuf[di] = 0; emiBuf[di] = 0; }
        }
        off += len;
      }
    } else {
      for (let r = 0; r < runCount; r++) {
        const ro = r * 3;
        const py = cy + runs[ro], len = runs[ro + 2];
        if (py >= 0 && py < ah) {
          const xs = cx + runs[ro + 1];
          const k0 = xs < 0 ? -xs : 0;
          const k1 = xs + len > aw ? aw - xs : len;
          const row = py * aw + xs;
          if (ignoreZ) {
            for (let k = k0; k < k1; k++) buf32[row + k] = px[off + k];
          } else {
            for (let k = k0; k < k1; k++) {
              const d = baseDepth + dz[off + k];
              const di = row + k;
              if (d > zBuf[di]) { zBuf[di] = d; buf32[di] = px[off + k]; idBuf[di] = 0; emiBuf[di] = 0; }
            }
          }
        }
        off += len;
      }
    }
    if (!ignoreZ && stage.markDirty) stage.markDirty(bx0, by0, bx1, by1);
    return;
  }
  // Metadata path: restore solid-pixel ids and emissive flags.
  for (let r = 0; r < runCount; r++) {
    const ro = r * 3;
    const py = cy + runs[ro], len = runs[ro + 2];
    if (!inside && (py < 0 || py >= ah)) { off += len; continue; }
    const xs = cx + runs[ro + 1];
    const k0 = inside || xs >= 0 ? 0 : -xs;
    const k1 = inside || xs + len <= aw ? len : aw - xs;
    const row = py * aw + xs;
    if (ignoreZ) {
      for (let k = k0; k < k1; k++) {
        const di = row + k, f = flags![off + k];
        buf32[di] = px[off + k];
        idBuf[di] = (f & 1) ? id : 0;
        emiBuf[di] = (f >> 1) & 1;
      }
    } else {
      for (let k = k0; k < k1; k++) {
        const d = baseDepth + dz[off + k];
        const di = row + k;
        if (d > zBuf[di]) {
          const f = flags![off + k];
          zBuf[di] = d; buf32[di] = px[off + k]; idBuf[di] = (f & 1) ? id : 0; emiBuf[di] = (f >> 1) & 1;
        }
      }
    }
    off += len;
  }
  if (stage.markDirty) stage.markDirty(bx0, by0, bx1, by1);
}

/**
 * Render an N-direction horizontal turntable sprite sheet from a `Volume` for traditional
 * 2D engines (Godot, Unity, Phaser, CSS sprites, or static thumbnails).
 */
export function renderSpriteSheet(
  vol: Volume,
  {
    directions = 16,
    frameSize,
    squash = 0.68,
    lift = 1.0,
    pitch = 0,
    roll = 0,
    light,
    outline = true,
    outlineOpts,
    shadow = false,
  }: {
    directions?: number;
    frameSize?: number;
    squash?: number;
    lift?: number;
    pitch?: number;
    roll?: number;
    light?: Light;
    outline?: boolean;
    outlineOpts?: OutlineOptions;
    shadow?: boolean;
  } = {},
): RgbaImage & { frameSize: number; directions: number } {
  if (!Number.isInteger(directions) || directions < 1) {
    throw new RangeError(`directions must be a positive integer, got ${directions}`);
  }
  const diag = Math.ceil(Math.hypot(vol.w, vol.l, vol.h));
  const fs = frameSize ?? Math.max(16, diag + 12);
  const stage = createStage(fs, fs);
  const lit = light ?? makeLight([-0.52, -0.40, 0.75], squash);
  const outW = fs * directions;
  const data = new Uint8ClampedArray(outW * fs * 4);
  const out32 = new Uint32Array(data.buffer);
  const ox = fs * 0.5;
  const oy = fs * 0.5 + vol.h * lift * 0.35;
  const bx = -vol.pivot[0], by = -vol.pivot[1], bz = -vol.pivot[2];

  for (let d = 0; d < directions; d++) {
    const yaw = (d * Math.PI * 2) / directions;
    const M = rotZXY(yaw, pitch, roll);
    stage.clear(0);
    const inst = { vol, M, bx, by, bz, partId: 1 };
    if (shadow) drawProjectedShadow(stage, [inst], { originX: ox, originY: oy, squash });
    drawVolumeInverse(stage, vol, inst, { originX: ox, originY: oy, squash, lift, light: lit });
    if (outline) applyOutlines(stage, outlineOpts);
    const xOff = d * fs;
    for (let y = 0; y < fs; y++) {
      out32.set(stage.buf32.subarray(y * fs, (y + 1) * fs), y * outW + xOff);
    }
  }
  return { width: outW, height: fs, data, frameSize: fs, directions };
}

// ---------------------------------------------------------------------------------------------
// Relightable turntable cache: bake geometry once, re-shade when the light moves
// ---------------------------------------------------------------------------------------------

export interface RelightableCacheOptions {
  steps?: number;
  size?: number;
  anchorX?: number;
  anchorY?: number;
  squash?: number;
  lift?: number;
  pitch?: number;
  roll?: number;
  outline?: boolean;
  outlineOpts?: OutlineOptions;
  /** Initial light (default `makeLight(undefined, squash)`). */
  light?: Light;
}

export interface RelightableCache extends TurntableCache {
  /** Current light; assign (or call `setLight`) to re-shade every cached angle lazily. */
  light: Light;
  setLight(light: Light): void;
}

interface GeoSlot {
  base: SpanSprite;
  /** Per pixel: palette index (relit pixels) or -1 for fixed colours (outline ink, creases). */
  pal: Int32Array;
  nx: Float32Array; ny: Float32Array; nz: Float32Array;
  /** Per pixel material (0..3) | emissive << 2. */
  mat: Uint8Array;
  /** Original colours, for pixels that are never re-shaded (outline ink, creases). */
  fixed: Uint32Array;
  lightRev: number;
}

/**
 * A turntable cache that keeps per-pixel world normals and palette indices instead of final colours,
 * so the key light (direction, ambient, shading model) can change without re-rendering any angle:
 * each angle is re-shaded lazily on its next `get` (cost ∝ its pixels). Works anywhere a
 * `TurntableCache` does (scenes, `blitCachedSprite`). Baked AO is not applied, and normals are stored
 * at 8-bit precision, so a few pixels on band boundaries can differ from a live render.
 *
 * @example
 * const cache = createRelightableCache(car, { steps: 72, size: 96 });
 * scene.add({ id: "car", volume: car, cache });
 * cache.setLight(makeLight([0.4, -0.2, 0.8]));   // dawn → dusk without re-baking
 */
export function createRelightableCache(vol: Volume, opts: RelightableCacheOptions = {}): RelightableCache {
  const steps = opts.steps ?? 72;
  if (!Number.isInteger(steps) || steps < 1) throw new RangeError(`createRelightableCache steps must be a positive integer, got ${steps}`);
  const size = opts.size ?? Math.max(32, Math.ceil(Math.hypot(vol.w, vol.l, vol.h)) + 12);
  const anchorX = opts.anchorX ?? size >> 1, anchorY = opts.anchorY ?? Math.round(size * 0.5 + vol.h * 0.3);
  const squash = opts.squash ?? 0.68, lift = opts.lift ?? 1;
  const outline = opts.outline ?? true;
  let light = opts.light ?? makeLight(undefined, squash);
  let lightRev = 1;
  const tau = Math.PI * 2;
  const geoStage = createStage(size, size), colStage = createStage(size, size);
  const slots: Array<GeoSlot | null> = new Array(steps).fill(null);
  const palMap = new Map<number, number>();
  for (let i = vol.palCount - 1; i >= 0; i--) palMap.set((vol.palRgb[i * 3] << 16) | (vol.palRgb[i * 3 + 1] << 8) | vol.palRgb[i * 3 + 2], i);
  let hits = 0, misses = 0;
  const slotOf = (a: number) => { let bi = Math.round((a % tau) * (steps / tau)) % steps; if (bi < 0) bi += steps; return bi; };
  // Geometry pass: the shade callback records each pixel's exact world normal (keyed by a running id
  // packed into the colour) plus material flags; colour pass: the raw palette colour.
  let gN = new Float32Array(3 * 4096), gCount = 0;
  const geoShade = (_r: number, _g: number, _b: number, wnx: number, wny: number, wnz: number, m: number, e: number) => {
    if (gCount * 3 + 3 > gN.length) { const g2 = new Float32Array(gN.length * 2); g2.set(gN); gN = g2; }
    gN[gCount * 3] = wnx; gN[gCount * 3 + 1] = wny; gN[gCount * 3 + 2] = wnz;
    if (gCount >= 0x200000) throw new RangeError("createRelightableCache: more than 2^21 shaded pixels in one angle");
    const id = gCount++;
    // id < 2^21 fits in 21 bits; top byte keeps alpha non-zero and carries the flags.
    return ((((0x80 | (m & 3) | (e << 2)) & 255) << 24) | (id & 0x1fffff)) >>> 0;
  };
  const colShade = (r: number, g: number, b: number) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;

  const bake = (bi: number): GeoSlot => {
    const yaw = (bi * tau) / steps;
    const M = rotZXY(yaw, opts.pitch ?? 0, opts.roll ?? 0);
    const [px, py, pz] = vol.pivot;
    const inst = { M, partId: 1, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -(M[6] * px + M[7] * py + M[8] * pz) };
    const ctx = { originX: anchorX, originY: anchorY, squash, lift, light };
    geoStage.clearFull(0); colStage.clearFull(0);
    gCount = 0;
    drawVolumeInverse(geoStage, vol, inst, { ...ctx, shadeFn: geoShade });
    drawVolumeInverse(colStage, vol, inst, { ...ctx, shadeFn: colShade });
    if (outline) applyOutlines(colStage, opts.outlineOpts);
    colStage._dirtyAll = true;
    const base = bakeSpanSprite(colStage, anchorX, anchorY, 0);
    const n = base.px.length;
    const slot: GeoSlot = { base, pal: new Int32Array(n), nx: new Float32Array(n), ny: new Float32Array(n), nz: new Float32Array(n), mat: new Uint8Array(n), fixed: new Uint32Array(0), lightRev: 0 };
    let off = 0;
    for (let r = 0; r < base.runCount; r++) {
      const dy = base.runs[r * 3], dx = base.runs[r * 3 + 1], len = base.runs[r * 3 + 2];
      const row = (anchorY + dy) * size + anchorX + dx;
      for (let k = 0; k < len; k++, off++) {
        const g = geoStage.buf32[row + k];
        const c = base.px[off];
        const pidx = palMap.get(((c & 255) << 16) | (((c >>> 8) & 255) << 8) | ((c >>> 16) & 255));
        if (!(g >>> 24) || pidx === undefined) { slot.pal[off] = -1; continue; } // ink, crease or shadow: fixed colour
        slot.pal[off] = pidx;
        const gid = g & 0x1fffff;
        slot.nx[off] = gN[gid * 3]; slot.ny[off] = gN[gid * 3 + 1]; slot.nz[off] = gN[gid * 3 + 2];
        slot.mat[off] = (g >>> 24) & 7;
      }
    }
    // Keep a private copy of the fixed colours; `base.px` is re-shaded in place.
    slot.fixed = Uint32Array.from(base.px);
    return slot;
  };
  const shadeSlot = (slot: GeoSlot) => {
    const { base, pal, nx, ny, nz, mat } = slot;
    const fixed = slot.fixed;
    const pr = vol.palRgb;
    for (let i = 0; i < pal.length; i++) {
      const p = pal[i];
      if (p < 0) { base.px[i] = fixed[i]; continue; }
      base.px[i] = defaultShadeVoxel(pr[p * 3], pr[p * 3 + 1], pr[p * 3 + 2], nx[i], ny[i], nz[i], mat[i] & 3, (mat[i] >> 2) & 1, light);
    }
    slot.lightRev = lightRev;
  };

  const cache: RelightableCache = {
    steps,
    get light() { return light; },
    set light(l: Light) { light = l; lightRev++; },
    setLight(l) { light = l; lightRev++; },
    quantize(a) { return (slotOf(a) * tau) / steps; },
    get(angleRad) {
      if (!Number.isFinite(angleRad)) throw new RangeError(`createRelightableCache.get angleRad must be finite, got ${angleRad}`);
      const bi = slotOf(angleRad);
      let slot = slots[bi];
      if (!slot) { misses++; slot = bake(bi); slots[bi] = slot; } else hits++;
      if (slot.lightRev !== lightRev) shadeSlot(slot);
      return slot.base;
    },
    clear() { slots.fill(null); hits = 0; misses = 0; },
    stats() { return { hits, misses, steps }; },
  };
  return cache;
}
