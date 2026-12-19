/**
 * Deferred lighting for ply2d (`ply2d/lights`): coloured point and spot lights with screen-space
 * shadows, volumetric beams, height fog, rim light and emissive spill, applied after the voxels are
 * drawn. Works from a per-pixel surface buffer (normal + albedo) that the rasterizer fills while a
 * G-buffer is enabled on the stage; without one, nothing changes.
 *
 * @example
 * enableGBuffer(scene.stage);
 * scene.postProcess = (stage, view) => applyLighting(stage, view, {
 *   ambient: 0.55,
 *   lights: [{ x: 0, y: 0, z: 20, color: "#ffb347", radius: 70, shadows: true }],
 *   fog: { color: "#1b2438", density: 0.5, height: 30 },
 * });
 */
import type { ColorInput, GBuffer, Mat3, RenderView, Stage, Volume } from "./types.js";
import { parseColor } from "./math.js";

/** A point light, or a spot light when `dir` is given. Positions are world units (z up). */
export interface PointLight {
  x: number;
  y: number;
  z: number;
  /** Light colour (default white). */
  color?: ColorInput;
  /** Brightness multiplier (default 1). */
  intensity?: number;
  /** Reach in world units; light falls smoothly to zero there (default 60). */
  radius?: number;
  /** Spot direction (world, need not be normalised). Omit for an omnidirectional light. */
  dir?: [number, number, number];
  /** Spot half-angle in degrees (default 25). */
  cone?: number;
  /** Fraction of the cone that fades out at its edge, 0..1 (default 0.35). */
  softness?: number;
  /** Screen-space shadows: surfaces between the light and a pixel block it (default false). */
  shadows?: boolean;
  /** Volumetric scattering strength: a visible beam or glow in the air (default 0 = none). */
  volumetric?: number;
}

/** Height fog: thickest at the ground, thinning to nothing at `height`. */
export interface FogOptions {
  color: ColorInput;
  /** Fog amount at ground level, 0..1 (default 0.5). */
  density?: number;
  /** World height where the fog ends (default 40). */
  height?: number;
  /** Extra fog towards the top of the screen (the far distance), 0..1 (default 0). */
  distance?: number;
}

/** Rim light: a bright edge on the side of each model facing `dir` (screen pixels, e.g. [-1, -1]). */
export interface RimOptions {
  color?: ColorInput;
  intensity?: number;
  dir?: [number, number];
}

/** Glow from emissive voxels lighting nearby surfaces. */
export interface SpillOptions {
  /** Blur radius in stage pixels (default 10). */
  radius?: number;
  /** Strength (default 1). */
  intensity?: number;
}

export interface LightingOptions {
  lights?: PointLight[];
  /** Multiplies the colour of every non-emissive pixel before lights are added (default 1). */
  ambient?: number;
  /** Quantise added light into this many bands for a cel look (default 0 = smooth). */
  bands?: number;
  fog?: FogOptions;
  rim?: RimOptions;
  spill?: SpillOptions;
  /** Samples per pixel for volumetric beams (default 10). */
  volumetricSteps?: number;
  /** Top of the volumetric region in world units (default: highest light z + 24). */
  volumetricHeight?: number;
}

// ------------------------------------------------------------------------------------ G-buffer

/**
 * Turn on the per-pixel surface buffer for `stage` (idempotent; recreated if the stage was resized).
 * Voxels drawn afterwards record their world normal and unlit colour. Cached sprites, particles and
 * decals are not recorded and so are not lit; your own ground pass can record itself with `writeSurface`.
 */
