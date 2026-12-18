import { MAT_CHROME, MAT_GLASS, MAT_MATTE, MAT_SATIN } from "../math.js";
import type { Color3, MaterialId, Vec3, Volume } from "../types.js";
import { createVolume } from "../volume.js";

// Official MagicaVoxel default 256-color palette (index 1..255; 0 is unused). Stored as 0xAABBGGRR.
const DEFAULT_VOX_PALETTE = new Uint32Array([
  0x00000000, 0xffffffff, 0xffccffff, 0xff99ffff, 0xff66ffff, 0xff33ffff, 0xff00ffff, 0xffffccff,
  0xffccccff, 0xff99ccff, 0xff66ccff, 0xff33ccff, 0xff00ccff, 0xffff99ff, 0xffcc99ff, 0xff9999ff,
  0xff6699ff, 0xff3399ff, 0xff0099ff, 0xffff66ff, 0xffcc66ff, 0xff9966ff, 0xff6666ff, 0xff3366ff,
  0xff0066ff, 0xffff33ff, 0xffcc33ff, 0xff9933ff, 0xff6633ff, 0xff3333ff, 0xff0033ff, 0xffff00ff,
  0xffcc00ff, 0xff9900ff, 0xff6600ff, 0xff3300ff, 0xff0000ff, 0xffffffcc, 0xffccffcc, 0xff99ffcc,
  0xff66ffcc, 0xff33ffcc, 0xff00ffcc, 0xffffcccc, 0xffcccccc, 0xff99cccc, 0xff66cccc, 0xff33cccc,
  0xff00cccc, 0xffff99cc, 0xffcc99cc, 0xff9999cc, 0xff6699cc, 0xff3399cc, 0xff0099cc, 0xffff66cc,
  0xffcc66cc, 0xff9966cc, 0xff6666cc, 0xff3366cc, 0xff0066cc, 0xffff33cc, 0xffcc33cc, 0xff9933cc,
  0xff6633cc, 0xff3333cc, 0xff0033cc, 0xffff00cc, 0xffcc00cc, 0xff9900cc, 0xff6600cc, 0xff3300cc,
  0xff0000cc, 0xffffff99, 0xffccff99, 0xff99ff99, 0xff66ff99, 0xff33ff99, 0xff00ff99, 0xffffcc99,
  0xffcccc99, 0xff99cc99, 0xff66cc99, 0xff33cc99, 0xff00cc99, 0xffff9999, 0xffcc9999, 0xff999999,
  0xff669999, 0xff339999, 0xff009999, 0xffff6699, 0xffcc6699, 0xff996699, 0xff666699, 0xff336699,
  0xff006699, 0xffff3399, 0xffcc3399, 0xff993399, 0xff663399, 0xff333399, 0xff003399, 0xffff0099,
  0xffcc0099, 0xff990099, 0xff660099, 0xff330099, 0xff000099, 0xffffff66, 0xffccff66, 0xff99ff66,
  0xff66ff66, 0xff33ff66, 0xff00ff66, 0xffffcc66, 0xffcccc66, 0xff99cc66, 0xff66cc66, 0xff33cc66,
  0xff00cc66, 0xffff9966, 0xffcc9966, 0xff999966, 0xff669966, 0xff339966, 0xff009966, 0xffff6666,
  0xffcc6666, 0xff996666, 0xff666666, 0xff336666, 0xff006666, 0xffff3366, 0xffcc3366, 0xff993366,
  0xff663366, 0xff333366, 0xff003366, 0xffff0066, 0xffcc0066, 0xff990066, 0xff660066, 0xff330066,
  0xff000066, 0xffffff33, 0xffccff33, 0xff99ff33, 0xff66ff33, 0xff33ff33, 0xff00ff33, 0xffffcc33,
  0xffcccc33, 0xff99cc33, 0xff66cc33, 0xff33cc33, 0xff00cc33, 0xffff9933, 0xffcc9933, 0xff999933,
  0xff669933, 0xff339933, 0xff009933, 0xffff6633, 0xffcc6633, 0xff996633, 0xff666633, 0xff336633,
  0xff006633, 0xffff3333, 0xffcc3333, 0xff993333, 0xff663333, 0xff333333, 0xff003333, 0xffff0033,
  0xffcc0033, 0xff990033, 0xff660033, 0xff330033, 0xff000033, 0xffffff00, 0xffccff00, 0xff99ff00,
  0xff66ff00, 0xff33ff00, 0xff00ff00, 0xffffcc00, 0xffcccc00, 0xff99cc00, 0xff66cc00, 0xff33cc00,
  0xff00cc00, 0xffff9900, 0xffcc9900, 0xff999900, 0xff669900, 0xff339900, 0xff009900, 0xffff6600,
  0xffcc6600, 0xff996600, 0xff666600, 0xff336600, 0xff006600, 0xffff3300, 0xffcc3300, 0xff993300,
  0xff663300, 0xff333300, 0xff003300, 0xffff0000, 0xffcc0000, 0xff990000, 0xff660000, 0xff330000,
  0xff0000ee, 0xff0000dd, 0xff0000bb, 0xff0000aa, 0xff000088, 0xff000077, 0xff000055, 0xff000044,
  0xff000022, 0xff000011, 0xff00ee00, 0xff00dd00, 0xff00bb00, 0xff00aa00, 0xff008800, 0xff007700,
  0xff005500, 0xff004400, 0xff002200, 0xff001100, 0xffee0000, 0xffdd0000, 0xffbb0000, 0xffaa0000,
  0xff880000, 0xff770000, 0xff550000, 0xff440000, 0xff220000, 0xff110000, 0xffeeeeee, 0xffdddddd,
  0xffbbbbbb, 0xffaaaaaa, 0xff888888, 0xff777777, 0xff555555, 0xff444444, 0xff222222, 0xff111111,
]);

