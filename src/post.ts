import { BAYER4, clamp, parseColor } from "./math.js";
import type { ColorInput, Stage } from "./types.js";

/** Options for `applyBloom`. */
export interface BloomOptions {
  /** Blur radius in art pixels (default 3). The blur runs at half resolution. */
  radius?: number;
  /** Glow strength multiplier (default 1). */
  intensity?: number;
  /** Box-blur passes; 2–3 approximate a Gaussian (default 2). */
  passes?: number;
  /**
   * Also let bright non-emissive pixels glow when their luminance (0..255) exceeds this
   * (default: only emissive voxels glow).
   */
  threshold?: number;
  /** Multiply the glow colour by this tint (default: the source colours). */
  tint?: ColorInput;
  /** Posterize the glow into this many brightness rings for a crisp pixel-art halo (default 0 = smooth). */
  levels?: number;
  /** With `levels`, dither between rings using a 4×4 Bayer pattern instead of hard edges (default false). */
  dither?: boolean;
  /** Leave the glowing pixels themselves untouched; only add the halo around them (default true). */
  haloOnly?: boolean;
  /**
   * Blur strategy: `"sparse"` splats a kernel per glowing cell (fast for small lights), `"dense"` box-blurs
   * the bounding rectangle (fast for large glowing areas). Both give the same image. Default `"auto"`.
   */
  mode?: "auto" | "sparse" | "dense";
}

interface Scratch {
  hw: number; hh: number;
  r: Float32Array; g: Float32Array; b: Float32Array; t: Float32Array; chans: Float32Array[];
  /** 1 + index into the source list per half-res cell (0 = none); sparse path bookkeeping. */
  mark: Int32Array; src: Int32Array; sr: Float32Array; sg: Float32Array; sb: Float32Array;
  touched: Int32Array; seen: Uint8Array;
}
const scratchFor = new WeakMap<Stage, Scratch>();

function getScratch(stage: Stage): Scratch {
  const hw = (stage.aw + 1) >> 1, hh = (stage.ah + 1) >> 1;
  let s = scratchFor.get(stage);
  if (!s || s.hw !== hw || s.hh !== hh) {
    const n = hw * hh;
    const r = new Float32Array(n), g = new Float32Array(n), b = new Float32Array(n);
    s = {
      hw, hh, r, g, b, t: new Float32Array(Math.max(hw, hh)), chans: [r, g, b],
      mark: new Int32Array(n), src: new Int32Array(n), sr: new Float32Array(n), sg: new Float32Array(n), sb: new Float32Array(n),
      touched: new Int32Array(n), seen: new Uint8Array(n),
    };
    scratchFor.set(stage, s);
  }
  return s;
}

// 1D kernel equal to `passes` normalized box filters of width 2r+1 convolved together.
const kernelCache = new Map<number, Float32Array>();
function blurKernel(r: number, passes: number): Float32Array {
  const key = r * 8 + passes;
  let k = kernelCache.get(key);
  if (k) return k;
  let cur = new Float64Array([1]);
  const w = 2 * r + 1;
  for (let p = 0; p < passes; p++) {
    const next = new Float64Array(cur.length + w - 1);
    for (let i = 0; i < cur.length; i++) for (let j = 0; j < w; j++) next[i + j] += cur[i] / w;
    cur = next;
  }
  k = Float32Array.from(cur);
  kernelCache.set(key, k);
  return k;
}

// One horizontal or vertical running-sum box blur over a sub-rectangle of a half-res channel.
// Outside the rectangle counts as zero, so the glow fades out instead of smearing edges.
function boxBlur(ch: Float32Array, tmp: Float32Array, hw: number, x0: number, y0: number, x1: number, y1: number, r: number, horizontal: boolean): void {
  const inv = 1 / (2 * r + 1);
  const outer0 = horizontal ? y0 : x0, outer1 = horizontal ? y1 : x1;
  const lo = horizontal ? x0 : y0, len = (horizontal ? x1 : y1) - lo + 1;
  const step = horizontal ? 1 : hw;
  for (let o = outer0; o <= outer1; o++) {
    const base = horizontal ? o * hw + lo : lo * hw + o;
    for (let i = 0, j = base; i < len; i++, j += step) tmp[i] = ch[j];
    let acc = 0;
    for (let i = 0; i <= r && i < len; i++) acc += tmp[i];
    for (let i = 0, j = base; i < len; i++, j += step) {
      ch[j] = acc * inv;
      const add = i + r + 1, sub = i - r;
      if (add < len) acc += tmp[add];
      if (sub >= 0) acc -= tmp[sub];
    }
  }
}

/**
 * Additive glow around emissive pixels (`stage.emiBuf`), and optionally around very bright pixels.
 * Runs on the stage in place: half-res downsample of the glowing pixels, separable box blur, then an
 * additive composite inside the affected rectangle. Returns immediately when nothing glows, and
 * reuses scratch buffers per stage, so it allocates nothing per frame.
 *
 * @example
 * createSpriteStack(canvas, { volume, postProcess: (st) => applyBloom(st, { radius: 4 }) });
 */
