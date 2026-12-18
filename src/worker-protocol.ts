import type { BloomOptions } from "./post.js";
import type { ShadingPresetName } from "./shading.js";
import type { StackFrameState } from "./controller.js";
import type { ColorInput, Volume } from "./types.js";
import type { OutlineProp, ShadowProp } from "./controller.js";

/** Volume fields sent to the worker (typed arrays are structured-cloned; lazy views are rebuilt there). */
export type VolumeWire = Pick<Volume,
  "name" | "w" | "l" | "h" | "strideZ" | "occCount" | "palCount" | "palRgb" | "offset" | "pivot" | "voxId" | "vPal" |
  "vNorm" | "vMeta" | "hasSpec" | "hasEmi" | "sliceBounds" | "sliceNonEmpty" | "boundsXZ" | "nonEmptyXZ" | "boundsYZ" | "nonEmptyYZ"
> & { vAO: Uint8Array | null; version: number };

/** Render options that can cross to a worker (no functions). */
export interface WorkerRenderOptions {
  squash?: number;
  spacing?: number;
  background?: ColorInput;
  shadow?: ShadowProp;
  outline?: OutlineProp;
  planeHysteresis?: number;
  ao?: boolean;
  /** Shading preset name (custom models with functions can't cross threads). */
  shading?: ShadingPresetName;
  /** Glow (`applyBloom` options) applied in the worker. */
  glow?: boolean | BloomOptions;
}

export type ToWorker =
  | { type: "init"; canvas: OffscreenCanvas; opts: WorkerRenderOptions }
  | { type: "volume"; id: number; vol: VolumeWire }
  | { type: "drop"; id: number }
  | { type: "opts"; opts: WorkerRenderOptions }
  | { type: "frame"; id: number; size: [number, number]; scale: number; state: StackFrameState; seq: number };

export type FromWorker =
  | { type: "ready" }
  | { type: "rendered"; seq: number; ms: number }
  | { type: "error"; message: string };

export function volumeToWire(v: Volume): VolumeWire {
  return {
    name: v.name, w: v.w, l: v.l, h: v.h, strideZ: v.strideZ, occCount: v.occCount, palCount: v.palCount,
    palRgb: v.palRgb, offset: v.offset, pivot: v.pivot, voxId: v.voxId, vPal: v.vPal, vNorm: v.vNorm, vMeta: v.vMeta,
    vAO: v.vAO ?? null, hasSpec: v.hasSpec, hasEmi: v.hasEmi, sliceBounds: v.sliceBounds, sliceNonEmpty: v.sliceNonEmpty,
    boundsXZ: v.boundsXZ, nonEmptyXZ: v.nonEmptyXZ, boundsYZ: v.boundsYZ, nonEmptyYZ: v.nonEmptyYZ, version: v.version ?? 0,
  };
}