export function isVoxBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x56 && bytes[1] === 0x4f && bytes[2] === 0x58 && bytes[3] === 0x20;
}

const decoder = new TextDecoder();

function readDict(bytes: Uint8Array, dv: DataView, start: number): [Record<string, string>, number] {
  const count = dv.getInt32(start, true);
  let off = start + 4;
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const kLen = dv.getInt32(off, true); off += 4;
    const key = decoder.decode(bytes.subarray(off, off + kLen)); off += kLen;
    const vLen = dv.getInt32(off, true); off += 4;
    const val = decoder.decode(bytes.subarray(off, off + vLen)); off += vLen;
    out[key] = val;
  }
  return [out, off];
}

function decodeVoxRotation(byte: number): [Vec3, Vec3, Vec3] {
  const r0 = byte & 3;
  const r1 = (byte >> 2) & 3;
  const r2 = 3 - r0 - r1;
  const s0 = (byte & 16) ? -1 : 1;
  const s1 = (byte & 32) ? -1 : 1;
  const s2 = (byte & 64) ? -1 : 1;
  const rows: [Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  if (r0 < 3) rows[0][r0] = s0;
  if (r1 < 3) rows[1][r1] = s1;
  if (r2 >= 0 && r2 < 3) rows[2][r2] = s2;
  return rows;
}

function mulRot(a: [Vec3, Vec3, Vec3], b: [Vec3, Vec3, Vec3]): [Vec3, Vec3, Vec3] {
  const out: [Vec3, Vec3, Vec3] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i][j] = a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j];
    }
  }
  return out;
}

function applyRot(r: [Vec3, Vec3, Vec3], v: Vec3): Vec3 {
  return [
    r[0][0] * v[0] + r[0][1] * v[1] + r[0][2] * v[2],
    r[1][0] * v[0] + r[1][1] * v[1] + r[1][2] * v[2],
    r[2][0] * v[0] + r[2][1] * v[1] + r[2][2] * v[2],
  ];
}

export interface ParseVoxOptions {
  name?: string;
  /** Compute smooth 3D normals automatically (default true). */
  normals?: boolean;
  /** Extract a single sub-model by index instead of flattening the scene graph. */
  modelIndex?: number;
}

