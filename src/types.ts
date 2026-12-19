export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Color3 = [number, number, number];
export type Color4 = [number, number, number, number];
/** Color accepted by high-level adapters: packed uint32 RGBA, CSS hex (`#rgb`, `#rrggbb`, `#rrggbbaa`, `"transparent"`), or RGB(A) tuple. */
export type ColorInput = number | string | Color3 | Color4;
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Axis = "x" | "y" | "z";
export type MaterialId = 0 | 1 | 2 | 3;

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface VolumeMeta {
  name?: string;
  w: number;
  l: number;
  h: number;
  offset?: Vec3;
  pivot?: Vec3;
}

export interface DecodeStripOptions {
  normals?: RgbaImage | null;
  materials?: RgbaImage | null;
  emissive?: RgbaImage | null;
  yOffset?: number;
  isAtlas?: boolean;
}

export interface SurfaceVoxels {
  count: number;
  x: Float32Array;
  y: Float32Array;
  z: Float32Array;
  vi: Int32Array;
}

/**
 * Cel-shading model. The core renderer uses `thresholds` and `bands`; `grade` (built by
 * `createShading` in `ply2d/shading`) recolours each palette entry per band when present.
 */
export interface ShadingModel {
  /** N·L cut-offs between bands, brightest boundary first (default `[0.52, 0.12, -0.34]`). */
  readonly thresholds: readonly [number, number, number];
  /** Brightness multipliers for bands 0 (darkest) to 3 (brightest) (default `[0.73, 0.87, 1.01, 1.14]`). */
  readonly bands: readonly [number, number, number, number];
  /**
   * Optional colour grading: receives the brightness-scaled colour (floats) and the band
   * (0..3 lit, 4 emissive) and returns a packed opaque RGBA. Results are cached per palette entry.
   */
  readonly grade?: (r: number, g: number, b: number, band: number) => number;
  /** Optional label (presets set it). */
  readonly name?: string;
}

/**
 * Anything that supplies the volume to draw and can advance over time, e.g. a flipbook from
 * `ply2d/anim`. Accepted by `createSpriteStack({ frames })`, React `frames` and scene entities.
 */
export interface FrameSource {
  readonly volume: Volume;
  readonly playing: boolean;
  /** Advance by `dt` seconds; return true when `volume` changed. */
  update(dt: number): boolean;
  /**
   * Optional change notification: call `listener` whenever playback starts/stops or the frame changes
   * outside `update` (play, pause, seek). Lets controllers restart their render loop. Returns unsubscribe.
   */
  subscribe?(listener: () => void): () => void;
}

export interface Volume {
  name: string;
  w: number;
  l: number;
  h: number;
  strideZ: number;
  /**
   * Highest voxel id in use (ids are 1..occCount). Equals the number of voxels unless the volume was
   * edited with `ply2d/edit`, where removed ids can be free; count `voxId` for the exact number.
   */
  occCount: number;
  palCount: number;
  palRgb: Uint8Array;
  offset: Vec3;
  pivot: Vec3;
  voxId: Uint16Array | Int32Array;
  vPal: Uint8Array | Uint16Array | Uint32Array;
  vNorm: Int8Array | null;
  vMeta: Uint8Array | null;
  hasSpec: boolean;
  hasEmi: boolean;
  sliceBounds: Int16Array;
  sliceNonEmpty: Uint8Array;
  boundsXZ: Int16Array;
  nonEmptyXZ: Uint8Array;
  boundsYZ: Int16Array;
  nonEmptyYZ: Uint8Array;
  /**
   * Optional baked ambient occlusion per occupied voxel (indexed like `vPal`): how many shading
   * bands to darken (0..3). Created by `computeAO` from `ply2d/shading`.
   */
  vAO?: Uint8Array | null;
  /** Increments on every committed edit (`ply2d/edit`), so caches keyed by volume can invalidate. */
  version?: number;
  /** Voxel ids freed by `ply2d/edit` removals, reused by later edits (any editor instance). */
  _freeIds?: number[];
  /** AO options of the last `computeAO`, reused for partial AO updates after edits. */
  _aoOpts?: { radius: 1 | 2; maxLevel: 1 | 2 | 3; strength: number; ground: boolean };
  _celLut: Uint32Array | null;
  _celAmb: number;
  _celEmi: number;
  _celShading?: ShadingModel | null;
  _lazyOcc: Uint8Array | null;
  _lazyRgb: Uint8Array | null;
  _lazyNorm: Float32Array | null;
  _lazyMat: Uint8Array | null;
  _lazyEmi: Uint8Array | null;
  _lazySurf: SurfaceVoxels | null;
  readonly surf: SurfaceVoxels;
  readonly occ: Uint8Array;
  readonly rgb: Uint8Array;
  readonly norm: Float32Array;
  readonly mat: Uint8Array;
  readonly emi: Uint8Array;
}

