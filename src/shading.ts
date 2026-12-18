import { clamp } from "./math.js";
import { DEFAULT_SHADING } from "./raster.js";
import type { Color3, ShadingModel, Volume } from "./types.js";
import type { VoxelRegion } from "./volume.js";

export { DEFAULT_SHADING };

/** Options for `createShading`. Anything omitted keeps the classic value. */
export interface ShadingOptions {
  name?: string;
  /** N·L cut-offs between bands, brightest boundary first. */
  thresholds?: readonly [number, number, number];
  /** Brightness multipliers for bands 0 (darkest) to 3 (brightest). */
  bands?: readonly [number, number, number, number];
  /**
   * Shift shadows toward `shadow` and highlights toward `highlight` while keeping each pixel's
   * luminance approximately (exactly unless a channel would exceed 255). The classic pixel-art hue
   * shift. `strength` 0..1.
   */
  hueShift?: { shadow: Color3; highlight: Color3; strength: number };
  /** 0 = greyscale, 1 = unchanged, above 1 = more saturated. */
  saturation?: number;
  /** Snap final luminance onto a fixed colour ramp (darkest first), e.g. a 4-shade handheld palette. */
  ramp?: readonly Color3[];
}

// How strongly each band takes the tint: deep shadow most, mid-light none, highlight warm.
const SHADOW_W = [1.0, 0.45, 0, 0];
const HIGHLIGHT_W = [0, 0, 0, 0.6];
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * Build a `ShadingModel` for `makeLight(dir, squash, { shading })` or the `shading` option of
 * `createSpriteStack` / `createScene`. Grading runs once per palette entry and band (cached in the
 * volume's colour LUT), so custom looks cost nothing extra per pixel.
 */
export function createShading(opts: ShadingOptions = {}): ShadingModel {
  const thresholds = opts.thresholds ?? DEFAULT_SHADING.thresholds;
  const bands = opts.bands ?? DEFAULT_SHADING.bands;
  if (!(thresholds[0] >= thresholds[1] && thresholds[1] >= thresholds[2])) {
    throw new RangeError(`shading thresholds must be descending, got [${thresholds.join(", ")}]`);
  }
  if (bands.length !== 4 || thresholds.length !== 3 || [...bands, ...thresholds].some((v) => !Number.isFinite(v))) {
    throw new RangeError("shading needs 3 finite thresholds and 4 finite bands");
  }
  // Copy colours so later mutation of the caller's options can't desync cached colour LUTs.
  const hueShift = opts.hueShift && {
    shadow: [...opts.hueShift.shadow] as Color3, highlight: [...opts.hueShift.highlight] as Color3, strength: opts.hueShift.strength,
  };
  const ramp = opts.ramp?.map((c) => [c[0], c[1], c[2]] as Color3);
  const sat = opts.saturation ?? 1;
  const needsGrade = !!hueShift || (ramp !== undefined && ramp.length > 0) || sat !== 1;
  const model: { -readonly [K in keyof ShadingModel]: ShadingModel[K] } = {
    thresholds: Object.freeze([...thresholds]) as unknown as readonly [number, number, number],
    bands: Object.freeze([...bands]) as unknown as readonly [number, number, number, number],
  };
  if (opts.name) model.name = opts.name;
  if (needsGrade) {
    const hsStrength = hueShift ? clamp(hueShift.strength, 0, 1) : 0;
    model.grade = (r, g, b, band) => {
      if (sat !== 1) {
        const y = luma(r, g, b);
        r = y + (r - y) * sat; g = y + (g - y) * sat; b = y + (b - y) * sat;
      }
      if (hueShift && band < 4) {
        const ws = SHADOW_W[band], wh = HIGHLIGHT_W[band];
        const k = (ws > 0 ? ws : wh) * hsStrength;
        if (k > 0) {
          const tint = ws > 0 ? hueShift.shadow : hueShift.highlight;
          const tmax = Math.max(tint[0], tint[1], tint[2], 1);
          // Scale the tint to the pixel's luminance, capped so no channel exceeds 255.
          const s = Math.min(luma(r, g, b) / (luma(tint[0], tint[1], tint[2]) || 1), 255 / tmax);
          r += (tint[0] * s - r) * k;
          g += (tint[1] * s - g) * k;
          b += (tint[2] * s - b) * k;
        }
      }
      if (ramp && ramp.length > 0) {
        const y = clamp(luma(r, g, b), 0, 255);
        const c = ramp[Math.min(ramp.length - 1, Math.floor((y / 256) * ramp.length))];
        r = c[0]; g = c[1]; b = c[2];
      }
      return ((255 << 24) | (clamp(Math.round(b), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(r), 0, 255)) >>> 0;
    };
  }
  return Object.freeze(model);
}

/** Built-in looks. `classic` is the default and matches ply2d 0.1.x exactly. */
export const SHADING_PRESETS = Object.freeze({
  classic: DEFAULT_SHADING,
  /** Cool violet shadows, warm sunlit highlights. */
  warm: createShading({ name: "warm", hueShift: { shadow: [72, 58, 160], highlight: [255, 214, 140], strength: 0.42 } }),
  /** Deep purple shadows and coral highlights with punchier contrast. */
  dusk: createShading({
    name: "dusk", bands: [0.62, 0.8, 0.98, 1.12], saturation: 1.1,
    hueShift: { shadow: [96, 48, 150], highlight: [255, 140, 96], strength: 0.55 },
  }),
  /** Soft, low-contrast and desaturated, with blue-grey shadows. */
  pastel: createShading({
    name: "pastel", thresholds: [0.45, 0.05, -0.45], bands: [0.86, 0.94, 1.02, 1.1], saturation: 0.75,
    hueShift: { shadow: [120, 140, 190], highlight: [255, 240, 220], strength: 0.35 },
  }),
  /** High-contrast greyscale. */
  noir: createShading({ name: "noir", bands: [0.5, 0.78, 1.04, 1.3], saturation: 0 }),
  /** Four-shade green handheld palette. */
  gameboy: createShading({
    name: "gameboy", bands: [0.6, 0.85, 1.05, 1.25],
    ramp: [[15, 56, 15], [48, 98, 48], [139, 172, 15], [155, 188, 15]],
  }),
});

export type ShadingPresetName = keyof typeof SHADING_PRESETS;

/** Resolve a preset name or pass a custom model through. `undefined`/`null` gives the classic model. */
export function resolveShading(s: ShadingModel | ShadingPresetName | null | undefined): ShadingModel {
  if (!s) return DEFAULT_SHADING;
  if (typeof s === "string") {
    const p = (SHADING_PRESETS as Record<string, ShadingModel>)[s];
    if (!p) throw new RangeError(`Unknown shading preset "${s}" (expected one of ${Object.keys(SHADING_PRESETS).join(", ")})`);
    return p;
  }
  return s;
}

/** Options for `computeAO`. */
export interface AOOptions {
  /** Neighbourhood radius in voxels: 1 (3×3×3, crisp) or 2 (5×5×5, softer). Default 1. */
  radius?: 1 | 2;
  /** Maximum number of bands a voxel can be darkened, 1..3. Default 2. */
  maxLevel?: 1 | 2 | 3;
  /** Scales how quickly occlusion builds up (default 1; higher = darker crevices). */
  strength?: number;
  /**
   * Treat the space below z = 0 as solid, so voxels touching the ground darken (default true). The bottom
   * row of every wall then gets contact shading; turn this off for volumes that are drawn airborne.
   */
  ground?: boolean;
}

/**
 * Bake ambient occlusion into `vol.vAO`: each occupied voxel counts its solid neighbours, and
 * crevices and contact points get darkened by up to `maxLevel` shading bands at render time.
 * A voxel on a flat open face has about 17 of 26 neighbours filled at radius 1 and stays unshaded.
 * Mutates and returns `vol` (like `computeNormals`); call again after editing voxels.
 */
export function computeAO(vol: Volume, opts: AOOptions = {}, region?: VoxelRegion): Volume {
  const { radius = 1, maxLevel = 2, strength = 1, ground = true } = opts;
  const { w, l, h, strideZ, voxId, occCount } = vol;
  const r = radius === 2 ? 2 : 1;
  const total = (2 * r + 1) ** 3 - 1;
  // With a region, only voxels inside it are recomputed, keeping the rest of the existing levels.
  let vAO: Uint8Array;
  if (region && vol.vAO) {
    vAO = vol.vAO.length >= occCount + 1 ? vol.vAO : (() => { const g = new Uint8Array(occCount + 1); g.set(vol.vAO!); return g; })();
  } else {
    vAO = new Uint8Array(occCount + 1);
  }
  const rx0 = region ? Math.max(0, region.x0) : 0, rx1 = region ? Math.min(w - 1, region.x1) : w - 1;
  const ry0 = region ? Math.max(0, region.y0) : 0, ry1 = region ? Math.min(l - 1, region.y1) : l - 1;
  const rz0 = region ? Math.max(0, region.z0) : 0, rz1 = region ? Math.min(h - 1, region.z1) : h - 1;
  // Fraction of neighbours filled for a voxel on a flat open face (the half-space below plus its
  // own layer). Each further 1/26 of the neighbourhood (one more blocked neighbour at radius 1)
  // adds a level at strength 1.
  const flat = r === 1 ? 17 / 26 : 74 / 124;
  const step = (1 / 26) / Math.max(0.05, strength);
  const solid = (x: number, y: number, z: number): number => {
    if (z < 0) return ground ? 1 : 0;
    if (x < 0 || y < 0 || x >= w || y >= l || z >= h) return 0;
    return voxId[z * strideZ + y * w + x] !== 0 ? 1 : 0;
  };
  for (let z = rz0; z <= rz1; z++) {
    for (let y = ry0; y <= ry1; y++) {
      const row = z * strideZ + y * w;
      for (let x = rx0; x <= rx1; x++) {
        const sid = voxId[row + x];
        if (!sid) continue;
        vAO[sid] = 0;
        // Fully enclosed voxels are never visible; skip the neighbourhood scan.
        if (x > 0 && y > 0 && z > 0 && x < w - 1 && y < l - 1 && z < h - 1 &&
            voxId[row + x - 1] && voxId[row + x + 1] && voxId[row + x - w] && voxId[row + x + w] &&
            voxId[row + x - strideZ] && voxId[row + x + strideZ]) continue;
        let n = 0;
        for (let dz = -r; dz <= r; dz++) {
          for (let dy = -r; dy <= r; dy++) {
            for (let dx = -r; dx <= r; dx++) {
              if (dx === 0 && dy === 0 && dz === 0) continue;
              n += solid(x + dx, y + dy, z + dz);
            }
          }
        }
        const over = n / total - flat;
        if (over > 0) vAO[sid] = Math.min(maxLevel, Math.floor(over / step + 1e-9));
      }
    }
  }
  vol.vAO = vAO;
  vol._aoOpts = { radius: r as 1 | 2, maxLevel: maxLevel as 1 | 2 | 3, strength, ground };
  return vol;
}
