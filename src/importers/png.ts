import type { RgbaImage } from "../types.js";
import { deflateZlib, inflateZlib } from "./deflate.js";

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

let crcTable: Uint32Array | null = null;
function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  crcTable = t;
  return t;
}

function crc32(bytes: Uint8Array, start: number, len: number): number {
  const t = getCrcTable();
  let c = 0xffffffff;
  for (let i = start; i < start + len; i++) c = t[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 4 + data.length), false);
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== PNG_SIG[i]) return false;
  return true;
}

/**
 * Encode an 8-bit RGBA image buffer into a valid PNG byte stream (zero dependencies).
 */
export async function encodePng(img: RgbaImage): Promise<Uint8Array> {
  const { width, height, data } = img;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const stride = width * 4;
  if (data.length < stride * height) {
    throw new RangeError(`PNG buffer too short: expected >= ${stride * height}, got ${data.length}`);
  }
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (stride + 1);
    raw[dst] = 0;
    raw.set(data.subarray(y * stride, y * stride + stride), dst + 1);
  }
  const compressed = await deflateZlib(raw);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const cIhdr = makeChunk("IHDR", ihdr);
  const cIdat = makeChunk("IDAT", compressed);
  const cIend = makeChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(8 + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  out.set(PNG_SIG, off); off += 8;
  out.set(cIhdr, off); off += cIhdr.length;
  out.set(cIdat, off); off += cIdat.length;
  out.set(cIend, off);
  return out;
}

/**
 * Decode a non-interlaced 8-bit PNG (grayscale, RGB, indexed, grayscale+alpha, or RGBA)
 * into an `RgbaImage` with zero external dependencies.
 */
export async function decodePng(bytes: Uint8Array): Promise<RgbaImage> {
  if (!isPngBytes(bytes)) throw new Error("Invalid PNG signature");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  let sawIhdr = false;
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let idatTotal = 0;

  while (off + 12 <= bytes.length) {
    const len = dv.getUint32(off, false);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) throw new Error(`Truncated PNG chunk '${type}'`);
    if (type === "IHDR") {
      if (len < 13) throw new Error("Invalid IHDR chunk length");
      width = dv.getUint32(dataStart, false);
      height = dv.getUint32(dataStart + 4, false);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      interlace = bytes[dataStart + 12];
      sawIhdr = true;
    } else if (type === "PLTE") {
      plte = bytes.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
      idatTotal += len;
    } else if (type === "IEND") {
      break;
    }
    off = dataEnd + 4;
  }

  if (!sawIhdr || width <= 0 || height <= 0) throw new Error("Missing or invalid PNG IHDR chunk");
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth ${bitDepth} (only 8-bit PNGs are supported)`);
  if (interlace !== 0) throw new Error("Interlaced PNGs are not supported");
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) throw new Error(`Unsupported PNG color type ${colorType}`);
  if (colorType === 3 && !plte) throw new Error("Indexed PNG is missing PLTE palette chunk");

  const compressed = new Uint8Array(idatTotal);
  let pos = 0;
  for (const c of idatChunks) { compressed.set(c, pos); pos += c.length; }
  const raw = await inflateZlib(compressed);
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error("Decompressed PNG scanline data is truncated");

  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  const out = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    const rOff = y * (stride + 1);
    const filter = raw[rOff];
    for (let i = 0; i < stride; i++) {
      const x = raw[rOff + 1 + i];
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v: number;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = (x + a) & 0xff; break;
        case 2: v = (x + b) & 0xff; break;
        case 3: v = (x + ((a + b) >> 1)) & 0xff; break;
        case 4: v = (x + paeth(a, b, c)) & 0xff; break;
        default: throw new Error(`Invalid PNG scanline filter ${filter} on row ${y}`);
      }
      cur[i] = v;
    }
    const dRow = y * width * 4;
    if (colorType === 6) {
      out.set(cur, dRow);
    } else if (colorType === 2) {
      const keyR = trns && trns.length >= 6 ? trns[1] : -1;
      const keyG = trns && trns.length >= 6 ? trns[3] : -1;
      const keyB = trns && trns.length >= 6 ? trns[5] : -1;
      for (let x = 0; x < width; x++) {
        const s = x * 3, d = dRow + x * 4;
        const r = cur[s], g = cur[s + 1], b = cur[s + 2];
        out[d] = r; out[d + 1] = g; out[d + 2] = b;
        out[d + 3] = (r === keyR && g === keyG && b === keyB) ? 0 : 255;
      }
    } else if (colorType === 3 && plte) {
      for (let x = 0; x < width; x++) {
        const idx = cur[x], d = dRow + x * 4, p = idx * 3;
        out[d] = p + 2 < plte.length ? plte[p] : 0;
        out[d + 1] = p + 2 < plte.length ? plte[p + 1] : 0;
        out[d + 2] = p + 2 < plte.length ? plte[p + 2] : 0;
        out[d + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    } else if (colorType === 0) {
      const keyG = trns && trns.length >= 2 ? trns[1] : -1;
      for (let x = 0; x < width; x++) {
        const g = cur[x], d = dRow + x * 4;
        out[d] = g; out[d + 1] = g; out[d + 2] = g;
        out[d + 3] = g === keyG ? 0 : 255;
      }
    } else {
      for (let x = 0; x < width; x++) {
        const s = x * 2, d = dRow + x * 4, g = cur[s];
        out[d] = g; out[d + 1] = g; out[d + 2] = g; out[d + 3] = cur[s + 1];
      }
    }
    prev.set(cur);
  }
  return { width, height, data: out };
}
