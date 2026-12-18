import type { RgbaImage, Volume } from "../types.js";
import { computeNormals, decodeStripVolume } from "../volume.js";
import { inflateZlib } from "./deflate.js";

const decoder = new TextDecoder();

export function isAsepriteBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 128 && bytes[4] === 0xe0 && bytes[5] === 0xa5;
}

export interface ParseAsepriteOptions {
  name?: string;
  /** Zero-based frame index to import (default 0). */
  frame?: number;
  /** Include hidden Aseprite layers as slices (default false). */
  includeHidden?: boolean;
  /** Compute smooth 3D normals automatically (default true). */
  normals?: boolean;
}

interface RawCel {
  layerIndex: number;
  x: number;
  y: number;
  opacity: number;
  w: number;
  h: number;
  pixels: Uint8Array;
}

/** An Aseprite animation tag (a named frame range, e.g. "walk"). */
export interface AsepriteTag {
  name: string;
  from: number;
  to: number;
  direction: "forward" | "reverse" | "pingpong" | "pingpong_reverse";
  /** Times to repeat (0 = forever, Aseprite 1.3+). */
  repeat: number;
}

interface AseFile {
  width: number;
  height: number;
  colorDepth: number;
  transparentIndex: number;
  layers: Array<{ name: string; visible: boolean; isImage: boolean; opacity: number }>;
  palette: Uint8ClampedArray;
  frameCels: Array<Map<number, RawCel>>;
  durations: number[];
  tags: AsepriteTag[];
  frameCount: number;
}

const TAG_DIRS: AsepriteTag["direction"][] = ["forward", "reverse", "pingpong", "pingpong_reverse"];