export function enableGBuffer(stage: Stage): GBuffer {
  const n = stage.aw * stage.ah;
  if (stage.gbuf && stage.gbuf.albedo.length === n) return stage.gbuf;
  const normal = new Int8Array(n * 3), albedo = new Uint32Array(n), id = new Uint16Array(n);
  const { zBuf, idBuf } = stage;
  const span = (vol: Volume, M: Mat3, i0: number, i1: number, uFp: number, vFp: number, depth: number,
    duFp: number, dvFp: number, dd: number, sBase: number, sU: number, sV: number, fullId: number): void => {
    const { voxId, vPal, vNorm, vMeta, palRgb } = vol;
    // M may be scaled (detail rendering); normals are renormalised.
    const k = 127 / Math.max(1e-6, Math.hypot(M[0], M[3], M[6]));
    for (let i = i0; i <= i1; i++, uFp += duFp, vFp += dvFp, depth += dd) {
      if (idBuf[i] !== fullId || zBuf[i] !== Math.fround(depth)) continue;
      const sid = voxId[sBase + (uFp >> 16) * sU + (vFp >> 16) * sV];
      if (!sid) continue;
      id[i] = fullId;
      if (vMeta && vMeta[sid] & 4) { albedo[i] = 0; continue; } // emissive voxels glow; they are not lit
      let nx = 0, ny = 0, nz = 1;
      if (vNorm) { const ni = sid * 3; nx = vNorm[ni] / 127; ny = vNorm[ni + 1] / 127; nz = vNorm[ni + 2] / 127; }
      const o = i * 3;
      normal[o] = Math.round((M[0] * nx + M[1] * ny + M[2] * nz) * k);
      normal[o + 1] = Math.round((M[3] * nx + M[4] * ny + M[5] * nz) * k);
      normal[o + 2] = Math.round((M[6] * nx + M[7] * ny + M[8] * nz) * k);
      const po = vPal[sid] * 3;
      albedo[i] = (0xff000000 | (palRgb[po + 2] << 16) | (palRgb[po + 1] << 8) | palRgb[po]) >>> 0;
    }
  };
  const gb: GBuffer = { normal, albedo, id, span };
  stage.gbuf = gb;
  return gb;
}

/** Turn the surface buffer off again (voxel drawing returns to its normal cost). */
export function disableGBuffer(stage: Stage): void {
  stage.gbuf = null;
}

/**
 * Record a surface pixel drawn by your own code (ground, water, terrain) so lights reach it. The
 * pixel's `idBuf` entry must be 0 (the default for pixels no entity drew). Normal defaults to straight up.
 */
export function writeSurface(gb: GBuffer, i: number, albedo: number, nx = 0, ny = 0, nz = 127): void {
  gb.albedo[i] = albedo >>> 0;
  gb.id[i] = 0;
  const o = i * 3;
  gb.normal[o] = nx; gb.normal[o + 1] = ny; gb.normal[o + 2] = nz;
}

/** World position of stage pixel (x, y) at depth `depth`; ground plane z = 0 where nothing was drawn. */
export function unprojectPixel(view: RenderView, x: number, y: number, depth: number): [number, number, number] {
  const a = y - view.originY;
  if (!(depth > -1e8)) return [x - view.originX, a / view.squash, 0];
  const det = view.squash * view.sinE + view.lift * view.cosE;
  return [x - view.originX, (a * view.sinE + view.lift * depth) / det, (view.squash * depth - view.cosE * a) / det];
}

// ------------------------------------------------------------------------------------ lighting

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
let acc = new Float32Array(0);

const rgbOf = (c: ColorInput | undefined, fallback: number): [number, number, number] => {
  const p = c === undefined ? fallback : parseColor(c);
  return [(p & 255) / 255, ((p >>> 8) & 255) / 255, ((p >>> 16) & 255) / 255];
};

/**
 * Light the frame in `stage`. Call after the voxels are drawn (e.g. from a scene or controller
 * `postProcess(stage, view)` hook) and before bloom, grading or upscaling. Enables the G-buffer if it
 * is missing, so the first frame after that call is unlit.
 */