export interface StagePickResult {
  partId: number;
  sliceId: number;
  rawId: number;
  depth: number;
  emissive: boolean;
  x: number;
  y: number;
}

export interface CompositeStageOptions {
  /** Skip occlusion checks against cells already carrying this exact raw ID (avoids self-culling when scaled < 1). */
  selfId?: number;
  /** Write visible solid source depths/IDs back into the destination stage. */
  writeDepth?: boolean;
  /** Mask out source pixels occluded by closer destination pixels before copying. */
  depthTest?: boolean;
  /** Scale factor applied when mapping destination pixels into source buffer (default 1). */
  scale?: number;
}

export interface Stage {
  aw: number;
  ah: number;
  buf32: Uint32Array;
  zBuf: Float32Array;
  idBuf: Uint16Array;
  shBuf: Uint8Array;
  emiBuf: Uint8Array;
  dirtyX0: number;
  dirtyY0: number;
  dirtyX1: number;
  dirtyY1: number;
  _dirtyAll: boolean;
  markDirty(x0: number, y0: number, x1: number, y1: number): void;
  clear(bgCol?: number): void;
  clearFull(bgCol?: number): void;
  setPixel(x: number, y: number, col: number, depth: number, rawId?: number, emissive?: number): boolean;
  pick(x: number, y: number): StagePickResult | null;
  /** Optional surface buffer for `ply2d/lights` (set by `enableGBuffer`; absent by default). */
  gbuf?: GBuffer | null;
}

/** Called by the rasterizer once per drawn span while a G-buffer is enabled. */
export type GBufferSpan = (
  vol: Volume, M: Mat3, i0: number, i1: number, uFp: number, vFp: number, depth: number,
  duFp: number, dvFp: number, dd: number, sBase: number, strideU: number, strideV: number, id: number,
) => void;

/**
 * Per-pixel surface data for deferred lighting: world normal (x, y, z as int8, length 127), unlit
 * albedo (packed RGBA, 0 = not lit) and the pick id the surface was drawn with.
 */
export interface GBuffer {
  normal: Int8Array;
  albedo: Uint32Array;
  id: Uint16Array;
  /** The colour each recorded pixel was drawn with; anything drawn over it later is not lit. */
  drawn: Uint32Array;
  span: GBufferSpan;
  /** A G-buffer like this one for a new (e.g. resized) stage. */
  rebind(stage: Stage): GBuffer;
}

/** Screen projection of a rendered frame, passed to `postProcess` hooks (world -> stage pixels). */
export interface RenderView {
  originX: number;
  originY: number;
  squash: number;
  lift: number;
  sinE: number;
  cosE: number;
  /** Stage pixels per world unit (controller `detail`; default 1). */
  scale?: number;
}

export interface Light {
  lx: number;
  ly: number;
  lz: number;
  hx: number;
  hy: number;
  hz: number;
  sinE: number;
  cosE: number;
  ambient: number;
  emissiveBoost: number;
  /** Cel-shading model (default: the classic 0.1.x look). */
  shading?: ShadingModel;
}

export type ShadeVoxelFn = (
  r8: number,
  g8: number,
  b8: number,
  wnx: number,
  wny: number,
  wnz: number,
  matId: number,
  isEmi: number,
  light: Light,
) => number;

export interface DrawInstance {
  M: Mat3;
  bx: number;
  by: number;
  bz: number;
  partId?: number;
  sliceSpread?: number;
  spreadZ0?: number;
  swayX?: number;
  swayY?: number;
  swayPow?: number;
  /** Slice sampling step multiplier (default 1). Use `1 / k` when drawing with a matrix scaled by `k`. */
  sliceStep?: number;
}

export interface ShadowInstance extends DrawInstance {
  vol: Volume;
}

export interface DrawContext {
  originX: number;
  originY: number;
  squash?: number;
  lift?: number;
  light: Light;
  shadeFn?: ShadeVoxelFn;
  /** Minimum |detXY| threshold to keep using XY slices instead of switching planes mid-bank (0 disables preference). */
  planeHysteresis?: number;
  /**
   * Apply the volume's baked ambient occlusion (`vol.vAO`) when present (default `true`). AO is applied
   * by the built-in shading only; a custom `shadeFn` (even one wrapping `defaultShadeVoxel`) gets none.
   */
  ao?: boolean;
}