async function readAseprite(bytes: Uint8Array, lastFrame: number): Promise<AseFile> {
  if (!isAsepriteBytes(bytes)) {
    throw new Error("Invalid Aseprite header (expected magic 0xA5E0)");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameCount = dv.getUint16(6, true);
  const width = dv.getUint16(8, true);
  const height = dv.getUint16(10, true);
  const colorDepth = dv.getUint16(12, true);
  const headerSpeed = dv.getUint16(18, true); // WORD speed (deprecated) after the DWORD flags at 14
  const transparentIndex = bytes[28];
  if (lastFrame < 0 || lastFrame >= frameCount) {
    throw new RangeError(`Aseprite frame ${lastFrame} out of range (file has ${frameCount} frame(s))`);
  }
  if (colorDepth !== 32 && colorDepth !== 16 && colorDepth !== 8) {
    throw new Error(`Unsupported Aseprite color depth: ${colorDepth}`);
  }

  const layers: AseFile["layers"] = [];
  const palette = new Uint8ClampedArray(256 * 4);
  const frameCels: Array<Map<number, RawCel>> = [];
  const durations: number[] = [];
  const tags: AsepriteTag[] = [];

  let off = 128;
  for (let f = 0; f <= lastFrame; f++) {
    if (off + 16 > bytes.length) throw new Error(`Truncated Aseprite frame ${f}`);
    const frameBytes = dv.getUint32(off, true);
    const frameMagic = dv.getUint16(off + 4, true);
    if (frameMagic !== 0xf1fa) throw new Error(`Invalid Aseprite frame magic 0x${frameMagic.toString(16)}`);
    const oldChunks = dv.getUint16(off + 6, true);
    const duration = dv.getUint16(off + 8, true);
    durations.push(duration > 0 ? duration : headerSpeed > 0 ? headerSpeed : 100);
    const newChunks = dv.getUint32(off + 12, true);
    const numChunks = newChunks !== 0 ? newChunks : oldChunks;
    const frameEnd = off + frameBytes;
    let cOff = off + 16;
    const cels = new Map<number, RawCel>();

    for (let c = 0; c < numChunks; c++) {
      if (cOff + 6 > frameEnd) throw new Error(`Truncated Aseprite chunk in frame ${f}`);
      const cSize = dv.getUint32(cOff, true);
      const cType = dv.getUint16(cOff + 4, true);
      const dStart = cOff + 6;
      const dEnd = cOff + cSize;
      if (dEnd > frameEnd) throw new Error(`Aseprite chunk 0x${cType.toString(16)} exceeds frame bounds`);

      if (cType === 0x2004 && dStart + 18 <= dEnd) {
        const flags = dv.getUint16(dStart, true);
        const layerType = dv.getUint16(dStart + 2, true);
        const opacity = bytes[dStart + 12];
        const nameLen = dv.getUint16(dStart + 16, true);
        const name = decoder.decode(bytes.subarray(dStart + 18, Math.min(dEnd, dStart + 18 + nameLen)));
        layers.push({ name, visible: (flags & 1) !== 0, isImage: layerType === 0, opacity });
      } else if (cType === 0x2018 && dStart + 10 <= dEnd) {
        // Tags: WORD count, 8 reserved, then per tag WORD from, WORD to, BYTE dir, WORD repeat,
        // 6 reserved, 3 RGB, 1 extra, STRING name.
        const nTags = dv.getUint16(dStart, true);
        let p = dStart + 10;
        for (let t = 0; t < nTags && p + 19 <= dEnd; t++) {
          const from = dv.getUint16(p, true), to = dv.getUint16(p + 2, true);
          const dir = bytes[p + 4], repeat = dv.getUint16(p + 5, true);
          const nLen = dv.getUint16(p + 17, true);
          const name = decoder.decode(bytes.subarray(p + 19, Math.min(dEnd, p + 19 + nLen)));
          tags.push({ name, from, to, direction: TAG_DIRS[dir] ?? "forward", repeat });
          p += 19 + nLen;
        }
      } else if (cType === 0x2019 && dStart + 20 <= dEnd) {
        const first = dv.getUint32(dStart + 4, true);
        const last = dv.getUint32(dStart + 8, true);
        let p = dStart + 20;
        for (let i = first; i <= last && p + 6 <= dEnd; i++) {
          const entryFlags = dv.getUint16(p, true);
          const pi = (i & 255) * 4;
          palette[pi] = bytes[p + 2];
          palette[pi + 1] = bytes[p + 3];
          palette[pi + 2] = bytes[p + 4];
          palette[pi + 3] = bytes[p + 5];
          p += 6;
          if (entryFlags & 1) {
            const nLen = dv.getUint16(p, true);
            p += 2 + nLen;
          }
        }
      } else if (cType === 0x0004 && dStart + 2 <= dEnd) {
        const packets = dv.getUint16(dStart, true);
        let p = dStart + 2, idx = 0;
        for (let pk = 0; pk < packets && p + 2 <= dEnd; pk++) {
          idx += bytes[p];
          const count = bytes[p + 1] === 0 ? 256 : bytes[p + 1];
          p += 2;
          for (let i = 0; i < count && p + 3 <= dEnd; i++, idx++) {
            const pi = (idx & 255) * 4;
            palette[pi] = bytes[p]; palette[pi + 1] = bytes[p + 1]; palette[pi + 2] = bytes[p + 2]; palette[pi + 3] = 255;
            p += 3;
          }
        }
      } else if (cType === 0x2005 && dStart + 16 <= dEnd) {
        const layerIndex = dv.getUint16(dStart, true);
        const x = dv.getInt16(dStart + 2, true);
        const y = dv.getInt16(dStart + 4, true);
        const opacity = bytes[dStart + 6];
        const celType = dv.getUint16(dStart + 7, true);
        if (celType === 0 && dStart + 20 <= dEnd) {
          const cw = dv.getUint16(dStart + 16, true);
          const ch = dv.getUint16(dStart + 18, true);
          cels.set(layerIndex, { layerIndex, x, y, opacity, w: cw, h: ch, pixels: bytes.subarray(dStart + 20, dEnd) });
        } else if (celType === 1 && dStart + 18 <= dEnd) {
          const linkedFrame = dv.getUint16(dStart + 16, true);
          const linked = frameCels[linkedFrame]?.get(layerIndex);
          if (linked) cels.set(layerIndex, linked);
        } else if (celType === 2 && dStart + 20 <= dEnd) {
          const cw = dv.getUint16(dStart + 16, true);
          const ch = dv.getUint16(dStart + 18, true);
          const pixels = await inflateZlib(bytes.subarray(dStart + 20, dEnd));
          cels.set(layerIndex, { layerIndex, x, y, opacity, w: cw, h: ch, pixels });
        }
      }
      cOff = dEnd;
    }
    frameCels.push(cels);
    off = frameEnd;
  }
  return { width, height, colorDepth, transparentIndex, layers, palette, frameCels, durations, tags, frameCount };
}

function frameVolume(file: AseFile, frame: number, keptLayerIndices: number[], name: string, normals: boolean): Volume {
  const { width, height, colorDepth, transparentIndex, palette } = file;
  const h = keptLayerIndices.length;
  const sw = width * h;
  const stripData = new Uint8ClampedArray(sw * height * 4);
  const cels = file.frameCels[frame];
  const bpp = colorDepth >> 3;

  for (let z = 0; z < h; z++) {
    const li = keptLayerIndices[z];
    const cel = cels.get(li);
    if (!cel) continue;
    const xOff = z * width;
    for (let cy = 0; cy < cel.h; cy++) {
      const dy = cel.y + cy;
      if (dy < 0 || dy >= height) continue;
      for (let cx = 0; cx < cel.w; cx++) {
        const dx = cel.x + cx;
        if (dx < 0 || dx >= width) continue;
        const si = (cy * cel.w + cx) * bpp;
        const di = (dy * sw + xOff + dx) * 4;
        if (colorDepth === 32) {
          stripData[di] = cel.pixels[si];
          stripData[di + 1] = cel.pixels[si + 1];
          stripData[di + 2] = cel.pixels[si + 2];
          stripData[di + 3] = Math.round((cel.pixels[si + 3] * cel.opacity) / 255);
        } else if (colorDepth === 16) {
          const g = cel.pixels[si];
          stripData[di] = g; stripData[di + 1] = g; stripData[di + 2] = g;
          stripData[di + 3] = Math.round((cel.pixels[si + 1] * cel.opacity) / 255);
        } else {
          const idx = cel.pixels[si];
          if (idx === transparentIndex) continue;
          const pi = idx * 4;
          stripData[di] = palette[pi];
          stripData[di + 1] = palette[pi + 1];
          stripData[di + 2] = palette[pi + 2];
          stripData[di + 3] = Math.round((palette[pi + 3] * cel.opacity) / 255);
        }
      }
    }
  }

  const strip: RgbaImage = { width: sw, height, data: stripData };
  const vol = decodeStripVolume(strip, { name, w: width, l: height, h });
  if (normals) computeNormals(vol);
  return vol;
}

function keptLayers(file: AseFile, includeHidden: boolean): number[] {
  const kept: number[] = [];
  for (let i = 0; i < file.layers.length; i++) {
    if (file.layers[i].isImage && (includeHidden || file.layers[i].visible)) kept.push(i);
  }
  if (kept.length === 0) throw new Error("No visible image layers found in Aseprite file");
  return kept;
}

/**
 * Parse an Aseprite `.ase` / `.aseprite` file, turning each visible layer (bottom-to-top)
 * into a Z slice of a `Volume`. Supports 32-bit RGBA, 16-bit grayscale, 8-bit indexed,
 * raw & zlib-compressed cels, and linked cels. Imports one frame (`opts.frame`, default 0);
 * use `parseAsepriteFrames` for animations.
 */
export async function parseAseprite(input: Uint8Array | ArrayBuffer, opts: ParseAsepriteOptions = {}): Promise<Volume> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const targetFrame = opts.frame ?? 0;
  const file = await readAseprite(bytes, targetFrame);
  return frameVolume(file, targetFrame, keptLayers(file, !!opts.includeHidden), opts.name ?? "aseprite", opts.normals ?? true);
}

