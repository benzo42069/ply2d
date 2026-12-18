import { clamp, MAT_MATTE } from "./math.js";
import { computeAO } from "./shading.js";
import { computeNormals, type VoxelRegion } from "./volume.js";
import type { Color3, MaterialId, Volume } from "./types.js";

/** A voxel taken out of a volume, e.g. to throw as debris (`ply2d/fx` `createDebris`). */
export interface RemovedVoxel {
  x: number;
  y: number;
  z: number;
  color: Color3;
  material: MaterialId;
  emissive: boolean;
}

/** Live editor for a `Volume`. Edits apply immediately; call `commit()` before the next draw. */
export interface VolumeEditor {
  readonly volume: Volume;
  /** True while there are edits that `commit()` hasn't applied yet. */
  readonly dirty: boolean;
  get(x: number, y: number, z: number): { color: Color3; material: MaterialId; emissive: boolean } | null;
  set(x: number, y: number, z: number, color: Color3, material?: MaterialId, emissive?: boolean): VolumeEditor;
  remove(x: number, y: number, z: number): RemovedVoxel | null;
  /** Remove every voxel within `r` of the centre; returns what was removed. */
  carveSphere(cx: number, cy: number, cz: number, r: number): RemovedVoxel[];
  /** Fill a sphere with solid voxels. */
  fillSphere(cx: number, cy: number, cz: number, r: number, color: Color3, material?: MaterialId, emissive?: boolean): VolumeEditor;
  /** Recolour existing voxels within `r` (keeps material unless given). */
  paintSphere(cx: number, cy: number, cz: number, r: number, color: Color3, material?: MaterialId): VolumeEditor;
  /**
   * Bring derived data up to date for the edited region only: slice/row/column bounds, normals and
   * baked AO (if the volume has them), lazy views and the colour LUT. Bumps `volume.version`.
   * Turntable caches built from this volume are not refreshed automatically: call `cache.clear()`.
   */
  commit(): Volume;
}

const growTyped = <T extends Uint8Array | Uint16Array | Uint32Array | Int8Array | Int32Array>(a: T, n: number): T => {
  if (a.length >= n) return a;
  const g = new (a.constructor as new (n: number) => T)(Math.max(n, a.length * 2));
  g.set(a);
  return g;
};

/**
 * Edit a volume in place (destruction, building, painting). The renderer keeps drawing the same
 * `Volume` object, so scenes, controllers and flipbooks pick up the changes after `commit()`.
 *
 * @example
 * const ed = editVolume(wall);
 * const chunks = ed.carveSphere(8, 2, 6, 3.5);
 * ed.commit();
 * debris.spawnVoxels(chunks, entityPose, { origin: [8, 2, 6], impulse: 60 });
 */
