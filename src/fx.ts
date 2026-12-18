import { clamp, packRgba, wrapAngle } from "./math.js";
import type { Color3, Mat3, RgbaImage, Stage, Vec2, Vec3, VfxStrip, VfxStripSpec } from "./types.js";

/**
 * Decode a crisp 1px-outlined opaque VFX strip (horizontal frames of size `fw x fh`).
 */
export function decodeVfxStrip(imgData: RgbaImage, spec: VfxStripSpec): VfxStrip {
  const { frames, fw, fh, anchor = [Math.floor(fw / 2), Math.floor(fh / 2)] } = spec;
  if (imgData.width !== frames * fw || imgData.height !== fh) {
    throw new Error(`VFX strip size mismatch: got ${imgData.width}x${imgData.height}, expected ${frames * fw}x${fh}`);
  }
  const data = imgData.data;
  const sw = imgData.width;
  const list: Array<{ px32: Uint32Array; occ: Uint8Array }> = [];
  for (let f = 0; f < frames; f++) {
    const px32 = new Uint32Array(fw * fh);
    const occ = new Uint8Array(fw * fh);
    const xOff = f * fw;
    for (let y = 0; y < fh; y++) {
      const sRow = y * sw + xOff, dRow = y * fw;
      for (let x = 0; x < fw; x++) {
        const pi = (sRow + x) * 4;
        if (data[pi + 3] > 127) {
          occ[dRow + x] = 1;
          px32[dRow + x] = packRgba(data[pi], data[pi + 1], data[pi + 2]);
        }
      }
    }
    list.push({ px32, occ });
  }
  return { frames, fw, fh, ax: anchor[0], ay: anchor[1], list };
}

/**
 * Blit one opaque pixel-art VFX frame into `stage`, depth-tested against the shared `zBuf`.
 */
export function blitVfxFrame(
  stage: Stage,
  sheet: VfxStrip,
  frameIdx: number,
  cx: number,
  cy: number,
  depth: number,
  { scale = 1.0, flipX = false, ignoreZ = false }: { scale?: number; flipX?: boolean; ignoreZ?: boolean } = {},
): void {
  const { aw, ah, buf32, zBuf } = stage;
  const fi = clamp(Math.floor(frameIdx), 0, sheet.frames - 1);
  const fr = sheet.list[fi];
  const { fw, fh, ax, ay } = sheet;
  const outW = Math.max(1, Math.round(fw * scale));
  const outH = Math.max(1, Math.round(fh * scale));
  const x0 = Math.round(cx - ax * scale);
  const y0 = Math.round(cy - ay * scale);
  if (!(x0 + outW > 0 && y0 + outH > 0 && x0 < aw && y0 < ah)) return;
  const invS = 1.0 / scale;

  for (let dy = 0; dy < outH; dy++) {
    const py = y0 + dy;
    if (py < 0 || py >= ah) continue;
    const sy = Math.min(fh - 1, Math.floor(dy * invS));
    const sRow = sy * fw, dRow = py * aw;
    for (let dx = 0; dx < outW; dx++) {
      const px = x0 + dx;
      if (px < 0 || px >= aw) continue;
      let sx = Math.min(fw - 1, Math.floor(dx * invS));
      if (flipX) sx = fw - 1 - sx;
      const si = sRow + sx;
      if (!fr.occ[si]) continue;
      const di = dRow + px;
      if (!ignoreZ && !(depth > zBuf[di])) continue;
      if (!ignoreZ) zBuf[di] = depth;
      buf32[di] = fr.px32[si];
    }
  }
  if (stage.markDirty) stage.markDirty(x0, y0, x0 + outW - 1, y0 + outH - 1);
}

export interface FxBuffer {
  aw: number;
  ah: number;
  kind: Uint8Array;
  val: Uint8Array;
  z: Float32Array;
  clear(): void;
}