export function applyLighting(stage: Stage, view: RenderView, opts: LightingOptions = {}): void {
  const gb = enableGBuffer(stage);
  const { aw, ah, buf32, zBuf, idBuf, emiBuf } = stage;
  const { normal, albedo, id } = gb;
  const n = aw * ah;
  const { originX: ox, originY: oy, squash: sq, lift, sinE, cosE } = view;
  const det = sq * sinE + lift * cosE;
  const lights = opts.lights ?? [];

  // 1. ambient
  const amb = opts.ambient ?? 1;
  if (amb !== 1) {
    for (let i = 0; i < n; i++) {
      if (emiBuf[i]) continue;
      const c = buf32[i];
      buf32[i] = ((c & 0xff000000) | (Math.min(255, ((c >>> 16) & 255) * amb) << 16) | (Math.min(255, ((c >>> 8) & 255) * amb) << 8) | Math.min(255, (c & 255) * amb)) >>> 0;
    }
  }

  // 2. surface lights (accumulated per pixel, then added as albedo x light)
  if (acc.length < n * 3) acc = new Float32Array(n * 3);
  let bx0 = aw, by0 = ah, bx1 = -1, by1 = -1;
  const lit = (i: number): boolean => albedo[i] !== 0 && id[i] === idBuf[i];
  for (const L of lights) {
    const r = L.radius ?? 60, r2 = r * r, inten = L.intensity ?? 1;
    const [cr, cg, cb] = rgbOf(L.color, 0xffffffff);
    let sdx = 0, sdy = 0, sdz = 0, cosO = -2, cosI = -2;
    if (L.dir) {
      const dl = Math.hypot(L.dir[0], L.dir[1], L.dir[2]) || 1;
      sdx = L.dir[0] / dl; sdy = L.dir[1] / dl; sdz = L.dir[2] / dl;
      const cone = ((L.cone ?? 25) * Math.PI) / 180;
      cosO = Math.cos(cone); cosI = Math.cos(cone * (1 - (L.softness ?? 0.35)));
    }
    const x0 = Math.max(0, Math.floor(ox + L.x - r)), x1 = Math.min(aw - 1, Math.ceil(ox + L.x + r));
    const y0 = Math.max(0, Math.floor(oy + (L.y - r) * sq - (L.z + r) * lift));
    const y1 = Math.min(ah - 1, Math.ceil(oy + (L.y + r) * sq - Math.max(0, L.z - r) * lift));
    if (x0 > x1 || y0 > y1) continue;
    if (x0 < bx0) bx0 = x0; if (y0 < by0) by0 = y0; if (x1 > bx1) bx1 = x1; if (y1 > by1) by1 = y1;
    for (let py = y0; py <= y1; py++) {
      const a = py - oy;
      for (let px = x0; px <= x1; px++) {
        const i = py * aw + px;
        if (!lit(i)) continue;
        const d = zBuf[i];
        const wx = px - ox;
        let wy: number, wz: number;
        if (d > -1e8) { wy = (a * sinE + lift * d) / det; wz = (sq * d - cosE * a) / det; } else { wy = a / sq; wz = 0; }
        let lx = L.x - wx, ly = L.y - wy, lz = L.z - wz;
        const d2 = lx * lx + ly * ly + lz * lz;
        if (d2 >= r2) continue;
        const dist = Math.sqrt(d2) || 1e-6;
        lx /= dist; ly /= dist; lz /= dist;
        const o = i * 3;
        const ndl = (normal[o] * lx + normal[o + 1] * ly + normal[o + 2] * lz) / 127;
        if (ndl <= 0) continue;
        let k = 1 - d2 / r2;
        k *= k * ndl * inten;
        if (L.dir) {
          const cd = -(lx * sdx + ly * sdy + lz * sdz);
          if (cd <= cosO) continue;
          if (cd < cosI) { const t = (cd - cosO) / (cosI - cosO); k *= t * t * (3 - 2 * t); }
        }
        if (L.shadows && shadowed(stage, view, wx + normal[o] / 127, wy + normal[o + 1] / 127, wz + normal[o + 2] / 127, L.x, L.y, L.z)) continue;
        acc[o] += cr * k; acc[o + 1] += cg * k; acc[o + 2] += cb * k;
      }
    }
  }

  // 3. emissive spill
  if (opts.spill) spill(stage, opts.spill, lit, () => {
    // spill may touch the whole frame
    bx0 = 0; by0 = 0; bx1 = aw - 1; by1 = ah - 1;
  });

  // combine: colour += albedo * light
  const bands = opts.bands ?? 0;
  for (let py = by0; py <= by1; py++) {
    for (let px = bx0; px <= bx1; px++) {
      const i = py * aw + px, o = i * 3;
      let ar = acc[o], ag = acc[o + 1], ab = acc[o + 2];
      if (ar === 0 && ag === 0 && ab === 0) continue;
      acc[o] = 0; acc[o + 1] = 0; acc[o + 2] = 0;
      if (bands > 0) { ar = Math.round(ar * bands) / bands; ag = Math.round(ag * bands) / bands; ab = Math.round(ab * bands) / bands; }
      const c = buf32[i], al = albedo[i];
      const r = (c & 255) + (al & 255) * ar, g = ((c >>> 8) & 255) + ((al >>> 8) & 255) * ag, b = ((c >>> 16) & 255) + ((al >>> 16) & 255) * ab;
      buf32[i] = ((c & 0xff000000) | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r)) >>> 0;
    }
  }

  // 4. rim light
  if (opts.rim) {
    const [rr, rg, rb] = rgbOf(opts.rim.color, 0xffffffff);
    const ri = opts.rim.intensity ?? 0.6;
    const [dx, dy] = opts.rim.dir ?? [-1, -1];
    const off = Math.round(dx) + Math.round(dy) * aw;
    for (let py = 1; py < ah - 1; py++) for (let px = 1; px < aw - 1; px++) {
      const i = py * aw + px, me = idBuf[i];
      if (!me || emiBuf[i]) continue;
      const j = i + off;
      if (idBuf[j] >> 7 === me >> 7 || !(zBuf[j] < zBuf[i] - 3)) continue;
      const c = buf32[i];
      const r = (c & 255) + 255 * rr * ri, g = ((c >>> 8) & 255) + 255 * rg * ri, b = ((c >>> 16) & 255) + 255 * rb * ri;
      buf32[i] = ((c & 0xff000000) | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r)) >>> 0;
    }
  }

  // 5. height fog (ordered dither keeps it crisp)
  if (opts.fog) {
    const [fr, fg, fb] = rgbOf(opts.fog.color, 0);
    const dens = opts.fog.density ?? 0.5, top = opts.fog.height ?? 40, far = opts.fog.distance ?? 0;
    for (let py = 0; py < ah; py++) {
      const a = py - oy, distK = far * (1 - py / ah);
      for (let px = 0; px < aw; px++) {
        const i = py * aw + px;
        if (emiBuf[i]) continue;
        const d = zBuf[i];
        const wz = d > -1e8 ? (sq * d - cosE * a) / det : 0;
        let f = dens * (wz >= top ? 0 : 1 - Math.max(0, wz) / top) + distK;
        if (f <= 0) continue;
        if (f > 1) f = 1;
        f = Math.floor(f * 16 + BAYER[((py & 3) << 2) | (px & 3)]) / 16;
        if (f <= 0) continue;
        const c = buf32[i];
        const r = (c & 255) * (1 - f) + fr * 255 * f, g = ((c >>> 8) & 255) * (1 - f) + fg * 255 * f, b = ((c >>> 16) & 255) * (1 - f) + fb * 255 * f;
        buf32[i] = ((c & 0xff000000) | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r)) >>> 0;
      }
    }
  }

  // 6. volumetric beams: integrate each light along the view ray above every pixel's surface
  const steps = Math.max(2, opts.volumetricSteps ?? 10);
  let vTop = opts.volumetricHeight ?? -Infinity;
  if (vTop === -Infinity) for (const L of lights) vTop = Math.max(vTop, L.z + 24);
  for (const L of lights) {
    const vol = L.volumetric ?? 0;
    if (vol <= 0) continue;
    const r = L.radius ?? 60, r2 = r * r, inten = L.intensity ?? 1;
    const [cr, cg, cb] = rgbOf(L.color, 0xffffffff);
    let sdx = 0, sdy = 0, sdz = 0, cosO = -2, cosI = -2;
    if (L.dir) {
      const dl = Math.hypot(L.dir[0], L.dir[1], L.dir[2]) || 1;
      sdx = L.dir[0] / dl; sdy = L.dir[1] / dl; sdz = L.dir[2] / dl;
      const cone = ((L.cone ?? 25) * Math.PI) / 180;
      cosO = Math.cos(cone); cosI = Math.cos(cone * (1 - (L.softness ?? 0.35)));
    }
    const x0 = Math.max(0, Math.floor(ox + L.x - r)), x1 = Math.min(aw - 1, Math.ceil(ox + L.x + r));
    const y0 = Math.max(0, Math.floor(oy + (L.y - r) * sq - vTop * lift));
    const y1 = Math.min(ah - 1, Math.ceil(oy + (L.y + r) * sq));
    const norm = vol * inten / (steps * 0.5);
    for (let py = y0; py <= y1; py++) {
      const a = py - oy;
      for (let px = x0; px <= x1; px++) {
        const i = py * aw + px;
        const d = zBuf[i];
        const zs = d > -1e8 ? Math.max(0, (sq * d - cosE * a) / det) : 0;
        if (zs >= vTop) continue;
        const wx = px - ox, dz = (vTop - zs) / steps;
        const jit = BAYER[((py & 3) << 2) | (px & 3)];
        let sum = 0;
        for (let s = 0; s < steps; s++) {
          const wz = zs + (s + jit) * dz;
          const wy = (a + wz * lift) / sq;
          const lx = L.x - wx, ly = L.y - wy, lz = L.z - wz;
          const d2 = lx * lx + ly * ly + lz * lz;
          if (d2 >= r2) continue;
          let k = 1 - d2 / r2;
          k *= k;
          if (L.dir) {
            const dist = Math.sqrt(d2) || 1e-6;
            const cd = -(lx * sdx + ly * sdy + lz * sdz) / dist;
            if (cd <= cosO) continue;
            if (cd < cosI) { const t = (cd - cosO) / (cosI - cosO); k *= t * t * (3 - 2 * t); }
          }
          sum += k;
        }
        if (sum <= 0) continue;
        let v = sum * norm * Math.min(1, (vTop - zs) / vTop + 0.25);
        v = Math.floor(Math.min(1.5, v) * 10 + jit) / 10;
        if (v <= 0) continue;
        const c = buf32[i];
        const rr = (c & 255) + 255 * cr * v, gg = ((c >>> 8) & 255) + 255 * cg * v, bb = ((c >>> 16) & 255) + 255 * cb * v;
        buf32[i] = ((c & 0xff000000) | ((bb > 255 ? 255 : bb) << 16) | ((gg > 255 ? 255 : gg) << 8) | (rr > 255 ? 255 : rr)) >>> 0;
      }
    }
  }

  // The surface buffer describes one frame; clear it so pixels nobody redraws are not lit again.
  albedo.fill(0);
}