/** Result of `parseAsepriteFrames`: ready to pass to `createFlipbook` from `ply2d/anim`. */
export interface AsepriteFrames {
  frames: Volume[];
  /** Frame durations in milliseconds. */
  durations: number[];
  /** Named clips from Aseprite tags. */
  tags: AsepriteTag[];
}

/** Options for `parseAsepriteFrames`. */
export interface ParseAsepriteFramesOptions extends Omit<ParseAsepriteOptions, "frame"> {
  /** Maximum number of frames; larger files throw a `RangeError` (default 4096). */
  maxFrames?: number;
  /**
   * Maximum total voxel cells (width x height x layers) across the distinct frame volumes; larger
   * files throw a `RangeError` (default 67,108,864, about 400 MB of volume data).
   */
  maxCells?: number;
}

/**
 * Parse every frame of an Aseprite file into volumes, with per-frame durations and tags. Frames with
 * identical cels (empty frames, or frames made only of linked cels) share one `Volume` object.
 */
export async function parseAsepriteFrames(input: Uint8Array | ArrayBuffer, opts: ParseAsepriteFramesOptions = {}): Promise<AsepriteFrames> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isAsepriteBytes(bytes)) throw new Error("Invalid Aseprite header (expected magic 0xA5E0)");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint16(6, true);
  const maxFrames = opts.maxFrames ?? 4096;
  if (count > maxFrames) throw new RangeError(`Aseprite file has ${count} frames, more than maxFrames (${maxFrames})`);
  const file = await readAseprite(bytes, Math.max(0, count - 1));
  const kept = keptLayers(file, !!opts.includeHidden);
  const name = opts.name ?? "aseprite";
  const maxCells = opts.maxCells ?? 67_108_864;
  const cellsPerFrame = file.width * file.height * kept.length;
  const celIds = new Map<RawCel, number>();
  const byKey = new Map<string, Volume>();
  let cells = 0;
  const frames: Volume[] = [];
  for (let f = 0; f < file.frameCount; f++) {
    const cels = file.frameCels[f];
    let key = "";
    for (const li of kept) {
      const cel = cels.get(li);
      let id = 0;
      if (cel) {
        id = celIds.get(cel) ?? 0;
        if (!id) { id = celIds.size + 1; celIds.set(cel, id); }
      }
      key += id + ",";
    }
    let vol = byKey.get(key);
    if (!vol) {
      cells += cellsPerFrame;
      if (cells > maxCells) throw new RangeError(`Aseprite animation exceeds ${maxCells} voxel cells across distinct frames (raise opts.maxCells)`);
      vol = frameVolume(file, f, kept, `${name}#${f}`, opts.normals ?? true);
      byKey.set(key, vol);
    }
    frames.push(vol);
  }
  return { frames, durations: file.durations, tags: file.tags };
}
