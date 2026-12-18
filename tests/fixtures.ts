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
import type { DrawContext, Light, Stage, Volume } from "../src/index.js";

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
  yaw?: number;
  pitch?: number;
  roll?: number;
  size?: number;
  squash?: number;
  shadow?: boolean;
  outline?: boolean;
  spread?: number;
  swayX?: number;
  light?: Light;
  ctx?: Partial<DrawContext>;
  bg?: number;
}

/** Render one volume the same way the controller does, returning the stage. */
export function renderVolume(vol: Volume, o: RenderOpts = {}): Stage {
  const size = o.size ?? 72;
  const squash = o.squash ?? 0.68;
  const stage = createStage(size, size);
  stage.clear(o.bg ?? 0);
  const M = rotZXY(o.yaw ?? 0.55, o.pitch ?? 0, o.roll ?? 0);
  const [px, py, pz] = vol.pivot;
  const inst = {
    vol, M, partId: 1,
    bx: -(M[0] * px + M[1] * py + M[2] * pz),
    by: -(M[3] * px + M[4] * py + M[5] * pz),
    bz: -(M[6] * px + M[7] * py + M[8] * pz),
    sliceSpread: o.spread ?? 1,
    spreadZ0: vol.h * 0.45,
    swayX: o.swayX ?? 0,
  };
  const ox = size * 0.5, oy = size * 0.5 + vol.h * 0.3;
  const light = o.light ?? makeLight(undefined, squash);
  if (o.shadow ?? true) drawProjectedShadow(stage, [inst], { originX: ox, originY: oy, squash });
  drawVolumeInverse(stage, vol, inst, { originX: ox, originY: oy, squash, light, ...o.ctx });
  if (o.outline ?? true) applyOutlines(stage, { isSpread: (o.spread ?? 1) > 1.05 });
  return stage;
}