export interface ShadowOptions {
  originX: number;
  originY: number;
  squash?: number;
  shiftX?: number;
  shiftY?: number;
  nearCol?: number;
  farCol?: number;
  dither?: boolean;
  /** Override surface voxel sampling stride (use 1 to preserve thin 1-voxel wings). */
  stride?: number;
  /**
   * Pre-projected shadows from `bakeShadowPoints`, splatted at integer stage anchors `(x, y)`.
   * Merged with `instances` (overlaps keep the nearer shade) before the colour pass.
   */
  baked?: ReadonlyArray<{ x: number; y: number; points: Int16Array }>;
  /** Pixels per voxel when drawing at detail k (each voxel stamps a k x k block; default 1). */
  scale?: number;
}

export interface OutlineOptions {
  outlineCol?: number;
  creaseCol?: number;
  sliceRimCol?: number;
  creaseDepth?: number;
  isSpread?: boolean;
}

export interface SpanSprite {
  runCount: number;
  runs: Int16Array | Int32Array;
  px: Uint32Array;
  dz: Float32Array;
  /**
   * Per-pixel flags parallel to `px`: bit 0 = solid voxel pixel (not outline ink),
   * bit 1 = emissive. Absent on sprites baked by older versions. "Solid" means the source stage had a
   * non-zero `idBuf` there, so a renderFn that draws with `partId: 0` produces sprites that are never pickable.
   */
  flags?: Uint8Array;
  /** True when any baked pixel is emissive. */
  hasEmissive?: boolean;
  minDx: number;
  minDy: number;
  maxDx: number;
  maxDy: number;
}

export interface TurntableCacheOptions {
  steps?: number;
  size?: number;
  anchorX?: number;
  anchorY?: number;
  outline?: boolean;
  outlineOpts?: OutlineOptions;
}

export interface BlitCachedOptions {
  /** Skip depth reads/writes (instances already Y-sorted). Default `false`. */
  ignoreZ?: boolean;
  /**
   * Raw ID (`partId << 7`) written into `idBuf` for solid sprite pixels so they are pickable
   * (and visible to any id-based pass you run afterwards, e.g. in `onAfterOutlines`). Default `0`
   * (legacy behavior: cached pixels read as background).
   */
  id?: number;
  /**
   * Always write `idBuf`/`emiBuf` for every written pixel (clearing stale flags under the sprite),
   * even when the sprite has no emissive pixels and `id` is 0. Default `false`.
   */
  writeMeta?: boolean;
}

export interface TurntableCache {
  steps: number;
  /**
   * Yaw (radians, in `[0, 2π)`) actually rendered for `angleRad` after quantization to `steps`.
   * Optional for custom implementations; scenes use it to align cached-entity shadows with the sprite.
   */
  quantize?(angleRad: number): number;
  get(angleRad: number): SpanSprite;
  clear(): void;
  stats(): { hits: number; misses: number; steps: number };
}

export interface RigPartMeta extends VolumeMeta {
  name: string;
  parent?: string | null;
  axis?: Axis | null;
  initialAngle?: number;
  offset: Vec3;
  pivot: Vec3;
}

export interface RigPartState {
  angleDeg?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  dx?: number;
  dy?: number;
  dz?: number;
  visible?: boolean;
}

export interface RigTransform {
  R: Mat3;
  t: Vec3;
  base: Vec3;
  visible: boolean;
}

export interface RigAtlasMeta {
  atlas?: {
    parts?: Record<string, { y: number; w: number; l: number; h: number }>;
  };
}

export interface AtlasImages {
  slices: RgbaImage;
  normals?: RgbaImage | null;
  materials?: RgbaImage | null;
  emissive?: RgbaImage | null;
}

export interface LimbIK2Options {
  nomYaw?: number | null;
  maxYawDelta?: number;
  coxaLen?: number;
  kneeUp?: boolean;
}

export interface LimbIK2Result {
  yaw: number;
  femurPitch: number;
  tibiaPitch: number;
  femurOrigin: Vec3;
  knee: Vec3;
  /** Solved end-effector world position after clamping to [minReach, maxReach] (audit this for rendered foot slide). */
  ankle: Vec3;
  reachRatio: number;
  clamped: boolean;
}

