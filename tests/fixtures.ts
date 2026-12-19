// Shared deterministic test volumes and render helpers.
import {
  applyOutlines,
  createStage,
  createVolume,
  drawProjectedShadow,
  drawVolumeInverse,
  makeLight,
  MAT_CHROME,
  MAT_GLASS,
  MAT_SATIN,
  rotZXY,
} from "../src/index.js";
import type { DrawContext, Light, RenderView, Stage, Volume } from "../src/index.js";
import { enableGBuffer } from "../src/lights.js";
import { resolveOutline, resolveShadow } from "../src/controller.js";
import type { OutlineProp, ShadowProp } from "../src/controller.js";

/** README coupe: matte body, glass, chrome emissive headlights. */
export function makeCar(normals = true): Volume {
  return createVolume(16, 26, 12, { name: "coupe" })
    .fillBox(2, 2, 2, 13, 23, 5, [214, 62, 52])
    .fillBox(3, 8, 6, 12, 17, 9, [232, 78, 66])
    .fillBox(4, 7, 6, 11, 8, 8, [118, 178, 214], MAT_GLASS)
    .fillBox(4, 17, 6, 11, 18, 8, [118, 178, 214], MAT_GLASS)
    .fillBox(1, 4, 0, 2, 8, 3, [34, 38, 46])
    .fillBox(1, 17, 0, 2, 21, 3, [34, 38, 46])
    .fillBox(3, 2, 3, 5, 2, 4, [255, 238, 170], MAT_CHROME, true)
    .fillBox(6, 23, 3, 9, 23, 4, [220, 40, 40], MAT_SATIN, true)
    .mirrorX()
    .bevel(1)
    .build({ normals });
}

/** Car body with normals but only matte, non-emissive voxels: exercises the fastMatte path. */
export function makeMatteCar(): Volume {
  return createVolume(16, 26, 12, { name: "matte-coupe" })
    .fillBox(2, 2, 2, 13, 23, 5, [214, 62, 52])
    .fillBox(3, 8, 6, 12, 17, 9, [232, 78, 66])
    .fillBox(4, 7, 6, 11, 8, 8, [118, 178, 214])
    .fillBox(1, 4, 0, 2, 8, 3, [34, 38, 46])
    .fillBox(1, 17, 0, 2, 21, 3, [34, 38, 46])
    .mirrorX()
    .bevel(1)
    .build({ normals: true });
}

/** Big blocky hull (surf.count > 2200) so the projected shadow auto-strides by 2. */
export function makeHull(): Volume {
  return createVolume(30, 40, 10, { name: "hull" })
    .fillBox(0, 0, 0, 29, 39, 6, [90, 110, 140])
    .fillBox(6, 8, 7, 23, 30, 9, [200, 200, 210])
    .build({ normals: true });
}

/** Cottage on a lawn: walls, stepped roof, chimney, door recess, glass windows (AO showcase). */
export function makeHouse(): Volume {
  return createVolume(22, 20, 18, { name: "house" })
    .fillBox(0, 0, 0, 21, 19, 1, [110, 160, 90])
    .fillBox(3, 3, 2, 18, 16, 9, [230, 214, 180])
    .fillBox(8, 16, 2, 12, 16, 6, [120, 80, 50])
    .fillBox(9, 17, 2, 11, 17, 5, [90, 60, 40])
    .fillBox(5, 16, 5, 6, 16, 7, [150, 200, 230], MAT_GLASS)
    .fillBox(14, 16, 5, 15, 16, 7, [150, 200, 230], MAT_GLASS)
    .fillBox(2, 2, 10, 19, 17, 11, [190, 70, 60])
    .fillBox(4, 4, 12, 17, 15, 13, [200, 80, 66])
    .fillBox(6, 6, 14, 15, 13, 15, [210, 90, 72])
    .fillBox(14, 6, 12, 16, 8, 17, [140, 140, 150])
    .build({ normals: true });
}