export function createFxBuffer(aw: number, ah: number): FxBuffer {
  const n = aw * ah;
  const kind = new Uint8Array(n);
  const val = new Uint8Array(n);
  const z = new Float32Array(n);
  z.fill(-1e9);
  return {
    aw,
    ah,
    kind,
    val,
    z,
    clear() {
      kind.fill(0);
      val.fill(0);
      z.fill(-1e9);
    },
  };
}

/**
 * Splat a 3D spherical-bulge smoke/fire/dust puff into `fx`, rejecting pixels behind closer
 * solid voxels in `stage.zBuf` and merging overlapping puffs by max density (no concentric rings).
 */
export function splatFxDiscZ(
  fx: FxBuffer,
  stage: Stage,
  cx: number,
  cy: number,
  rad: number,
  intensity: number,
  kindId: number,
  zDepth: number,
  { bulge = 0.55, priorityKind = 2 }: { bulge?: number; priorityKind?: number } = {},
): void {
  if (!(rad >= 0.6) || !(intensity > 0)) return;
  const { aw, ah } = fx;
  const x0 = Math.max(0, Math.floor(cx - rad));
  const x1 = Math.min(aw - 1, Math.ceil(cx + rad));
  const y0 = Math.max(0, Math.floor(cy - rad));
  const y1 = Math.min(ah - 1, Math.ceil(cy + rad));
  if (x0 > x1 || y0 > y1) return;
  const invR2 = 1 / (rad * rad);
  const { idBuf, zBuf } = stage;

  for (let py = y0; py <= y1; py++) {
    const dy = py + 0.5 - cy;
    const dy2 = dy * dy;
    const row = py * aw;
    for (let px = x0; px <= x1; px++) {
      const dx = px + 0.5 - cx;
      const d2 = (dx * dx + dy2) * invR2;
      if (d2 >= 1) continue;
      const i = row + px;
      const front = Math.sqrt(1 - d2);
      const pd = zDepth + front * rad * bulge;
      if (idBuf[i] > 0 && pd < zBuf[i]) continue;
      const v = clamp(Math.round(intensity * (0.28 + 0.72 * front)), 1, 255);
      const curK = fx.kind[i];
      const curV = fx.val[i];
      const takePriority = kindId === priorityKind && curK !== priorityKind && v > 48;
      const losePriority = curK === priorityKind && kindId !== priorityKind && curV > 48;
      if (curK === 0 || takePriority || (!losePriority && v > curV)) {
        fx.kind[i] = kindId;
        fx.val[i] = v;
      }
      if (pd > fx.z[i]) fx.z[i] = pd;
    }
  }
}

/**
 * Quantize `fx` scalar density puffs into `stage.buf32` using per-kind packed-RGBA color ramps
 * (darkest -> brightest), with a depth-aware 1px outline that never bleeds onto closer voxels.
 */
export function compositeFxZ(
  fx: FxBuffer,
  stage: Stage,
  ramps: Record<number, ArrayLike<number>>,
  { outlineCol = packRgba(20, 22, 28), outline = true }: { outlineCol?: number; outline?: boolean } = {},
): void {
  const { aw, ah, kind, val, z } = fx;
  const { buf32, idBuf, zBuf } = stage;
  let dMinX = aw, dMinY = ah, dMaxX = -1, dMaxY = -1;

  for (let y = 0; y < ah; y++) {
    const row = y * aw;
    for (let x = 0; x < aw; x++) {
      const i = row + x;
      const k = kind[i];
      if (k > 0) {
        const ramp = ramps[k];
        if (!ramp || ramp.length === 0) continue;
        const ri = Math.min(ramp.length - 1, Math.floor((val[i] / 255) * ramp.length));
        buf32[i] = ramp[ri] >>> 0;
        if (x < dMinX) dMinX = x;
        if (x > dMaxX) dMaxX = x;
        if (y < dMinY) dMinY = y;
        if (y > dMaxY) dMaxY = y;
      } else if (outline) {
        let ni = -1;
        if (x > 0 && kind[i - 1] > 0) ni = i - 1;
        else if (x + 1 < aw && kind[i + 1] > 0) ni = i + 1;
        else if (y > 0 && kind[i - aw] > 0) ni = i - aw;
        else if (y + 1 < ah && kind[i + aw] > 0) ni = i + aw;
        if (ni >= 0 && !(idBuf[i] > 0 && z[ni] < zBuf[i])) {
          buf32[i] = outlineCol >>> 0;
          if (x < dMinX) dMinX = x;
          if (x > dMaxX) dMaxX = x;
          if (y < dMinY) dMinY = y;
          if (y > dMaxY) dMaxY = y;
        }
      }
    }
  }
  if (dMaxX >= dMinX) stage.markDirty(dMinX, dMinY, dMaxX, dMaxY);
}

