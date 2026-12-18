import type { RgbaImage, SpriteStackManifest, Volume } from "../types.js";
import { computeNormals, decodeStripVolume } from "../volume.js";
import type { ParseGlbOptions } from "./glb.js";
import type { ParseObjOptions } from "./obj.js";
import { decodePng, isPngBytes } from "./png.js";
import type { ParseVoxOptions } from "./vox.js";
import type { VoxelizeOptions } from "./voxelize.js";

function isVoxMagic(b: Uint8Array): boolean {
  return b.length >= 8 && b[0] === 0x56 && b[1] === 0x4f && b[2] === 0x58 && b[3] === 0x20;
}
function isGlbMagic(b: Uint8Array): boolean {
  if (b.length < 12) return false;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return dv.getUint32(0, true) === 0x46546c67 && dv.getUint32(4, true) === 2;
}
function isAseMagic(b: Uint8Array): boolean {
  return b.length >= 128 && b[4] === 0xe0 && b[5] === 0xa5;
}

export type VolumeSource = string | URL | Uint8Array | ArrayBuffer | Blob | RgbaImage | Volume;
export type VolumeFormat = "auto" | "strip" | "vox" | "aseprite" | "obj" | "glb" | "manifest";

export interface LoadVolumeOptions extends ParseVoxOptions, ParseObjOptions, ParseGlbOptions, VoxelizeOptions {
  format?: VolumeFormat;
  /** Required when loading a raw horizontal PNG slice strip without a `.stack.json` manifest. */
  slices?: number;
  normalsMap?: string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
  materialsMap?: string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
  emissiveMap?: string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
  frame?: number;
  signal?: AbortSignal;
}

function isVolume(x: unknown): x is Volume {
  return !!x && typeof x === "object" && "voxId" in x && "sliceBounds" in x && "w" in x && "h" in x;
}

function isRgbaImage(x: unknown): x is RgbaImage {
  return !!x && typeof x === "object" && "width" in x && "height" in x && "data" in x;
}

async function fetchBytes(url: string | URL, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Failed to fetch ${String(url)}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function resolveImage(src: string | URL | Uint8Array | ArrayBuffer | RgbaImage, signal?: AbortSignal): Promise<RgbaImage> {
  if (isRgbaImage(src)) return src;
  const bytes = src instanceof Uint8Array
    ? src
    : src instanceof ArrayBuffer
      ? new Uint8Array(src)
      : await fetchBytes(src, signal);
  return decodePng(bytes);
}

function detectFormat(bytes: Uint8Array, hintUrl?: string, explicit?: VolumeFormat): Exclude<VolumeFormat, "auto"> {
  if (explicit && explicit !== "auto") return explicit;
  if (isVoxMagic(bytes)) return "vox";
  if (isGlbMagic(bytes)) return "glb";
  if (isAseMagic(bytes)) return "aseprite";
  if (isPngBytes(bytes)) return "strip";
  const lower = (hintUrl ?? "").split(/[?#]/)[0].toLowerCase();
  if (lower.endsWith(".vox")) return "vox";
  if (lower.endsWith(".glb")) return "glb";
  if (lower.endsWith(".ase") || lower.endsWith(".aseprite")) return "aseprite";
  if (lower.endsWith(".obj")) return "obj";
  if (lower.endsWith(".json")) return "manifest";
  if (lower.endsWith(".png")) return "strip";
  throw new Error(`Unable to detect volume format${hintUrl ? ` for ${hintUrl}` : ""}; pass opts.format explicitly`);
}

function manifestResolver(hintUrl: string | undefined): (p: string) => string {
  const hasOrigin = !!hintUrl && /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(hintUrl);
  const base = hintUrl ? new URL(hintUrl, "http://ply2d.invalid/") : null;
  return (p: string) => {
    if (!base) return p;
    const resolved = new URL(p, base).toString();
    return hasOrigin ? resolved : resolved.replace(/^http:\/\/ply2d\.invalid/, "");
  };
}

async function decodeManifestFrame(
  manifest: SpriteStackManifest,
  files: { slices: string; normals?: string; materials?: string; emissive?: string },
  name: string,
  rel: (p: string) => string,
  signal?: AbortSignal,
): Promise<Volume> {
  const sImg = await resolveImage(rel(files.slices), signal);
  const [nImg, mImg, eImg] = await Promise.all([
    files.normals ? resolveImage(rel(files.normals), signal) : Promise.resolve(null),
    files.materials ? resolveImage(rel(files.materials), signal) : Promise.resolve(null),
    files.emissive ? resolveImage(rel(files.emissive), signal) : Promise.resolve(null),
  ]);
  const [w, l, h] = manifest.size;
  return decodeStripVolume(sImg, { name, w, l, h, pivot: manifest.pivot, offset: manifest.offset }, {
    normals: nImg, materials: mImg, emissive: eImg,
  });
}

/** Frames, durations and clips loaded by `loadFrames`, ready for `createFlipbook` from `ply2d/anim`. */
export interface LoadedFrames {
  frames: Volume[];
  /** Per-frame durations in ms (100 each when the source has none). */
  durations: number[];
  clips: Array<{ name: string; from: number; to: number; direction?: "forward" | "reverse" | "pingpong" | "pingpong_reverse"; repeat?: number }>;
}

/**
 * Load every animation frame from an Aseprite file (frames, durations, tags as clips), an animated
 * MagicaVoxel `.vox`, or a `ply2d-stack/1` manifest with `frames`. Any other source loads as a single
 * frame via `loadVolume`.
 *
 * @example
 * const { frames, durations, clips } = await loadFrames("/sprites/hero.aseprite");
 * const hero = createFlipbook({ frames, durations, clips, clip: "idle" });
 */
export async function loadFrames(source: VolumeSource, opts: LoadVolumeOptions = {}): Promise<LoadedFrames> {
  const single = async (): Promise<LoadedFrames> => ({ frames: [await loadVolume(source, opts)], durations: [100], clips: [] });
  if (isVolume(source) || isRgbaImage(source)) return single();
  const hintUrl = typeof source === "string" || source instanceof URL ? String(source) : undefined;
  let bytes: Uint8Array;
  if (source instanceof Uint8Array) bytes = source;
  else if (source instanceof ArrayBuffer) bytes = new Uint8Array(source);
  else if (typeof Blob !== "undefined" && source instanceof Blob) bytes = new Uint8Array(await source.arrayBuffer());
  else bytes = await fetchBytes(source as string | URL, opts.signal);
  const fmt = detectFormat(bytes, hintUrl, opts.format);
  if (fmt === "aseprite") {
    const { parseAsepriteFrames } = await import("./aseprite.js");
    const a = await parseAsepriteFrames(bytes, opts);
    return { frames: a.frames, durations: a.durations, clips: a.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction, repeat: t.repeat })) };
  }
  if (fmt === "vox") {
    const { parseVoxFrames } = await import("./vox.js");
    const { frames } = parseVoxFrames(bytes, opts);
    return { frames, durations: frames.map(() => 100), clips: [] };
  }
  if (fmt === "manifest") {
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as SpriteStackManifest;
    if (manifest.frames?.files?.length) {
      const rel = manifestResolver(hintUrl);
      // Entries naming the same files (held or repeated frames) decode once and share a Volume.
      const seen = new Map<string, Promise<Volume>>();
      const frames = await Promise.all(manifest.frames.files.map((f, i) => {
        const key = JSON.stringify(f);
        let p = seen.get(key);
        if (!p) { p = decodeManifestFrame(manifest, f, `${manifest.name}#${i}`, rel, opts.signal); seen.set(key, p); }
        return p;
      }));
      const durations = frames.map((_, i) => manifest.frames!.durations?.[i] ?? 100);
      return { frames, durations, clips: manifest.frames.clips ?? [] };
    }
    if (!manifest.files?.slices) throw new Error("Manifest is missing `files.slices`");
    return { frames: [await decodeManifestFrame(manifest, manifest.files, manifest.name, manifestResolver(hintUrl), opts.signal)], durations: [100], clips: [] };
  }
  return { frames: [await loadVolume(bytes, { ...opts, format: fmt })], durations: [100], clips: [] };
}

