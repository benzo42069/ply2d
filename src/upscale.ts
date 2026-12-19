/**
 * Pixel-art upscaling for ply2d (`ply2d/upscale`). The Scale2x / Scale3x family (AdvMAME) rounds
 * stair-stepped diagonals and curves while keeping every colour from the source: no blur, no new
 * colours. Scale4x is Scale2x applied twice.
 *
 * @example
 * const up = createUpscaler({ factor: 3 });
 * const img = up.apply(stage.buf32, stage.aw, stage.ah); // { data: Uint32Array, width, height }
 */

export type UpscaleMethod = "scale" | "nearest";

export interface UpscaleResult {
  /** Packed RGBA pixels (same layout as `Stage.buf32`). */
  data: Uint32Array;
  width: number;
  height: number;
}

/** A reusable upscaler (keeps its output buffers between frames). */
export interface Upscaler {
  readonly factor: number;
  readonly method: UpscaleMethod;
  apply(src: Uint32Array, width: number, height: number): UpscaleResult;
}

function scale2x(src: Uint32Array, w: number, h: number, out: Uint32Array): void {
  const ow = w * 2;
  for (let y = 0; y < h; y++) {
    const up = y > 0 ? y - 1 : 0, dn = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const lf = x > 0 ? x - 1 : 0, rt = x < w - 1 ? x + 1 : x;
      const E = src[y * w + x];
      const B = src[up * w + x], H = src[dn * w + x], D = src[y * w + lf], F = src[y * w + rt];
      const o = y * 2 * ow + x * 2;
      if (B !== H && D !== F) {
        out[o] = D === B ? D : E;
        out[o + 1] = B === F ? F : E;
        out[o + ow] = D === H ? D : E;
        out[o + ow + 1] = H === F ? F : E;
      } else {
        out[o] = E; out[o + 1] = E; out[o + ow] = E; out[o + ow + 1] = E;
      }
    }
  }
}

function scale3x(src: Uint32Array, w: number, h: number, out: Uint32Array): void {
  const ow = w * 3;
  for (let y = 0; y < h; y++) {
    const up = y > 0 ? y - 1 : 0, dn = y < h - 1 ? y + 1 : y;
    for (let x = 0; x < w; x++) {
      const lf = x > 0 ? x - 1 : 0, rt = x < w - 1 ? x + 1 : x;
      const A = src[up * w + lf], B = src[up * w + x], C = src[up * w + rt];
      const D = src[y * w + lf], E = src[y * w + x], F = src[y * w + rt];
      const G = src[dn * w + lf], H = src[dn * w + x], I = src[dn * w + rt];
      const o = y * 3 * ow + x * 3;
      if (B !== H && D !== F) {
        out[o] = D === B ? D : E;
        out[o + 1] = (D === B && E !== C) || (B === F && E !== A) ? B : E;
        out[o + 2] = B === F ? F : E;
        out[o + ow] = (D === B && E !== G) || (D === H && E !== A) ? D : E;
        out[o + ow + 1] = E;
        out[o + ow + 2] = (B === F && E !== I) || (H === F && E !== C) ? F : E;
        out[o + 2 * ow] = D === H ? D : E;
        out[o + 2 * ow + 1] = (D === H && E !== I) || (H === F && E !== G) ? H : E;
        out[o + 2 * ow + 2] = H === F ? F : E;
      } else {
        for (let k = 0; k < 3; k++) { const r = o + k * ow; out[r] = E; out[r + 1] = E; out[r + 2] = E; }
      }
    }
  }
}

function nearest(src: Uint32Array, w: number, h: number, f: number, out: Uint32Array): void {
  const ow = w * f;
  for (let y = 0; y < h; y++) {
    const row = y * f * ow;
    for (let x = 0; x < w; x++) {
      const c = src[y * w + x], o = row + x * f;
      for (let i = 0; i < f; i++) out[o + i] = c;
    }
    for (let k = 1; k < f; k++) out.copyWithin(row + k * ow, row, row + ow);
  }
}

/**
 * Upscale packed RGBA pixels by 2, 3 or 4. `method: "scale"` (default) is Scale2x/Scale3x/Scale4x;
 * `"nearest"` repeats pixels. Pass `out` (at least `w*f * h*f` long) to avoid allocating.
 */
export function upscale(src: Uint32Array, width: number, height: number, factor: 2 | 3 | 4, method: UpscaleMethod = "scale", out?: Uint32Array, tmp?: Uint32Array): UpscaleResult {
  if (factor !== 2 && factor !== 3 && factor !== 4) throw new RangeError("upscale factor must be 2, 3 or 4");
  const n = width * factor * height * factor;
  const data = out && out.length >= n ? out : new Uint32Array(n);
  if (method === "nearest") nearest(src, width, height, factor, data);
  else if (factor === 2) scale2x(src, width, height, data);
  else if (factor === 3) scale3x(src, width, height, data);
  else {
    const mid = tmp && tmp.length >= width * height * 4 ? tmp : new Uint32Array(width * height * 4);
    scale2x(src, width, height, mid);
    scale2x(mid, width * 2, height * 2, data);
  }
  return { data: data.length === n ? data : data.subarray(0, n), width: width * factor, height: height * factor };
}

/** Create a reusable upscaler for a fixed factor and method. */
export function createUpscaler(opts: { factor: 2 | 3 | 4; method?: UpscaleMethod }): Upscaler {
  const factor = opts.factor, method = opts.method ?? "scale";
  if (factor !== 2 && factor !== 3 && factor !== 4) throw new RangeError("upscale factor must be 2, 3 or 4");
  let out = new Uint32Array(0), tmp = new Uint32Array(0);
  return {
    factor, method,
    apply(src, width, height) {
      const n = width * height * factor * factor;
      if (out.length !== n) out = new Uint32Array(n);
      if (factor === 4 && method === "scale" && tmp.length !== width * height * 4) tmp = new Uint32Array(width * height * 4);
      return upscale(src, width, height, factor, method, out, tmp);
    },
  };
}