/**
 * Render a smooth full-resolution taut wire/cable onto a 2D display canvas, depth-masked
 * per sample against the low-res `stage.zBuf` so thin cables stay crisp without 12px staircases.
 */
export function drawDepthWire(
  ctx: CanvasRenderingContext2D,
  stage: Stage,
  points: Vec3[],
  project: (p: Vec3) => { sx: number; sy: number; ax: number; ay: number; depth: number },
  {
    casingWidth = 3.5,
    coreWidth = 1.8,
    casingColor = "#141820",
    coreColor = "#aeb7c4",
    substeps = 3,
  }: {
    casingWidth?: number;
    coreWidth?: number;
    casingColor?: string;
    coreColor?: string;
    substeps?: number;
  } = {},
): void {
  if (points.length < 2) return;
  const { aw, ah, idBuf, zBuf } = stage;
  const runs: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  const nSub = Math.max(1, Math.floor(substeps));

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const start = i === 0 ? 0 : 1;
    for (let s = start; s <= nSub; s++) {
      const t = s / nSub;
      const p: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      const pr = project(p);
      const ix = Math.round(pr.ax), iy = Math.round(pr.ay);
      let vis = true;
      if (ix >= 0 && ix < aw && iy >= 0 && iy < ah) {
        const wi = iy * aw + ix;
        if (idBuf[wi] > 0 && pr.depth < zBuf[wi]) vis = false;
      }
      if (vis) {
        cur.push([pr.sx, pr.sy]);
      } else if (cur.length >= 2) {
        runs.push(cur);
        cur = [];
      } else {
        cur.length = 0;
      }
    }
  }
  if (cur.length >= 2) runs.push(cur);
  if (runs.length === 0) return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [color, width] of [[casingColor, casingWidth], [coreColor, coreWidth]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const run of runs) {
      ctx.moveTo(run[0][0], run[0][1]);
      for (let i = 1; i < run.length; i++) ctx.lineTo(run[i][0], run[i][1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Check whether a taut cable leaving `prevPost` toward `target` has swept past the tangent kiss
 * on `nextPost` in the chosen winding direction (`+1` CCW, `-1` CW). Returns `true` when collinear.
 */
export function hasTangentCrossed(prevPost: Vec2, nextPost: Vec2, target: Vec2, winding: 1 | -1 = 1): boolean {
  const phiSeg = Math.atan2(nextPost[1] - prevPost[1], nextPost[0] - prevPost[0]);
  const phiTarget = Math.atan2(target[1] - nextPost[1], target[0] - nextPost[0]);
  const delta = wrapAngle(phiTarget - phiSeg);
  return winding === 1 ? delta >= 0 : delta <= 0;
}

// ---------------------------------------------------------------------------------------------
// Voxel debris: physical 1px/2px particles for shattering, explosions and impacts
// ---------------------------------------------------------------------------------------------

export interface DebrisOptions {
  /** Maximum live particles; the oldest are recycled when full (default 4096). */
  max?: number;
  /** Gravity along world z in voxels/s² (default -160). */
  gravity?: number;
  /** Vertical restitution on ground hits, 0..1 (default 0.35). */
  bounce?: number;
  /** Horizontal speed kept per ground impact, 0..1 (default 0.7); resting debris slows with a time-based drag. */
  friction?: number;
  /** Seconds a particle lives (default 1.6; ±25% jitter). */
  life?: number;
  /** Particle size in art pixels: 1 or 2 (default 1). */
  size?: 1 | 2;
  /** Seed for the jitter, so runs are reproducible (default 1). */
  seed?: number;
}

/** World placement of a volume (same `M`/`bx`/`by`/`bz` the renderer uses). */
export interface DebrisPose { M: Mat3; bx: number; by: number; bz: number }

export interface DebrisSpawnOptions {
  /** Blast centre in the volume's local voxel coordinates (default: centroid of the voxels). */
  origin?: Vec3;
  /** Outward speed in voxels/s (default 30). */
  impulse?: number;
  /** Extra upward speed (default 25). */
  upward?: number;
  /** Random speed variation, 0..1 (default 0.4). */
  jitter?: number;
  /** Spawn at most this many particles (evenly sampled; default all). */
  limit?: number;
}

export interface Debris {
  readonly count: number;
  /** Spawn one particle in world space with a packed RGBA colour. */
  spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, color: number, life?: number): void;
  /** Turn voxels (e.g. from `editVolume().carveSphere`) into flying particles. */
  spawnVoxels(voxels: ReadonlyArray<{ x: number; y: number; z: number; color: Color3 }>, pose: DebrisPose, opts?: DebrisSpawnOptions): void;
  update(dt: number): void;
  /** Depth-tested draw into a stage (call after outlines so particles stay crisp). */
  draw(stage: Stage, view: { originX: number; originY: number; squash?: number; lift?: number }): void;
  clear(): void;
}

/**
 * A pool of voxel debris particles with gravity, ground bounce and friction, drawn depth-tested
 * into the shared stage so they pass behind and in front of sprites correctly.
 *
 * @example
 * const debris = createDebris({ size: 2 });
 * debris.spawnVoxels(editVolume(rock).carveSphere(6, 6, 4, 3), pose, { impulse: 70 });
 * // each frame: debris.update(dt); scene.render({ onAfterOutlines: (st, ox, oy) => debris.draw(st, { originX: ox, originY: oy }) });
 */
export function createDebris(opts: DebrisOptions = {}): Debris {
  const max = Math.max(1, Math.floor(opts.max ?? 4096));
  const gravity = opts.gravity ?? -160;
  const bounce = clamp(opts.bounce ?? 0.35, 0, 1);
  const friction = clamp(opts.friction ?? 0.7, 0, 1);
  const life0 = opts.life ?? 1.6;
  const size = opts.size === 2 ? 2 : 1;
  const px = new Float32Array(max), py = new Float32Array(max), pz = new Float32Array(max);
  const vx = new Float32Array(max), vy = new Float32Array(max), vz = new Float32Array(max);
  const life = new Float32Array(max), col = new Uint32Array(max);
  let n = 0;
  let seed = (opts.seed ?? 1) >>> 0 || 1;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

  const debris: Debris = {
    get count() { return n; },
    spawn(x, y, z, ax, ay, az, color, l = life0 * (0.75 + rnd() * 0.5)) {
      let i: number;
      if (n < max) i = n++;
      else {
        // Pool full: recycle the particle closest to expiring.
        i = 0;
        for (let k = 1; k < n; k++) if (life[k] < life[i]) i = k;
      }
      px[i] = x; py[i] = y; pz[i] = z; vx[i] = ax; vy[i] = ay; vz[i] = az; life[i] = l; col[i] = color >>> 0;
    },
    spawnVoxels(voxels, pose, so = {}) {
      if (voxels.length === 0) return;
      const { M, bx, by, bz } = pose;
      let ox: number, oy: number, oz: number;
      if (so.origin) [ox, oy, oz] = so.origin;
      else {
        ox = 0; oy = 0; oz = 0;
        for (const v of voxels) { ox += v.x; oy += v.y; oz += v.z; }
        ox /= voxels.length; oy /= voxels.length; oz /= voxels.length;
      }
      const impulse = so.impulse ?? 30, upward = so.upward ?? 25, jitter = clamp(so.jitter ?? 0.4, 0, 1);
      const stride = so.limit && so.limit > 0 ? Math.max(1, voxels.length / so.limit) : 1;
      for (let f = 0; f < voxels.length; f += stride) {
        const v = voxels[Math.floor(f)];
        const lx = v.x - ox, ly = v.y - oy, lz = v.z - oz;
        const len = Math.hypot(lx, ly, lz) || 1;
        const sp = impulse * (1 - jitter + rnd() * 2 * jitter);
        // Local outward direction rotated into world space.
        const dxl = lx / len, dyl = ly / len, dzl = lz / len;
        const wdx = M[0] * dxl + M[1] * dyl + M[2] * dzl;
        const wdy = M[3] * dxl + M[4] * dyl + M[5] * dzl;
        const wdz = M[6] * dxl + M[7] * dyl + M[8] * dzl;
        const wx = bx + M[0] * v.x + M[1] * v.y + M[2] * v.z;
        const wy = by + M[3] * v.x + M[4] * v.y + M[5] * v.z;
        const wz = bz + M[6] * v.x + M[7] * v.y + M[8] * v.z;
        debris.spawn(wx, wy, wz, wdx * sp, wdy * sp, wdz * sp + upward * (0.6 + rnd() * 0.8), packRgba(v.color[0], v.color[1], v.color[2]));
      }
    },
    update(dt) {
      if (!(dt > 0)) return;
      for (let i = 0; i < n; i++) {
        life[i] -= dt;
        if (life[i] <= 0) {
          // Swap-remove; keep the recycle cursor valid.
          const last = --n;
          if (i !== last) {
            px[i] = px[last]; py[i] = py[last]; pz[i] = pz[last];
            vx[i] = vx[last]; vy[i] = vy[last]; vz[i] = vz[last];
            life[i] = life[last]; col[i] = col[last];
          }
          i--;
          continue;
        }
        const resting = pz[i] === 0 && vz[i] === 0;
        if (resting) {
          // Sliding on the ground: exponential drag in time (frame-rate independent).
          const drag = Math.exp(-6 * dt);
          vx[i] *= drag; vy[i] *= drag;
        } else {
          vz[i] += gravity * dt;
        }
        px[i] += vx[i] * dt; py[i] += vy[i] * dt; pz[i] += vz[i] * dt;
        if (pz[i] < 0) {
          pz[i] = 0;
          if (vz[i] < 0) {
            // One impact: bounce and lose some horizontal speed.
            vz[i] = -vz[i] * bounce;
            vx[i] *= friction; vy[i] *= friction;
          }
          if (vz[i] < 4) vz[i] = 0; // settle instead of buzzing on the ground
        }
      }
    },
    draw(stage, { originX, originY, squash = 0.68, lift = 1 }) {
      const elev = Math.asin(clamp(squash, 0.2, 1));
      const sinE = Math.sin(elev), cosE = Math.cos(elev);
      for (let i = 0; i < n; i++) {
        const sx = Math.round(originX + px[i]);
        const sy = Math.round(originY + py[i] * squash - pz[i] * lift);
        const d = py[i] * cosE + pz[i] * sinE + 0.5; // a hair in front of the surface it left
        // Blink out during the last 0.25 s instead of fading (keeps the palette crisp).
        if (life[i] < 0.25 && ((life[i] * 20) | 0) & 1) continue;
        stage.setPixel(sx, sy, col[i], d);
        if (size === 2) { stage.setPixel(sx + 1, sy, col[i], d); stage.setPixel(sx, sy + 1, col[i], d); stage.setPixel(sx + 1, sy + 1, col[i], d); }
      }
    },
    clear() { n = 0; },
  };
  return debris;
}