export function editVolume(vol: Volume): VolumeEditor {
  const { w, l, h, strideZ } = vol;
  // Free voxel ids (from removals) are reused before new ids are allocated; kept on the volume so a
  // later editor for the same volume reuses them too.
  const free: number[] = (vol._freeIds ??= []);
  let metaRemoved = false;
  let palIndex: Map<number, number> | null = null;
  let paletteGrew = false;
  let dx0 = w, dy0 = l, dz0 = h, dx1 = -1, dy1 = -1, dz1 = -1;

  const inside = (x: number, y: number, z: number) => x >= 0 && y >= 0 && z >= 0 && x < w && y < l && z < h;
  const touch = (x: number, y: number, z: number) => {
    if (x < dx0) dx0 = x; if (x > dx1) dx1 = x;
    if (y < dy0) dy0 = y; if (y > dy1) dy1 = y;
    if (z < dz0) dz0 = z; if (z > dz1) dz1 = z;
  };
  const colorOf = (sid: number): Color3 => {
    const p = vol.vPal[sid] * 3;
    return [vol.palRgb[p], vol.palRgb[p + 1], vol.palRgb[p + 2]];
  };
  const palId = (c: Color3): number => {
    const r = clamp(Math.round(c[0]), 0, 255), g = clamp(Math.round(c[1]), 0, 255), b = clamp(Math.round(c[2]), 0, 255);
    if (!palIndex) {
      palIndex = new Map();
      for (let i = vol.palCount - 1; i >= 0; i--) palIndex.set((vol.palRgb[i * 3] << 16) | (vol.palRgb[i * 3 + 1] << 8) | vol.palRgb[i * 3 + 2], i);
    }
    const key = (r << 16) | (g << 8) | b;
    let id = palIndex.get(key);
    if (id === undefined) {
      id = vol.palCount;
      const pal = new Uint8Array((id + 1) * 3);
      pal.set(vol.palRgb);
      pal[id * 3] = r; pal[id * 3 + 1] = g; pal[id * 3 + 2] = b;
      vol.palRgb = pal;
      vol.palCount = id + 1;
      palIndex.set(key, id);
      paletteGrew = true;
      // Widen the per-voxel palette index type when it can no longer hold the new id.
      if (vol.vPal instanceof Uint8Array && id > 255) vol.vPal = Uint16Array.from(vol.vPal);
      else if (vol.vPal instanceof Uint16Array && id > 65535) vol.vPal = Uint32Array.from(vol.vPal);
    }
    return id;
  };
  const allocId = (): number => {
    if (free.length) return free.pop()!;
    const sid = vol.occCount + 1;
    if (vol.voxId instanceof Uint16Array && sid >= 65535) vol.voxId = Int32Array.from(vol.voxId);
    vol.occCount = sid;
    const n = sid + 1;
    vol.vPal = growTyped(vol.vPal, n);
    if (vol.vNorm) vol.vNorm = growTyped(vol.vNorm, n * 3);
    if (vol.vMeta) vol.vMeta = growTyped(vol.vMeta, n);
    if (vol.vAO) vol.vAO = growTyped(vol.vAO, n);
    return sid;
  };
  const writeMeta = (sid: number, material: MaterialId, emissive: boolean) => {
    const md = (material & 3) | (emissive ? 4 : 0);
    if (!vol.vMeta) {
      if (md === 0) return;
      vol.vMeta = new Uint8Array(vol.vPal.length);
    }
    vol.vMeta[sid] = md;
    if (material & 3) vol.hasSpec = true;
    if (emissive) vol.hasEmi = true;
  };

  const ed: VolumeEditor = {
    get volume() { return vol; },
    get dirty() { return dx1 >= dx0; },
    get(x, y, z) {
      const xi = Math.round(x), yi = Math.round(y), zi = Math.round(z);
      if (!inside(xi, yi, zi)) return null;
      const sid = vol.voxId[zi * strideZ + yi * w + xi];
      if (!sid) return null;
      const md = vol.vMeta ? vol.vMeta[sid] : 0;
      return { color: colorOf(sid), material: (md & 3) as MaterialId, emissive: (md & 4) !== 0 };
    },
    set(x, y, z, color, material = MAT_MATTE, emissive = false) {
      const xi = Math.round(x), yi = Math.round(y), zi = Math.round(z);
      if (!inside(xi, yi, zi)) return ed;
      const i = zi * strideZ + yi * w + xi;
      let sid = vol.voxId[i];
      if (!sid) { sid = allocId(); vol.voxId[i] = sid; }
      vol.vPal[sid] = palId(color);
      writeMeta(sid, material, emissive);
      touch(xi, yi, zi);
      return ed;
    },
    remove(x, y, z) {
      const xi = Math.round(x), yi = Math.round(y), zi = Math.round(z);
      if (!inside(xi, yi, zi)) return null;
      const i = zi * strideZ + yi * w + xi;
      const sid = vol.voxId[i];
      if (!sid) return null;
      const md = vol.vMeta ? vol.vMeta[sid] : 0;
      const out: RemovedVoxel = { x: xi, y: yi, z: zi, color: colorOf(sid), material: (md & 3) as MaterialId, emissive: (md & 4) !== 0 };
      vol.voxId[i] = 0;
      if (vol.vMeta) { if (vol.vMeta[sid]) metaRemoved = true; vol.vMeta[sid] = 0; }
      if (vol.vAO) vol.vAO[sid] = 0;
      free.push(sid);
      touch(xi, yi, zi);
      return out;
    },
    carveSphere(cx, cy, cz, r) {
      const out: RemovedVoxel[] = [];
      const r2 = r * r;
      for (let z = Math.max(0, Math.floor(cz - r)); z <= Math.min(h - 1, Math.ceil(cz + r)); z++) {
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(l - 1, Math.ceil(cy + r)); y++) {
          for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
            if ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 > r2) continue;
            const v = ed.remove(x, y, z);
            if (v) out.push(v);
          }
        }
      }
      return out;
    },
    fillSphere(cx, cy, cz, r, color, material = MAT_MATTE, emissive = false) {
      const r2 = r * r;
      for (let z = Math.max(0, Math.floor(cz - r)); z <= Math.min(h - 1, Math.ceil(cz + r)); z++) {
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(l - 1, Math.ceil(cy + r)); y++) {
          for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
            if ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 <= r2) ed.set(x, y, z, color, material, emissive);
          }
        }
      }
      return ed;
    },
    paintSphere(cx, cy, cz, r, color, material) {
      const r2 = r * r;
      for (let z = Math.max(0, Math.floor(cz - r)); z <= Math.min(h - 1, Math.ceil(cz + r)); z++) {
        for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(l - 1, Math.ceil(cy + r)); y++) {
          for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x++) {
            if ((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2 > r2) continue;
            const cur = ed.get(x, y, z);
            if (cur) ed.set(x, y, z, color, material ?? cur.material, cur.emissive);
          }
        }
      }
      return ed;
    },
    commit() {
      if (dx1 < dx0) return vol;
      const { voxId, sliceBounds, sliceNonEmpty, boundsXZ, nonEmptyXZ, boundsYZ, nonEmptyYZ } = vol;
      // Slice (z) bounds over x/y.
      for (let z = dz0; z <= dz1; z++) {
        let x0 = w, x1 = -1, y0 = l, y1 = -1;
        for (let y = 0; y < l; y++) {
          const row = z * strideZ + y * w;
          for (let x = 0; x < w; x++) if (voxId[row + x]) {
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          }
        }
        const o = z * 4;
        sliceBounds[o] = x0; sliceBounds[o + 1] = x1; sliceBounds[o + 2] = y0; sliceBounds[o + 3] = y1;
        sliceNonEmpty[z] = x1 >= x0 ? 1 : 0;
      }
      // Row (y) bounds over x/z.
      for (let y = dy0; y <= dy1; y++) {
        let x0 = w, x1 = -1, z0 = h, z1 = -1;
        for (let z = 0; z < h; z++) {
          const row = z * strideZ + y * w;
          for (let x = 0; x < w; x++) if (voxId[row + x]) {
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
          }
        }
        const o = y * 4;
        boundsXZ[o] = x0; boundsXZ[o + 1] = x1; boundsXZ[o + 2] = z0; boundsXZ[o + 3] = z1;
        nonEmptyXZ[y] = x1 >= x0 ? 1 : 0;
      }
      // Column (x) bounds over y/z.
      for (let x = dx0; x <= dx1; x++) {
        let y0 = l, y1 = -1, z0 = h, z1 = -1;
        for (let z = 0; z < h; z++) {
          for (let y = 0; y < l; y++) if (voxId[z * strideZ + y * w + x]) {
            if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
          }
        }
        const o = x * 4;
        boundsYZ[o] = y0; boundsYZ[o + 1] = y1; boundsYZ[o + 2] = z0; boundsYZ[o + 3] = z1;
        nonEmptyYZ[x] = y1 >= y0 ? 1 : 0;
      }
      // Normals depend on the 3x3x3 neighbourhood, AO on its own radius.
      const grow = (m: number): VoxelRegion => ({ x0: dx0 - m, y0: dy0 - m, z0: dz0 - m, x1: dx1 + m, y1: dy1 + m, z1: dz1 + m });
      if (vol.vNorm) computeNormals(vol, grow(1));
      if (vol.vAO) {
        const o = vol._aoOpts ?? { radius: 1 as const, maxLevel: 2 as const, strength: 1, ground: true };
        computeAO(vol, o, grow(o.radius));
      }
      // Removing the last specular/emissive voxel re-enables the matte fast paths.
      if (metaRemoved && vol.vMeta) {
        let spec = false, emi = false;
        for (let i = 1; i <= vol.occCount && !(spec && emi); i++) { const m = vol.vMeta[i]; if (m & 3) spec = true; if (m & 4) emi = true; }
        vol.hasSpec = spec; vol.hasEmi = emi;
        metaRemoved = false;
      }
      vol._lazyOcc = null; vol._lazyRgb = null; vol._lazyNorm = null; vol._lazyMat = null; vol._lazyEmi = null; vol._lazySurf = null;
      if (paletteGrew) { vol._celLut = null; vol._celAmb = Number.NaN; paletteGrew = false; }
      vol.version = (vol.version ?? 0) + 1;
      dx0 = w; dy0 = l; dz0 = h; dx1 = -1; dy1 = -1; dz1 = -1;
      return vol;
    },
  };
  return ed;
}