interface VoxModel {
  size: Vec3;
  voxels: Uint8Array;
}

type Rot = [Vec3, Vec3, Vec3];
interface TrnFrame { f: number; t: Vec3; r: Rot }
type VoxNode =
  | { kind: "trn"; child: number; frames: TrnFrame[]; hidden: boolean }
  | { kind: "grp"; children: number[] }
  | { kind: "shp"; models: Array<{ id: number; f: number }> };

interface VoxFile {
  models: VoxModel[];
  nodes: Map<number, VoxNode>;
  palette: Uint32Array;
  matMap: Map<number, { material: MaterialId; emissive: boolean }>;
}

const ID_ROT: Rot = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

function readVox(bytes: Uint8Array): VoxFile {
  if (!isVoxBytes(bytes) || bytes.length < 20) {
    throw new Error("Invalid MagicaVoxel .vox header (expected 'VOX ')");
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const models: VoxModel[] = [];
  let pendingSize: Vec3 | null = null;
  let palette = DEFAULT_VOX_PALETTE;
  const matMap = new Map<number, { material: MaterialId; emissive: boolean }>();
  const nodes = new Map<number, VoxNode>();

  const walk = (start: number, end: number) => {
    let off = start;
    while (off + 12 <= end) {
      const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
      const contentLen = dv.getInt32(off + 4, true);
      const childLen = dv.getInt32(off + 8, true);
      const cStart = off + 12;
      const cEnd = cStart + contentLen;
      if (cEnd + childLen > end) throw new Error(`Truncated .vox chunk '${id}'`);

      if (id === "SIZE" && contentLen >= 12) {
        pendingSize = [dv.getInt32(cStart, true), dv.getInt32(cStart + 4, true), dv.getInt32(cStart + 8, true)];
      } else if (id === "XYZI" && contentLen >= 4) {
        const count = dv.getInt32(cStart, true);
        models.push({
          size: pendingSize ?? [0, 0, 0],
          voxels: bytes.subarray(cStart + 4, cStart + 4 + count * 4),
        });
        pendingSize = null;
      } else if (id === "RGBA" && contentLen >= 1020) {
        const pal = new Uint32Array(256);
        for (let i = 0; i < 255; i++) pal[i + 1] = dv.getUint32(cStart + i * 4, true);
        palette = pal;
      } else if (id === "MATL" && contentLen >= 8) {
        const matId = dv.getInt32(cStart, true);
        const [props] = readDict(bytes, dv, cStart + 4);
        const kind = props._type || "_diffuse";
        const emit = Number(props._emit || 0);
        const metal = Number(props._metal || 0);
        const rough = props._rough !== undefined ? Number(props._rough) : 0.5;
        let material: MaterialId = MAT_MATTE;
        if (kind === "_glass") material = MAT_GLASS;
        else if (kind === "_metal" || metal >= 0.45) material = rough < 0.35 ? MAT_CHROME : MAT_SATIN;
        else if (rough < 0.3) material = MAT_SATIN;
        matMap.set(matId, { material, emissive: kind === "_emit" || emit >= 0.1 });
      } else if (id === "nTRN" && contentLen >= 28) {
        const nodeId = dv.getInt32(cStart, true);
        const [attrs, afterAttrs] = readDict(bytes, dv, cStart + 4);
        const child = dv.getInt32(afterAttrs, true);
        const numFrames = dv.getInt32(afterAttrs + 12, true);
        const frames: TrnFrame[] = [];
        let p = afterAttrs + 16;
        for (let fi = 0; fi < numFrames && p + 4 <= cEnd; fi++) {
          const [fd, nextP] = readDict(bytes, dv, p);
          p = nextP;
          let t: Vec3 = [0, 0, 0];
          let r = ID_ROT;
          if (fd._t) {
            const parts = fd._t.trim().split(/\s+/).map(Number);
            if (parts.length === 3 && parts.every(Number.isFinite)) t = [parts[0], parts[1], parts[2]];
          }
          if (fd._r !== undefined) {
            const rb = Number(fd._r);
            if (Number.isInteger(rb)) r = decodeVoxRotation(rb);
          }
          const f = fd._f !== undefined && Number.isFinite(Number(fd._f)) ? Number(fd._f) : 0;
          frames.push({ f, t, r });
        }
        nodes.set(nodeId, { kind: "trn", child, frames, hidden: attrs._hidden === "1" });
      } else if (id === "nGRP" && contentLen >= 12) {
        const nodeId = dv.getInt32(cStart, true);
        const [, afterAttrs] = readDict(bytes, dv, cStart + 4);
        const nKids = dv.getInt32(afterAttrs, true);
        const children: number[] = [];
        for (let i = 0; i < nKids; i++) children.push(dv.getInt32(afterAttrs + 4 + i * 4, true));
        nodes.set(nodeId, { kind: "grp", children });
      } else if (id === "nSHP" && contentLen >= 12) {
        const nodeId = dv.getInt32(cStart, true);
        const [, afterAttrs] = readDict(bytes, dv, cStart + 4);
        const nModels = dv.getInt32(afterAttrs, true);
        let p = afterAttrs + 4;
        const shpModels: Array<{ id: number; f: number }> = [];
        for (let i = 0; i < nModels; i++) {
          const mid = dv.getInt32(p, true);
          const [md, nextP] = readDict(bytes, dv, p + 4);
          p = nextP;
          const f = md._f !== undefined && Number.isFinite(Number(md._f)) ? Number(md._f) : 0;
          shpModels.push({ id: mid, f });
        }
        nodes.set(nodeId, { kind: "shp", models: shpModels });
      }

      if (childLen > 0) walk(cEnd, cEnd + childLen);
      off = cEnd + childLen;
    }
  };

  walk(8, bytes.length);
  if (models.length === 0) throw new Error("No XYZI voxel models found in .vox file");
  return { models, nodes, palette, matMap };
}

/** Pick the keyframe active at `frame`: the last entry with `f <= frame`, else the first entry. */
function keyAt<T extends { f: number }>(list: T[], frame: number): T | undefined {
  let pick: T | undefined;
  for (const e of list) if (e.f <= frame) pick = e;
  return pick ?? list[0];
}

interface Placed { pts: Array<{ x: number; y: number; z: number; ci: number }>; count: number; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }

/** Flatten the scene graph at animation `frame` into world-space voxels. */
function placeFrame(file: VoxFile, frame: number, collect = true): Placed {
  const { models, nodes } = file;
  const out: Placed = { pts: [], count: 0, minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  const visit = (nodeId: number, curR: Rot, curT: Vec3, depth: number) => {
    if (depth > 64) return;
    const node = nodes.get(nodeId);
    if (!node) return;
    if (node.kind === "trn") {
      if (node.hidden) return;
      const k = keyAt(node.frames, frame);
      const t = k ? k.t : [0, 0, 0] as Vec3, r = k ? k.r : ID_ROT;
      const rt = applyRot(curR, t);
      visit(node.child, mulRot(curR, r), [curT[0] + rt[0], curT[1] + rt[1], curT[2] + rt[2]], depth + 1);
    } else if (node.kind === "grp") {
      for (const c of node.children) visit(c, curR, curT, depth + 1);
    } else {
      const entry = keyAt(node.models, frame);
      const m = entry ? models[entry.id] : undefined;
      if (!m) return;
      const hx = Math.floor(m.size[0] / 2);
      const hy = Math.floor(m.size[1] / 2);
      const hz = Math.floor(m.size[2] / 2);
      for (let i = 0; i + 3 < m.voxels.length; i += 4) {
        const rv = applyRot(curR, [m.voxels[i] - hx, m.voxels[i + 1] - hy, m.voxels[i + 2] - hz]);
        const wx = Math.round(curT[0] + rv[0]);
        const wy = Math.round(curT[1] + rv[1]);
        const wz = Math.round(curT[2] + rv[2]);
        out.count++;
        if (collect) out.pts.push({ x: wx, y: wy, z: wz, ci: m.voxels[i + 3] });
        if (wx < out.minX) out.minX = wx; if (wx > out.maxX) out.maxX = wx;
        if (wy < out.minY) out.minY = wy; if (wy > out.maxY) out.maxY = wy;
        if (wz < out.minZ) out.minZ = wz; if (wz > out.maxZ) out.maxZ = wz;
      }
    }
  };
  if (nodes.has(0)) visit(0, ID_ROT, [0, 0, 0], 0);
  return out;
}

function colorOfFn(palette: Uint32Array) {
  return (ci: number): Color3 => {
    const p = palette[ci & 255];
    return [p & 255, (p >>> 8) & 255, (p >>> 16) & 255];
  };
}

function modelVolume(file: VoxFile, idx: number, name: string, normals: boolean): Volume {
  const m = file.models[idx];
  if (!m) throw new RangeError(`.vox modelIndex ${idx} out of range (found ${file.models.length})`);
  const colorOf = colorOfFn(file.palette);
  const [sx, sy, sz] = m.size;
  const vb = createVolume(sx, sy, sz, { name });
  for (let i = 0; i + 3 < m.voxels.length; i += 4) {
    const ci = m.voxels[i + 3];
    const info = file.matMap.get(ci);
    vb.set(m.voxels[i], m.voxels[i + 1], m.voxels[i + 2], colorOf(ci), info?.material ?? MAT_MATTE, info?.emissive ?? false);
  }
  return vb.build({ normals });
}

function placedVolume(file: VoxFile, pl: Placed, bounds: { minX: number; minY: number; minZ: number; w: number; l: number; h: number }, name: string, normals: boolean): Volume {
  const colorOf = colorOfFn(file.palette);
  const vb = createVolume(bounds.w, bounds.l, bounds.h, { name });
  for (const p of pl.pts) {
    const info = file.matMap.get(p.ci);
    vb.set(p.x - bounds.minX, p.y - bounds.minY, p.z - bounds.minZ, colorOf(p.ci), info?.material ?? MAT_MATTE, info?.emissive ?? false);
  }
  return vb.build({ normals });
}

/**
 * Parse a MagicaVoxel `.vox` binary buffer into a `Volume` (supports `SIZE`, `XYZI`, `RGBA`,
 * `MATL` metal/glass/emissive, and `nTRN`/`nGRP`/`nSHP` scene graph transforms). Animated files
 * import their first frame; use `parseVoxFrames` for all frames.
 */
export function parseVox(input: Uint8Array | ArrayBuffer, opts: ParseVoxOptions = {}): Volume {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const file = readVox(bytes);
  const name = opts.name ?? "vox";
  const normals = opts.normals ?? true;
  if (opts.modelIndex !== undefined || (file.models.length === 1 && !file.nodes.has(0))) {
    return modelVolume(file, opts.modelIndex ?? 0, name, normals);
  }
  const pl = placeFrame(file, 0);
  if (pl.pts.length === 0) {
    const m = file.models[0];
    return createVolume(m.size[0], m.size[1], m.size[2], { name }).build({ normals });
  }
  return placedVolume(file, pl, { minX: pl.minX, minY: pl.minY, minZ: pl.minZ, w: pl.maxX - pl.minX + 1, l: pl.maxY - pl.minY + 1, h: pl.maxZ - pl.minZ + 1 }, name, normals);
}

function checkCells(cells: number, max = 67_108_864): void {
  if (cells > max) throw new RangeError(`.vox animation exceeds ${max} voxel cells across frames (raise opts.maxCells)`);
}

/** Result of `parseVoxFrames`. */
export interface VoxFrames {
  /**
   * One entry per animation frame, all with the same size and alignment. Frames that hold a key
   * share the same `Volume` object.
   */
  frames: Volume[];
}

export interface ParseVoxFramesOptions extends Omit<ParseVoxOptions, "modelIndex"> {
  /** Maximum number of frames returned (default 4096). */
  maxFrames?: number;
  /** Maximum total voxels across distinct key frames before giving up (default 20,000,000). */
  maxVoxels?: number;
  /**
   * Maximum total grid cells (width x length x height) across the distinct frame volumes before
   * giving up (default 67,108,864, about 400 MB of volume data).
   */
  maxCells?: number;
}

/**
 * Parse every animation frame of a MagicaVoxel `.vox` file. Frames come from the scene graph's
 * keyframes (`nSHP` model keys and `nTRN` transform keys, held until the next key). Files without a
 * scene graph but with several models (older animation exports) give one frame per model. All frames
 * share one bounding box so they line up when played back.
 */
export function parseVoxFrames(input: Uint8Array | ArrayBuffer, opts: ParseVoxFramesOptions = {}): VoxFrames {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const file = readVox(bytes);
  const name = opts.name ?? "vox";
  const normals = opts.normals ?? true;
  if (!file.nodes.has(0)) {
    // No scene graph: each model is a frame, aligned at the origin in a shared bounding box.
    let w = 0, l = 0, h = 0;
    const models = file.models.slice(0, opts.maxFrames ?? 4096);
    for (const m of models) { w = Math.max(w, m.size[0]); l = Math.max(l, m.size[1]); h = Math.max(h, m.size[2]); }
    checkCells(w * l * h * models.length, opts.maxCells);
    const colorOf = colorOfFn(file.palette);
    const frames = models.map((m, i) => {
      const vb = createVolume(w, l, h, { name: `${name}#${i}` });
      for (let k = 0; k + 3 < m.voxels.length; k += 4) {
        const ci = m.voxels[k + 3];
        const info = file.matMap.get(ci);
        vb.set(m.voxels[k], m.voxels[k + 1], m.voxels[k + 2], colorOf(ci), info?.material ?? MAT_MATTE, info?.emissive ?? false);
      }
      return vb.build({ normals });
    });
    return { frames };
  }
  // Distinct key times: frames between keys hold the previous key, so they share one Volume.
  const keySet = new Set<number>([0]);
  for (const n of file.nodes.values()) {
    if (n.kind === "trn") for (const k of n.frames) keySet.add(Math.max(0, Math.floor(k.f)));
    else if (n.kind === "shp") for (const k of n.models) keySet.add(Math.max(0, Math.floor(k.f)));
  }
  const keys = [...keySet].sort((x, y) => x - y);
  const maxFrames = opts.maxFrames ?? 4096;
  const count = Math.min(keys[keys.length - 1] + 1, maxFrames);
  const usedKeys = keys.filter((k) => k < count);
  // Pass 1: shared bounds and total size, without keeping any voxels.
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let total = 0;
  const maxVoxels = opts.maxVoxels ?? 20_000_000;
  for (const k of usedKeys) {
    const pl = placeFrame(file, k, false);
    total += pl.count;
    if (total > maxVoxels) throw new RangeError(`.vox animation exceeds ${maxVoxels} voxels across key frames (raise opts.maxVoxels)`);
    if (pl.count === 0) continue;
    minX = Math.min(minX, pl.minX); minY = Math.min(minY, pl.minY); minZ = Math.min(minZ, pl.minZ);
    maxX = Math.max(maxX, pl.maxX); maxY = Math.max(maxY, pl.maxY); maxZ = Math.max(maxZ, pl.maxZ);
  }
  if (!Number.isFinite(minX)) return { frames: [parseVox(bytes, opts)] };
  const bounds = { minX, minY, minZ, w: maxX - minX + 1, l: maxY - minY + 1, h: maxZ - minZ + 1 };
  checkCells(bounds.w * bounds.l * bounds.h * usedKeys.length, opts.maxCells);
  // Pass 2: one volume per key (built and released one at a time), held across the frames until the next key.
  const byKey = new Map<number, Volume>();
  for (const k of usedKeys) byKey.set(k, placedVolume(file, placeFrame(file, k, true), bounds, `${name}#${k}`, normals));
  const frames: Volume[] = [];
  let cur = byKey.get(0)!;
  for (let f = 0; f < count; f++) {
    const v = byKey.get(f);
    if (v) cur = v;
    frames.push(cur);
  }
  return { frames };
}