export function applyBloom(stage: Stage, opts: BloomOptions = {}): void {
  const { aw, ah, buf32, emiBuf } = stage;
  const radius = Math.max(1, opts.radius ?? 3);
  const intensity = opts.intensity ?? 1;
  const passes = Math.max(1, Math.min(4, Math.round(opts.passes ?? 2)));
  const threshold = opts.threshold;
  const levels = Math.max(0, Math.round(opts.levels ?? 0));
  const haloOnly = opts.haloOnly ?? true;
  const dither = opts.dither ?? false;
  let tr = 1, tg = 1, tb = 1;
  if (opts.tint !== undefined) {
    const t = parseColor(opts.tint);
    tr = (t & 255) / 255; tg = ((t >>> 8) & 255) / 255; tb = ((t >>> 16) & 255) / 255;
  }
  if (!(intensity > 0)) return;

  // 1. Find glowing pixels and their bounding box. Emissive pixels can only exist where something was
  // drawn since the last clear, so scan the dirty rectangle (whole stage when it is unknown).
  const hasThr = threshold !== undefined;
  const full = stage._dirtyAll || hasThr;
  const sx0 = full ? 0 : Math.max(0, stage.dirtyX0), sx1 = full ? aw - 1 : Math.min(aw - 1, stage.dirtyX1);
  const sy0 = full ? 0 : Math.max(0, stage.dirtyY0), sy1 = full ? ah - 1 : Math.min(ah - 1, stage.dirtyY1);
  if (!full && (sx1 < sx0 || sy1 < sy0)) return;
  let gx0 = aw, gy0 = ah, gx1 = -1, gy1 = -1;
  for (let y = sy0; y <= sy1; y++) {
    const row = y * aw;
    for (let x = sx0; x <= sx1; x++) {
      const i = row + x;
      let on = emiBuf[i] !== 0;
      if (!on && hasThr) {
        const c = buf32[i];
        if ((c >>> 24) !== 0) on = 0.299 * (c & 255) + 0.587 * ((c >>> 8) & 255) + 0.114 * ((c >>> 16) & 255) > threshold!;
      }
      if (!on) continue;
      if (x < gx0) gx0 = x;
      if (x > gx1) gx1 = x;
      if (y < gy0) gy0 = y;
      if (y > gy1) gy1 = y;
    }
  }
  if (gx1 < gx0) return;

  const S = getScratch(stage);
  const { hw, hh, r: R, g: G, b: B, t: T } = S;
  const hr = Math.max(1, Math.round(radius / 2));
  const reach = hr * passes + 1;
  const hx0 = Math.max(0, (gx0 >> 1) - reach), hy0 = Math.max(0, (gy0 >> 1) - reach);
  const hx1 = Math.min(hw - 1, (gx1 >> 1) + reach), hy1 = Math.min(hh - 1, (gy1 >> 1) + reach);

  // 2. Gather glowing pixels into half-res source cells (average of each 2x2 block).
  const { mark, src, sr, sg, sb } = S;
  let nSrc = 0;
  for (let y = gy0; y <= gy1; y++) {
    const row = y * aw, ho = (y >> 1) * hw;
    for (let x = gx0; x <= gx1; x++) {
      const i = row + x;
      let on = emiBuf[i] !== 0;
      const c = buf32[i];
      if (!on && hasThr && (c >>> 24) !== 0) on = 0.299 * (c & 255) + 0.587 * ((c >>> 8) & 255) + 0.114 * ((c >>> 16) & 255) > threshold!;
      if (!on) continue;
      const hi = ho + (x >> 1);
      let m = mark[hi];
      if (m === 0) { m = ++nSrc; mark[hi] = m; src[m - 1] = hi; sr[m - 1] = 0; sg[m - 1] = 0; sb[m - 1] = 0; }
      sr[m - 1] += (c & 255) * 0.25; sg[m - 1] += ((c >>> 8) & 255) * 0.25; sb[m - 1] += ((c >>> 16) & 255) * 0.25;
    }
  }
  for (let s2 = 0; s2 < nSrc; s2++) mark[src[s2]] = 0;

  const K = blurKernel(hr, passes);
  const L = K.length, half = (L - 1) >> 1;
  const rectArea = (hx1 - hx0 + 1) * (hy1 - hy0 + 1);
  const { touched, seen } = S;
  let nTouched = 0;
  const mode = opts.mode ?? "auto";
  if (mode === "sparse" || (mode === "auto" && nSrc * L * L <= rectArea * 6)) {
    // 3a. Sparse: splat each source cell's 2D kernel (outer product of K) into the accumulators.
    for (let s2 = 0; s2 < nSrc; s2++) {
      const hi = src[s2];
      const cy0 = (hi / hw) | 0, cx0 = hi - cy0 * hw;
      const r0 = sr[s2], g0 = sg[s2], b0 = sb[s2];
      for (let dy = -half; dy <= half; dy++) {
        const yy = cy0 + dy;
        if (yy < 0 || yy >= hh) continue;
        const wy = K[dy + half], ro = yy * hw;
        for (let dx = -half; dx <= half; dx++) {
          const xx = cx0 + dx;
          if (xx < 0 || xx >= hw) continue;
          const w = wy * K[dx + half], j = ro + xx;
          if (!seen[j]) { seen[j] = 1; R[j] = 0; G[j] = 0; B[j] = 0; touched[nTouched++] = j; }
          R[j] += r0 * w; G[j] += g0 * w; B[j] += b0 * w;
        }
      }
    }
  } else {
    // 3b. Dense: separable running-sum box blur over the working rectangle.
    for (let y = hy0; y <= hy1; y++) {
      const ho = y * hw;
      for (let x = hx0; x <= hx1; x++) { R[ho + x] = 0; G[ho + x] = 0; B[ho + x] = 0; }
    }
    for (let s2 = 0; s2 < nSrc; s2++) { const j = src[s2]; R[j] = sr[s2]; G[j] = sg[s2]; B[j] = sb[s2]; }
    for (let p = 0; p < passes; p++) {
      for (const ch of S.chans) {
        boxBlur(ch, T, hw, hx0, hy0, hx1, hy1, hr, true);
        boxBlur(ch, T, hw, hx0, hy0, hx1, hy1, hr, false);
      }
    }
    for (let y = hy0; y <= hy1; y++) {
      const ho = y * hw;
      for (let x = hx0; x <= hx1; x++) if (R[ho + x] > 0.01 || G[ho + x] > 0.01 || B[ho + x] > 0.01) touched[nTouched++] = ho + x;
    }
  }

  // 4. Additive composite of every touched half-res cell onto its 2x2 full-res block.
  const k = 1.6 + 0.9 * hr * passes;
  const glowMax = 166 * intensity;
  let fx0 = aw, fy0 = ah, fx1 = -1, fy1 = -1;
  for (let t = 0; t < nTouched; t++) {
    const hi = touched[t];
    seen[hi] = 0;
    const cy0 = (hi / hw) | 0, cx0 = hi - cy0 * hw;
    let ar0 = R[hi] * k * tr, ag0 = G[hi] * k * tg, ab0 = B[hi] * k * tb;
    let peak0 = ar0 > ag0 ? (ar0 > ab0 ? ar0 : ab0) : (ag0 > ab0 ? ag0 : ab0);
    if (peak0 < 1) continue;
    // Soft knee: small sources keep a visible halo, large bright areas saturate near glowMax.
    const mapped = glowMax * (1 - Math.exp(-peak0 / glowMax));
    const tm = mapped / peak0;
    ar0 *= tm; ag0 *= tm; ab0 *= tm; peak0 = mapped;
    if (peak0 < 1) continue;
    for (let sub = 0; sub < 4; sub++) {
      const x = cx0 * 2 + (sub & 1), y = cy0 * 2 + (sub >> 1);
      if (x >= aw || y >= ah) continue;
      const i = y * aw + x;
      if (haloOnly && emiBuf[i] !== 0) continue;
      let ar = ar0, ag = ag0, ab = ab0, peak = peak0;
      if (levels > 0) {
        // Quantize the halo strength into `levels` rings (optionally dithered across ring edges).
        const q = clamp(peak / 255, 0, 1) * levels;
        let step = Math.floor(q + 0.5);
        if (dither && q >= 0.5) step = Math.floor(q) + (q - Math.floor(q) > (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16 ? 1 : 0);
        if (step <= 0) continue;
        const sc = (Math.min(step, levels) / levels) * 255 / peak;
        ar *= sc; ag *= sc; ab *= sc; peak *= sc;
      }
      const c = buf32[i];
      const a = c >>> 24;
      let r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
      if (a === 255) {
        r = Math.min(255, r + ar) | 0; g = Math.min(255, g + ag) | 0; b = Math.min(255, b + ab) | 0;
        buf32[i] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
      } else {
        // Transparent or translucent background: the glow becomes coverage (non-premultiplied output).
        const ga = Math.min(255, peak);
        const na = Math.min(255, a + ga * (1 - a / 255));
        if (na <= 0) continue;
        const wSrc = (a * (1 - ga / 255)) / na, wGlow = ga / na;
        const gs = 255 / Math.max(1, peak);
        r = Math.min(255, r * wSrc + ar * gs * wGlow) | 0;
        g = Math.min(255, g * wSrc + ag * gs * wGlow) | 0;
        b = Math.min(255, b * wSrc + ab * gs * wGlow) | 0;
        buf32[i] = (((na | 0) << 24) | (b << 16) | (g << 8) | r) >>> 0;
      }
      if (x < fx0) fx0 = x;
      if (x > fx1) fx1 = x;
      if (y < fy0) fy0 = y;
      if (y > fy1) fy1 = y;
    }
  }
  if (fx1 < fx0) return;
  stage.markDirty(fx0, fy0, fx1, fy1);
}