/** Tall tower with a glowing beacon (emissive) and a satin band. */
export function makeTower(): Volume {
  return createVolume(8, 8, 24, { name: "tower" })
    .fillCylinder(3.5, 3.5, 0, 19, 3.6, [236, 232, 220])
    .fillCylinder(3.5, 3.5, 8, 10, 3.9, [200, 40, 40], MAT_SATIN)
    .fillCylinder(3.5, 3.5, 20, 22, 2.6, [255, 220, 120], MAT_GLASS, true)
    .build({ normals: true });
}

/** Flat-shaded (no normals) crate: exercises the fastFlatMatte path. */
export function makeCrate(): Volume {
  return createVolume(10, 10, 8, { name: "crate" })
    .fillBox(0, 0, 0, 9, 9, 7, [170, 120, 70])
    .fillBox(2, 2, 7, 7, 7, 7, [120, 84, 50])
    .build();
}

export interface RenderOpts {
  /** Enable the ply2d/lights G-buffer before drawing. */
  gbuffer?: boolean;
  yaw?: number;
  pitch?: number;
  roll?: number;
  size?: number;
  squash?: number;
  /** Vertical spacing per slice (controller `spacing`, raster `lift`). */
  lift?: number;
  /** Controller-style shadow prop (default true). */
  shadow?: ShadowProp;
  /** Controller-style outline prop (default true). */
  outline?: OutlineProp;
  spread?: number;
  swayX?: number;
  swayY?: number;
  partId?: number;
  light?: Light;
  ctx?: Partial<DrawContext>;
  /** Packed background (default 0 = transparent, like the controller). */
  bg?: number;
}

/**
 * Render one volume exactly like `createSpriteStack`'s render() does (same origin, light,
 * shadow/outline option resolution), returning the art-pixel stage.
 */
/** The projection `renderVolume` uses, for `applyLighting`. */
export function viewFor(vol: Volume, o: RenderOpts = {}): RenderView {
  const size = o.size ?? 72, squash = o.squash ?? 0.68, lift = o.lift ?? 1;
  const light = o.light ?? makeLight(undefined, squash);
  return { originX: size * 0.5, originY: size * 0.5 + vol.h * lift * 0.3, squash, lift, sinE: light.sinE, cosE: light.cosE };
}

export function renderVolume(vol: Volume, o: RenderOpts = {}): Stage {
  const size = o.size ?? 72;
  const squash = o.squash ?? 0.68;
  const lift = o.lift ?? 1;
  const bg = o.bg ?? 0;
  const spread = o.spread ?? 1;
  const stage = createStage(size, size);
  if (o.gbuffer) enableGBuffer(stage);
  stage.clear(bg);
  const M = rotZXY(o.yaw ?? 0.55, o.pitch ?? 0, o.roll ?? 0);
  const [px, py, pz] = vol.pivot;
  const inst = {
    vol, M, partId: o.partId ?? 1,
    bx: -(M[0] * px + M[1] * py + M[2] * pz),
    by: -(M[3] * px + M[4] * py + M[5] * pz),
    bz: -(M[6] * px + M[7] * py + M[8] * pz),
    sliceSpread: spread,
    spreadZ0: vol.h * 0.45,
    swayX: o.swayX ?? 0,
    swayY: o.swayY ?? 0,
  };
  const ox = size * 0.5, oy = size * 0.5 + vol.h * lift * 0.3;
  const light = o.light ?? makeLight(undefined, squash);
  const shadowOpts = resolveShadow(o.shadow, bg, ox, oy, squash);
  if (shadowOpts) drawProjectedShadow(stage, [inst], shadowOpts);
  drawVolumeInverse(stage, vol, inst, { originX: ox, originY: oy, squash, lift, light, ...o.ctx });
  const outlineOpts = resolveOutline(o.outline, spread > 1.05);
  if (outlineOpts) applyOutlines(stage, outlineOpts);
  return stage;
}