/**
 * Load a `Volume` from a URL, binary buffer, `Blob`, `RgbaImage`, or existing `Volume`.
 * Auto-detects MagicaVoxel `.vox`, glTF `.glb`, Wavefront `.obj`, Aseprite `.ase`/`.aseprite`,
 * `ply2d-stack/1` JSON manifests, and horizontal PNG slice strips.
 */
export async function loadVolume(source: VolumeSource, opts: LoadVolumeOptions = {}): Promise<Volume> {
  if (isVolume(source)) return source;
  if (isRgbaImage(source)) {
    const slices = opts.slices;
    if (!slices || !Number.isInteger(slices) || slices < 1) {
      throw new RangeError("loadVolume requires a positive integer `slices` count for raw strip images");
    }
    if (source.width % slices !== 0) {
      throw new Error(`Strip width ${source.width} is not divisible by slices=${slices}`);
    }
    const [nImg, mImg, eImg] = await Promise.all([
      opts.normalsMap ? resolveImage(opts.normalsMap, opts.signal) : Promise.resolve(null),
      opts.materialsMap ? resolveImage(opts.materialsMap, opts.signal) : Promise.resolve(null),
      opts.emissiveMap ? resolveImage(opts.emissiveMap, opts.signal) : Promise.resolve(null),
    ]);
    const vol = decodeStripVolume(source, { name: opts.name ?? "strip", w: source.width / slices, l: source.height, h: slices }, {
      normals: nImg, materials: mImg, emissive: eImg,
    });
    if (!nImg && opts.normals) computeNormals(vol);
    return vol;
  }

  const hintUrl = typeof source === "string" || source instanceof URL ? String(source) : undefined;
  let bytes: Uint8Array;
  if (source instanceof Uint8Array) bytes = source;
  else if (source instanceof ArrayBuffer) bytes = new Uint8Array(source);
  else if (typeof Blob !== "undefined" && source instanceof Blob) bytes = new Uint8Array(await source.arrayBuffer());
  else bytes = await fetchBytes(source as string | URL, opts.signal);

  const fmt = detectFormat(bytes, hintUrl, opts.format);
  switch (fmt) {
    case "vox": {
      const { parseVox } = await import("./vox.js");
      return parseVox(bytes, opts);
    }
    case "aseprite": {
      const { parseAseprite } = await import("./aseprite.js");
      return parseAseprite(bytes, opts);
    }
    case "obj": {
      const { parseObjToVolume } = await import("./obj.js");
      return parseObjToVolume(new TextDecoder().decode(bytes), opts);
    }
    case "glb": {
      const { parseGlbToVolume } = await import("./glb.js");
      return parseGlbToVolume(bytes, opts);
    }
    case "manifest": {
      const manifest = JSON.parse(new TextDecoder().decode(bytes)) as SpriteStackManifest;
      if (!manifest.files?.slices) throw new Error("Manifest is missing `files.slices`");
      return decodeManifestFrame(manifest, manifest.files, manifest.name, manifestResolver(hintUrl), opts.signal);
    }
    case "strip": {
      const img = await decodePng(bytes);
      return loadVolume(img, opts);
    }
  }
}