export interface LimbIK3Options {
  nomYaw?: number | null;
  maxYawDelta?: number;
  tarsusPitchNear?: number;
  tarsusPitchFar?: number;
}

export interface LimbIK3Result {
  yaw: number;
  femurPitch: number;
  tibiaPitch: number;
  tarsusPitch: number;
  knee: Vec3;
  ankle: Vec3;
  reachRatio: number;
  clamped: boolean;
}

export interface GaitLegSpec {
  stanceLocal: Vec2;
  localYaw?: number;
  hip?: Vec3;
  L1?: number;
  L2?: number;
  L3?: number;
}

export interface GaitOptions {
  groups?: number[][] | null;
  stepDur?: number;
  stepHeight?: number;
  strideThresh?: number;
  stagger?: number;
  lead?: number;
  flare?: number;
  groundZ?: (x: number, y: number) => number;
  /** Swing arc curve: "smooth" uses C1 smootherstep peel/glide/stomp (zero velocity kink); "power" matches legacy sin^0.78. */
  swingCurve?: "smooth" | "power";
}

export interface GaitStepEvent {
  tLand: number;
  leg: number;
  x: number;
  y: number;
  z: number;
}

export interface GaitController {
  reset(bx: number, by: number, turn: number, stanceScale?: number): void;
  step(
    t: number,
    input: { bx: number; by: number; turn: number; vx?: number; vy?: number; angV?: number; walkMode?: number; stanceScale?: number },
  ): { fx: Float64Array; fy: Float64Array; fz: Float64Array; active: Uint8Array };
  idealFoot(li: number, bx: number, by: number, turn: number, stanceScale?: number): Vec2;
  fx: Float64Array;
  fy: Float64Array;
  fz: Float64Array;
  active: Uint8Array;
  stepEvents: GaitStepEvent[];
}

export interface GaitAuditFrame {
  legs: Array<{
    reachRatio: number;
    yaw: number;
    foot: Vec3;
    ankle?: Vec3;
    active: boolean;
  }>;
}

export interface GaitAudit {
  maxReach: number;
  minClearanceDeg: number;
  maxStanceSlide: number;
  maxRenderedSlide: number;
}

export interface RotorcraftState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  alt: number;
  vz: number;
  turn: number;
  turnV: number;
  pitch: number;
  pitchV: number;
  roll: number;
  rollV: number;
}

export interface FlexibleProp {
  x: number;
  y: number;
  flex: number;
  freq?: number;
  zeta?: number;
  bx?: number;
  vbx?: number;
  by?: number;
  vby?: number;
}

export interface VfxStripSpec {
  frames: number;
  fw: number;
  fh: number;
  anchor?: Vec2;
}

export interface VfxStrip {
  frames: number;
  fw: number;
  fh: number;
  ax: number;
  ay: number;
  list: Array<{ px32: Uint32Array; occ: Uint8Array }>;
}

export interface KinematicsAudit {
  maxSpeed: number;
  maxAccel: number;
  maxTurnRateDeg: number;
  maxPitchRateDeg: number;
  maxRollRateDeg: number;
}

export interface EncodedStrip {
  slices: RgbaImage;
  normals?: RgbaImage;
  materials?: RgbaImage;
  emissive?: RgbaImage;
  manifest: SpriteStackManifest;
}

export interface SpriteStackManifest {
  format: "ply2d-stack/1";
  name: string;
  size: Vec3;
  slices: number;
  pivot: Vec3;
  offset: Vec3;
  voxels: number;
  colors: number;
  files?: {
    slices: string;
    normals?: string;
    materials?: string;
    emissive?: string;
    sheet?: string;
  };
  /**
   * Optional animation (added in 0.2; readers that ignore it still get frame 0 from `files`).
   * Every frame has the same `size`.
   */
  frames?: {
    files: Array<{ slices: string; normals?: string; materials?: string; emissive?: string }>;
    /** Per-frame durations in ms. */
    durations?: number[];
    /** Named clips (inclusive frame ranges). */
    clips?: Array<{ name: string; from: number; to: number; direction?: "forward" | "reverse" | "pingpong" | "pingpong_reverse"; repeat?: number }>;
  };
}

export interface MeshTriangle {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  ca?: Color3;
  cb?: Color3;
  cc?: Color3;
  uva?: Vec2;
  uvb?: Vec2;
  uvc?: Vec2;
  color: Color3;
  material: MaterialId;
  emissive: boolean;
  texture?: RgbaImage | null;
}

export interface MeshData {
  name: string;
  triangles: MeshTriangle[];
}