/** Screen-space shadow test: march from the surface towards the light through the depth buffer. */
function shadowed(stage: Stage, view: RenderView, px: number, py: number, pz: number, lx: number, ly: number, lz: number): boolean {
  const { aw, ah, zBuf } = stage;
  const { originX: ox, originY: oy, squash: sq, lift, sinE, cosE } = view;
  const STEPS = 12;
  for (let s = 1; s < STEPS; s++) {
    const t = s / STEPS;
    const qx = px + (lx - px) * t, qy = py + (ly - py) * t, qz = pz + (lz - pz) * t;
    const sx = Math.round(ox + qx), sy = Math.round(oy + qy * sq - qz * lift);
    if (sx < 0 || sx >= aw || sy < 0 || sy >= ah) return false;
    const zs = zBuf[sy * aw + sx];
    const dq = qy * cosE + qz * sinE;
    if (zs > dq + 1.5 && zs < dq + 10) return true;
  }
  return false;
}

let spillBuf = new Float32Array(0), spillTmp = new Float32Array(0);

/** Blur the emissive pixels' colours at half resolution and add them to lit surfaces. */
function spill(stage: Stage, o: SpillOptions, lit: (i: number) => boolean, touchAll: () => void): void {
  const { aw, ah, buf32, emiBuf } = stage;
  const hw = (aw + 1) >> 1, hh = (ah + 1) >> 1, hn = hw * hh;
  if (spillBuf.length < hn * 3) { spillBuf = new Float32Array(hn * 3); spillTmp = new Float32Array(hn * 3); }
  spillBuf.fill(0, 0, hn * 3);
  let any = false;
  for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) {
    const i = y * aw + x;
    if (!emiBuf[i]) continue;
    any = true;
    const c = buf32[i], h = ((y >> 1) * hw + (x >> 1)) * 3;
    spillBuf[h] += (c & 255) / 255; spillBuf[h + 1] += ((c >>> 8) & 255) / 255; spillBuf[h + 2] += ((c >>> 16) & 255) / 255;
  }
  if (!any) return;
  touchAll();
  const rad = Math.max(1, Math.round((o.radius ?? 10) / 2 / 1.7));
  for (let pass = 0; pass < 3; pass++) {
    boxBlur(spillBuf, spillTmp, hw, hh, rad, true);
    boxBlur(spillTmp, spillBuf, hw, hh, rad, false);
  }
  const k = (o.intensity ?? 1) * 1.2;
  for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) {
    const i = y * aw + x;
    if (!lit(i)) continue;
    const h = ((y >> 1) * hw + (x >> 1)) * 3, a = i * 3;
    acc[a] += spillBuf[h] * k; acc[a + 1] += spillBuf[h + 1] * k; acc[a + 2] += spillBuf[h + 2] * k;
  }
}

function boxBlur(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, horizontal: boolean): void {
  const inv = 1 / (2 * r + 1);
  const len = horizontal ? w : h, lines = horizontal ? h : w;
  const step = horizontal ? 1 : w;
  for (let line = 0; line < lines; line++) {
    const base = horizontal ? line * w : line;
    for (let ch = 0; ch < 3; ch++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) { const p = Math.min(len - 1, Math.max(0, k)); sum += src[(base + p * step) * 3 + ch]; }
      for (let p = 0; p < len; p++) {
        dst[(base + p * step) * 3 + ch] = sum * inv;
        const add = Math.min(len - 1, p + r + 1), rem = Math.max(0, p - r);
        sum += src[(base + add * step) * 3 + ch] - src[(base + rem * step) * 3 + ch];
      }
    }
  }
}
