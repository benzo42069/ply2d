import { clamp, dampedSpring, darkBackgroundShadows, packRgba, parseColor, rotZXY, wrapAngle } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { createStage } from "./stage.js";
import type { ColorInput, FrameSource, OutlineOptions, RenderView, ShadingModel, ShadowOptions, Stage, Vec2, Vec3, Volume } from "./types.js";

/** Euler orientation of a rendered sprite stack, in radians. */
export interface SpriteStackPose {
  yaw: number;
  pitch: number;
  roll: number;
}

/** Fine-grained pointer and keyboard interaction flags for a sprite-stack turntable. */
export interface InteractionOptions {
  /** Drag horizontally/vertically to orbit with soft release inertia (default `true`). */
  drag?: boolean;
  /** Subtle pitch/roll tilt toward the pointer while hovering (default `true`). */
  tilt?: boolean;
  /** Steer the key light toward the pointer while hovering (default `false`). */
  light?: boolean;
  /** Click (without dragging) to spring-explode slices apart (default `false`). */
  shatter?: boolean;
  /** Arrow keys to orbit and `R` to reset while focused (default `true`). */
  keyboard?: boolean;
}

/** High-level outline styling accepting any `ColorInput`. */
export interface OutlineConfig {
  color?: ColorInput;
  crease?: ColorInput;
  sliceRim?: ColorInput;
  creaseDepth?: number;
}

/** High-level projected ground shadow styling accepting any `ColorInput`. */
export interface ShadowConfig {
  near?: ColorInput;
  far?: ColorInput;
  offset?: Vec2;
  dither?: boolean;
  stride?: number;
}

export type OutlineProp = boolean | ColorInput | OutlineConfig;
export type ShadowProp = boolean | ShadowConfig;
export type SizeProp = number | [width: number, height: number];

/** Options for `createSpriteStack`. */
export interface SpriteStackOptions {
  /** Pre-decoded 3D `Volume` to display. */
  volume?: Volume | null;
  /**
   * Animated frames, e.g. `createFlipbook(...)` from `ply2d/anim`. While it plays, the controller
   * advances it every frame and draws its current volume (overrides `volume`). Paused while off-screen,
   * `paused`, or under reduced motion.
   */
  frames?: FrameSource | null;
  /** Logical art-pixel canvas size (square or `[width, height]`). Auto-fits the volume when omitted. */
  size?: SizeProp;
  /** Integer display scale multiplier applied once on blit (default `4`). */
  scale?: number;
  /** Vertical orthographic pitch squash in `(0.1..1]` (default `0.68`). */
  squash?: number;
  /** Vertical art-pixel spacing per Z slice (default `1`). */
  spacing?: number;
  /** Multiplicative slice separation for exploded views (default `1`). */
  spread?: number;
  /** Initial/controlled yaw rotation in radians (default `0.55`). */
  yaw?: number;
  /** Initial/controlled pitch rotation in radians (default `0`). */
  pitch?: number;
  /** Initial/controlled roll rotation in radians (default `0`). */
  roll?: number;
  /** Continuous yaw spin: `true` uses `0.5` rad/s, `false`/`0` disables, or pass rad/s. */
  autoSpin?: boolean | number;
  /** Enable pointer/keyboard controls. `true` enables drag, hover tilt, and keyboard arrows. */
  interactive?: boolean | InteractionOptions;
  /** Crisp 1px outer ink outline: boolean, color string/tuple/uint32, or config object (default `true`). */
  outline?: OutlineProp;
  /** Projected ground shadow: boolean or config object (default `true`). */
  shadow?: ShadowProp;
  /** Canvas clear color (default `"transparent"`). */
  background?: ColorInput;
  /** Key light direction `[x, y, z]` (default `[-0.52, -0.4, 0.75]`). */
  lightDir?: Vec3;
  /** Minimum `|detXY|` to keep using XY slices instead of switching planes mid-bank (default `0`). */
  planeHysteresis?: number;
  /**
   * Cel-shading model, e.g. `SHADING_PRESETS.warm` or `createShading({...})` from `ply2d/shading`
   * (default: the classic look).
   */
  shading?: ShadingModel;
  /** Use the volume's baked ambient occlusion (`computeAO` from `ply2d/shading`) when present (default `true`). */
  ao?: boolean;
  /**
   * Runs on the art-pixel stage after outlines, before the frame is shown, e.g.
   * `(st) => applyBloom(st)` from `ply2d/post`. `view` is the frame's projection, for
   * `applyLighting` from `ply2d/lights`.
   */
  postProcess?: (stage: Stage, view: RenderView) => void;
  /**
   * Render at 1–4x the art resolution with matching slice density (default 1): rotated edges get
   * finer steps while voxels keep their size on screen. The canvas keeps its `size * scale`; use a
   * `scale` that is a multiple of `detail`. Not used by the worker renderer.
   */
  detail?: number;
  /**
   * Upscale each frame before it is shown, e.g. `createUpscaler({ factor: 2 })` from `ply2d/upscale`
   * (Scale2x/3x/4x smoothing). Use a `scale` that is a multiple of `detail * factor`.
   */
  upscale?: { factor: number; apply(src: Uint32Array, width: number, height: number): { data: Uint32Array; width: number; height: number } };
  /**
   * Headless mode: when set, the controller keeps handling input, spin, explode and frames but draws
   * nothing and never touches the canvas size or context; it reports each frame here instead
   * (used by `createWorkerSpriteStack` from `ply2d/worker`).
   */
  onFrame?: (frame: StackFrameReport) => void;
  /** Suspend animation while preserving the current frame (default `false`). */
  paused?: boolean;
  /** Pause animation automatically while scrolled off-screen (default `true`). */
  pauseOffscreen?: boolean;
  /** Respect `prefers-reduced-motion: reduce` by disabling auto-spin, tilt, and shatter (default `true`). */
  reducedMotion?: boolean;
  /** Called when `yaw`, `pitch`, or `roll` changes during interaction or auto-spin. */
  onPoseChange?: (pose: SpriteStackPose) => void;
}

/** Imperative handle returned by `createSpriteStack`. */
export interface SpriteStackController {
  readonly stage: Stage;
  setVolume(volume: Volume | null): void;
  setPose(pose: Partial<SpriteStackPose>): void;
  getPose(): SpriteStackPose;
  update(options: Partial<SpriteStackOptions>): void;
  /** Trigger a damped spring burst separating slices vertically. */
  explode(strength?: number): void;
  /** Restore initial yaw, pitch, roll, spread, and clear velocity. */
  reset(): void;
  render(): void;
  toDataURL(type?: string): string;
  destroy(): void;
}

const DEFAULT_SPIN = 0.5;
const DEFAULT_LIGHT: Vec3 = [-0.52, -0.40, 0.75];

export function resolveAutoSpin(autoSpin: boolean | number | undefined): number {
  if (autoSpin === true) return DEFAULT_SPIN;
  if (typeof autoSpin === "number" && Number.isFinite(autoSpin)) return autoSpin;
  return 0;
}

export function resolveInteraction(interactive: boolean | InteractionOptions | undefined): Required<InteractionOptions> {
  if (!interactive) return { drag: false, tilt: false, light: false, shatter: false, keyboard: false };
  if (interactive === true) return { drag: true, tilt: true, light: false, shatter: false, keyboard: true };
  return {
    drag: interactive.drag ?? true,
    tilt: interactive.tilt ?? true,
    light: interactive.light ?? false,
    shatter: interactive.shatter ?? false,
    keyboard: interactive.keyboard ?? true,
  };
}

export function resolveOutline(outline: OutlineProp | undefined, isSpread: boolean): OutlineOptions | null {
  if (outline === false) return null;
  if (outline === undefined || outline === true) return { isSpread };
  if (typeof outline === "number" || typeof outline === "string" || Array.isArray(outline)) {
    return { outlineCol: parseColor(outline), isSpread };
  }
  return {
    outlineCol: outline.color !== undefined ? parseColor(outline.color) : undefined,
    creaseCol: outline.crease !== undefined ? parseColor(outline.crease) : undefined,
    sliceRimCol: outline.sliceRim !== undefined ? parseColor(outline.sliceRim) : undefined,
    creaseDepth: outline.creaseDepth,
    isSpread,
  };
}

export function resolveShadow(shadow: ShadowProp | undefined, bgPacked: number, originX: number, originY: number, squash: number): ShadowOptions | null {
  if (shadow === false) return null;
  const dark = darkBackgroundShadows(bgPacked);
  const defNear = bgPacked === 0 ? packRgba(20, 24, 32, 68) : dark ? dark[0] : packRgba(196, 202, 212);
  const defFar = bgPacked === 0 ? packRgba(20, 24, 32, 34) : dark ? dark[1] : packRgba(222, 226, 234);
  if (shadow === undefined || shadow === true) {
    return { originX, originY, squash, nearCol: defNear, farCol: defFar };
  }
  return {
    originX,
    originY,
    squash,
    nearCol: shadow.near !== undefined ? parseColor(shadow.near) : defNear,
    farCol: shadow.far !== undefined ? parseColor(shadow.far) : defFar,
    shiftX: shadow.offset?.[0],
    shiftY: shadow.offset?.[1],
    dither: shadow.dither,
    stride: shadow.stride,
  };
}

function fitSize(vol: Volume | null | undefined, requested?: SizeProp): [number, number] {
  if (typeof requested === "number") return [Math.max(8, Math.round(requested)), Math.max(8, Math.round(requested))];
  if (Array.isArray(requested)) return [Math.max(8, Math.round(requested[0])), Math.max(8, Math.round(requested[1]))];
  if (!vol) return [64, 64];
  const diag = Math.ceil(Math.hypot(vol.w, vol.l)) + 14;
  const h = Math.ceil(diag * 0.78 + vol.h * 1.15) + 12;
  const s = Math.max(32, diag, h);
  return [s, s];
}

function prefersReducedMotion(): boolean {
  if (typeof globalThis.matchMedia !== "function") return false;
  return globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Pose and light of one rendered frame (what `renderStackFrame` needs besides the options). */
export interface StackFrameState {
  yaw: number;
  pitch: number;
  roll: number;
  /** Total slice spread including any explode spring. */
  spread: number;
  lightDir: Vec3;
}

/** Frame report passed to `SpriteStackOptions.onFrame` in headless mode. */
export interface StackFrameReport extends StackFrameState {
  volume: Volume | null;
  size: [number, number];
  scale: number;
}

/**
 * Draw one sprite-stack frame into `stage` exactly as `createSpriteStack` does (shadow, rasterize,
 * outlines; not `postProcess`). Shared by the DOM controller and the worker renderer.
 */
export function renderStackFrame(
  stage: Stage,
  volume: Volume | null,
  st: StackFrameState,
  opts: Pick<SpriteStackOptions, "squash" | "spacing" | "background" | "shadow" | "outline" | "planeHysteresis" | "shading" | "ao" | "detail">,
): RenderView {
  const { aw, ah } = stage;
  const squash = opts.squash ?? 0.68;
  const spacing = opts.spacing ?? 1.0;
  const k = detailOf(opts.detail);
  const bg = opts.background !== undefined ? parseColor(opts.background) : 0;
  stage.clear(bg);
  const M = rotZXY(st.yaw, st.pitch, st.roll);
  if (k > 1) for (let i = 0; i < 9; i++) M[i] *= k;
  const ox = aw * 0.5;
  const oy = ah * 0.5 + (volume ? volume.h : 0) * spacing * 0.3 * k;
  const light = makeLight(st.lightDir, squash, opts.shading ? { shading: opts.shading } : undefined);
  const view: RenderView = { originX: ox, originY: oy, squash, lift: spacing, sinE: light.sinE, cosE: light.cosE, scale: k };
  if (!volume) return view;
  const [px, py, pz] = volume.pivot;
  const bx = -(M[0] * px + M[1] * py + M[2] * pz);
  const by = -(M[3] * px + M[4] * py + M[5] * pz);
  const bz = -(M[6] * px + M[7] * py + M[8] * pz);
  const inst = { vol: volume, M, bx, by, bz, partId: 1, sliceSpread: st.spread, spreadZ0: volume.h * 0.45 * k, sliceStep: 1 / k };
  const shadowOpts = resolveShadow(opts.shadow, bg, ox, oy, squash);
  if (shadowOpts) drawProjectedShadow(stage, [inst], k > 1 ? { ...shadowOpts, scale: k } : shadowOpts);
  drawVolumeInverse(stage, volume, inst, {
    originX: ox, originY: oy, squash, lift: spacing, light,
    planeHysteresis: opts.planeHysteresis ?? 0,
    ao: opts.ao ?? true,
  });
  const outlineOpts = resolveOutline(opts.outline, st.spread > 1.05);
  if (outlineOpts) applyOutlines(stage, outlineOpts);
  return view;
}

const detailOf = (d: number | undefined): number => Math.min(4, Math.max(1, Math.round(d ?? 1)));

function upscaleFactor(u: SpriteStackOptions["upscale"]): number {
  if (!u) return 1;
  if (u.factor !== 2 && u.factor !== 3 && u.factor !== 4) throw new RangeError("upscale.factor must be 2, 3 or 4");
  return u.factor;
}

/**
 * Mount an interactive, zero-WebGL sprite-stack turntable onto a `<canvas>`.
 * Renders at 1x art pixels and blits once at integer scale with `imageSmoothingEnabled = false`.
 *
 * @example
 * const ctrl = createSpriteStack(canvas, { volume, scale: 6, interactive: true, autoSpin: true });
 * ctrl.explode();
 * ctrl.destroy();
 */
export function createSpriteStack(canvas: HTMLCanvasElement, initial: SpriteStackOptions = {}): SpriteStackController {
  let opts: SpriteStackOptions = { ...initial };
  upscaleFactor(opts.upscale); // validate up front
  let volume: Volume | null = initial.frames?.volume ?? initial.volume ?? null;
  let [aw, ah] = fitSize(volume, opts.size);
  let scale = Math.max(1, Math.round(opts.scale ?? 4));
  let stage = createStage(aw, ah);
  let offF = 1; // upscale factor the offscreen canvas was built for

  let offCanvas: HTMLCanvasElement | null = null;
  let offCtx: CanvasRenderingContext2D | null = null;
  let offImg: ImageData | null = null;
  let offImgStage: Stage | null = null;
  let offImgShared = false;

  const ensureBuffers = () => {
    const [bw, bh] = fitSize(volume, opts.size);
    const k = detailOf(opts.detail), f = upscaleFactor(opts.upscale);
    const nw = bw * k, nh = bh * k;
    scale = Math.max(1, Math.round(opts.scale ?? 4));
    if (nw !== aw || nh !== ah || f !== offF) {
      if (nw !== aw || nh !== ah) {
        aw = nw; ah = nh;
        const old = stage;
        stage = createStage(aw, ah);
        if (old.gbuf) old.gbuf.rebind(stage); // keep lighting working across size/detail changes
      }
      offF = f;
      offCanvas = null; offCtx = null; offImg = null;
    }
    const dw = bw * scale, dh = bh * scale;
    if (canvas.width !== dw) canvas.width = dw;
    if (canvas.height !== dh) canvas.height = dh;
    if (!offCanvas && typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = aw * f; c.height = ah * f;
      const ctx = c.getContext("2d");
      if (ctx) {
        offCanvas = c;
        offCtx = ctx;
        offImg = null;
      }
    }
    // Zero-copy present: an ImageData that views the stage's own pixel buffer (rebuilt when the stage is).
    if (offCtx && f > 1 && !offImg) {
      offImg = offCtx.createImageData(aw * f, ah * f);
      offImgStage = stage;
      offImgShared = false;
    } else if (offCtx && (!offImg || offImgStage !== stage)) {
      offImgStage = stage;
      offImgShared = false;
      try {
        offImg = new ImageData(new Uint8ClampedArray(stage.buf32.buffer as ArrayBuffer, stage.buf32.byteOffset, stage.buf32.byteLength), aw, ah);
        offImgShared = true;
      } catch {
        offImg = offCtx.createImageData(aw, ah); // environments without the ImageData constructor
      }
    }
  };

  let yaw = initial.yaw ?? 0.55;
  let pitch = initial.pitch ?? 0;
  let roll = initial.roll ?? 0;
  let emittedYaw = yaw, emittedPitch = pitch, emittedRoll = roll;
  let yawVel = 0;
  let hoverX = 0, hoverY = 0, hovering = false;
  let tiltPitch = 0, tiltRoll = 0;
  let lightDir: Vec3 = initial.lightDir ? [...initial.lightDir] : [...DEFAULT_LIGHT];
  let spreadOffset = 0, spreadVel = 0;

  let dragging = false;
  let pointerId = -1;
  let lastClientX = 0, lastClientY = 0;
  let dragDist = 0;
  let inView = true;
  let destroyed = false;
  let rafId = 0;
  let lastMs = 0;
  let dirty = true;

  const isReduced = () => (opts.reducedMotion ?? true) && prefersReducedMotion();

  const render = () => {
    if (opts.onFrame) {
      // Headless (e.g. worker-backed): report the frame state instead of drawing here.
      const [nw, nh] = fitSize(volume, opts.size);
      opts.onFrame({
        volume, size: [nw, nh], scale: Math.max(1, Math.round(opts.scale ?? 4)),
        yaw, pitch: pitch + tiltPitch, roll: roll + tiltRoll,
        spread: Math.max(0.1, (opts.spread ?? 1.0) + spreadOffset), lightDir: [...lightDir],
      });
      dirty = false;
      return;
    }
    ensureBuffers();
    const view = renderStackFrame(stage, volume, {
      yaw, pitch: pitch + tiltPitch, roll: roll + tiltRoll,
      spread: Math.max(0.1, (opts.spread ?? 1.0) + spreadOffset), lightDir,
    }, opts);
    if (opts.postProcess) opts.postProcess(stage, view);
    const displayCtx = canvas.getContext("2d");
    if (displayCtx && offCanvas && offCtx && offImg) {
      let src = stage.buf32;
      if (opts.upscale && offF > 1) {
        const up = opts.upscale.apply(stage.buf32, aw, ah).data;
        if (up.length >= offImg.width * offImg.height) src = up;
        else { // a custom upscaler returned too little: show the plain frame, repeated
          const ow = offImg.width, f = offF, o32 = new Uint32Array(offImg.data.buffer);
          for (let y = 0; y < offImg.height; y++) for (let x = 0; x < ow; x++) o32[y * ow + x] = stage.buf32[((y / f) | 0) * aw + ((x / f) | 0)];
          src = o32;
        }
      }
      if (!offImgShared) offImg.data.set(new Uint8ClampedArray(src.buffer, src.byteOffset, offImg.width * offImg.height * 4));
      offCtx.putImageData(offImg, 0, 0);
      displayCtx.clearRect(0, 0, canvas.width, canvas.height);
      displayCtx.imageSmoothingEnabled = false;
      displayCtx.drawImage(offCanvas, 0, 0, offImg.width, offImg.height, 0, 0, canvas.width, canvas.height);
    }
    dirty = false;
  };

  const needsLoop = () => {
    if (destroyed || opts.paused || !inView) return false;
    const ix = resolveInteraction(opts.interactive);
    const reduced = isReduced();
    const spin = !reduced && Math.abs(resolveAutoSpin(opts.autoSpin)) > 1e-4;
    const animating = !reduced && !!opts.frames && opts.frames.playing;
    const moving = animating || Math.abs(yawVel) > 1e-3 || Math.abs(spreadOffset) > 1e-3 || Math.abs(spreadVel) > 1e-3;
    const tilting = hovering && !reduced && (ix.tilt || ix.light);
    const settlingTilt = Math.abs(tiltPitch) > 1e-4 || Math.abs(tiltRoll) > 1e-4;
    const baseLight = opts.lightDir ?? DEFAULT_LIGHT;
    const settlingLight = Math.abs(baseLight[0] - lightDir[0]) > 1e-3 || Math.abs(baseLight[1] - lightDir[1]) > 1e-3;
    return dirty || dragging || spin || moving || tilting || settlingTilt || settlingLight;
  };

  const schedule = () => {
    if (rafId || destroyed || typeof globalThis.requestAnimationFrame !== "function") return;
    if (!needsLoop()) return;
    lastMs = 0;
    rafId = globalThis.requestAnimationFrame(tick);
  };

  const tick = (nowMs: number) => {
    rafId = 0;
    if (destroyed) return;
    const dt = lastMs === 0 ? 1 / 60 : clamp((nowMs - lastMs) / 1000, 0.001, 0.05);
    lastMs = nowMs;
    const reduced = isReduced();
    const ix = resolveInteraction(opts.interactive);
    let changed = dirty;

    if (opts.frames && !opts.paused && !reduced) {
      if (opts.frames.update(dt) || opts.frames.volume !== volume) {
        volume = opts.frames.volume;
        changed = true;
      }
    }

    if (!dragging && !opts.paused) {
      const spin = reduced ? 0 : resolveAutoSpin(opts.autoSpin);
      if (Math.abs(spin) > 1e-4 && Math.abs(yawVel) < 0.1) {
        yaw = wrapAngle(yaw + spin * dt);
        changed = true;
      }
      if (Math.abs(yawVel) > 1e-3) {
        yaw = wrapAngle(yaw + yawVel * dt);
        yawVel *= Math.exp(-5.5 * dt);
        changed = true;
      } else {
        yawVel = 0;
      }
    }

    const targetTP = (hovering && !reduced && ix.tilt) ? -hoverY * 0.18 : 0;
    const targetTR = (hovering && !reduced && ix.tilt) ? hoverX * 0.18 : 0;
    const k = 1 - Math.exp(-10 * dt);
    if (Math.abs(targetTP - tiltPitch) > 1e-4 || Math.abs(targetTR - tiltRoll) > 1e-4) {
      tiltPitch += (targetTP - tiltPitch) * k;
      tiltRoll += (targetTR - tiltRoll) * k;
      changed = true;
    } else {
      tiltPitch = targetTP;
      tiltRoll = targetTR;
    }

    const baseLight = opts.lightDir ?? DEFAULT_LIGHT;
    const targetLx = (hovering && ix.light) ? -hoverX * 0.85 : baseLight[0];
    const targetLy = (hovering && ix.light) ? -hoverY * 0.85 : baseLight[1];
    if (Math.abs(targetLx - lightDir[0]) > 1e-3 || Math.abs(targetLy - lightDir[1]) > 1e-3) {
      lightDir = [lightDir[0] + (targetLx - lightDir[0]) * k, lightDir[1] + (targetLy - lightDir[1]) * k, baseLight[2]];
      changed = true;
    }

    if (Math.abs(spreadOffset) > 1e-3 || Math.abs(spreadVel) > 1e-3) {
      [spreadOffset, spreadVel] = dampedSpring(spreadOffset, spreadVel, 0, dt, 3.2, 0.42);
      if (spreadOffset < 0) { spreadOffset = 0; spreadVel = Math.abs(spreadVel) * 0.2; }
      changed = true;
    } else {
      spreadOffset = 0;
      spreadVel = 0;
    }

    if (changed) {
      render();
      if (opts.onPoseChange && (yaw !== emittedYaw || pitch !== emittedPitch || roll !== emittedRoll)) {
        emittedYaw = yaw;
        emittedPitch = pitch;
        emittedRoll = roll;
        opts.onPoseChange({ yaw, pitch, roll });
      }
    }
    if (needsLoop()) rafId = globalThis.requestAnimationFrame(tick);
  };

  // Restart the render loop when the frame source changes outside the loop (play/seek after it idled).
  let unsubFrames: (() => void) | null = null;
  let subscribed: FrameSource | null = null;
  const syncFrames = () => {
    const f = opts.frames ?? null;
    if (f === subscribed) return;
    unsubFrames?.();
    unsubFrames = null;
    subscribed = f;
    if (f && f.subscribe) unsubFrames = f.subscribe(() => { if (destroyed) return; dirty = true; schedule(); });
  };

  let ownedTabIndex = false;
  const addedCanvasClass = !canvas.classList.contains("ply2d-canvas");
  if (addedCanvasClass) canvas.classList.add("ply2d-canvas");

  const syncDataAttrs = () => {
    const ix = resolveInteraction(opts.interactive);
    canvas.dataset.interactive = ix.drag ? "true" : "false";
    canvas.dataset.dragging = dragging ? "true" : "false";
    if (ix.keyboard) {
      if (!canvas.hasAttribute("tabindex")) {
        canvas.setAttribute("tabindex", "0");
        ownedTabIndex = true;
      }
    } else if (ownedTabIndex) {
      canvas.removeAttribute("tabindex");
      ownedTabIndex = false;
    }
  };

  const onPointerDown = (e: PointerEvent) => {
    const ix = resolveInteraction(opts.interactive);
    if (!ix.drag || e.button !== 0) return;
    dragging = true;
    pointerId = e.pointerId;
    lastClientX = e.clientX;
    lastClientY = e.clientY;
    dragDist = 0;
    yawVel = 0;
    canvas.setPointerCapture?.(pointerId);
    syncDataAttrs();
    schedule();
  };

  const onPointerMove = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      hoverX = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      hoverY = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
      hovering = true;
    }
    if (dragging && e.pointerId === pointerId) {
      const dx = e.clientX - lastClientX;
      const dy = e.clientY - lastClientY;
      lastClientX = e.clientX;
      lastClientY = e.clientY;
      dragDist += Math.hypot(dx, dy);
      const dYaw = dx * 0.012;
      yaw = wrapAngle(yaw + dYaw);
      yawVel = clamp(dYaw * 48, -12, 12);
      pitch = clamp(pitch + dy * 0.006, -0.55, 0.55);
      dirty = true;
    }
    schedule();
  };

  const onPointerUp = (e: PointerEvent) => {
    const ix = resolveInteraction(opts.interactive);
    const isClickRelease = e.type === "pointerup" && e.button === 0;
    if (dragging && e.pointerId === pointerId) {
      dragging = false;
      canvas.releasePointerCapture?.(pointerId);
      syncDataAttrs();
      if (isClickRelease && dragDist < 5 && ix.shatter && !isReduced()) spreadVel = 14;
      schedule();
    } else if (!ix.drag && isClickRelease && ix.shatter && !isReduced()) {
      spreadVel = 14;
      schedule();
    }
  };

  const onPointerLeave = () => {
    hovering = false;
    schedule();
  };

  const resetState = () => {
    yaw = initial.yaw ?? 0.55;
    pitch = initial.pitch ?? 0;
    roll = initial.roll ?? 0;
    yawVel = 0;
    tiltPitch = 0;
    tiltRoll = 0;
    spreadOffset = 0;
    spreadVel = 0;
    dirty = true;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const ix = resolveInteraction(opts.interactive);
    if (!ix.keyboard) return;
    if (e.key === "ArrowLeft") { yaw = wrapAngle(yaw - 0.25); dirty = true; e.preventDefault(); }
    else if (e.key === "ArrowRight") { yaw = wrapAngle(yaw + 0.25); dirty = true; e.preventDefault(); }
    else if (e.key === "ArrowUp") { pitch = clamp(pitch - 0.12, -0.55, 0.55); dirty = true; e.preventDefault(); }
    else if (e.key === "ArrowDown") { pitch = clamp(pitch + 0.12, -0.55, 0.55); dirty = true; e.preventDefault(); }
    else if ((e.key === "r" || e.key === "R") && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // User-initiated: leave emitted* untouched so the next tick reports the pose change.
      resetState();
    }
    if (dirty) schedule();
  };

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("keydown", onKeyDown);

  let io: IntersectionObserver | null = null;
  const syncObserver = () => {
    const want = !destroyed && (opts.pauseOffscreen ?? true) && typeof globalThis.IntersectionObserver === "function";
    if (want && !io) {
      io = new globalThis.IntersectionObserver((entries) => {
        inView = entries.some((en) => en.isIntersecting);
        if (inView) schedule();
      });
      io.observe(canvas);
    } else if (!want && io) {
      io.disconnect();
      io = null;
      inView = true;
    }
  };
  syncObserver();

  syncDataAttrs();
  syncFrames();
  render();
  schedule();

  return {
    get stage() { return stage; },
    setVolume(next) {
      volume = next;
      dirty = true;
      render();
      schedule();
    },
    setPose(pose) {
      if (pose.yaw !== undefined) { yaw = pose.yaw; emittedYaw = yaw; }
      if (pose.pitch !== undefined) { pitch = pose.pitch; emittedPitch = pitch; }
      if (pose.roll !== undefined) { roll = pose.roll; emittedRoll = roll; }
      dirty = true;
      render();
    },
    getPose() {
      return { yaw, pitch, roll };
    },
    update(next) {
      if ("upscale" in next) upscaleFactor(next.upscale);
      opts = { ...opts, ...next };
      if (next.volume !== undefined) volume = next.volume ?? null;
      if (next.frames) volume = next.frames.volume;
      if (next.yaw !== undefined) { yaw = next.yaw; emittedYaw = yaw; }
      if (next.pitch !== undefined) { pitch = next.pitch; emittedPitch = pitch; }
      if (next.roll !== undefined) { roll = next.roll; emittedRoll = roll; }
      if (next.lightDir) lightDir = [...next.lightDir];
      if (next.pauseOffscreen !== undefined) syncObserver();
      if (next.frames !== undefined) syncFrames();
      syncDataAttrs();
      dirty = true;
      render();
      schedule();
    },
    explode(strength = 14) {
      if (isReduced()) return;
      spreadVel = strength;
      schedule();
    },
    reset() {
      resetState();
      emittedYaw = yaw;
      emittedPitch = pitch;
      emittedRoll = roll;
      render();
      schedule();
    },
    render,
    toDataURL(type = "image/png") {
      return canvas.toDataURL(type);
    },
    destroy() {
      destroyed = true;
      if (rafId && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
      }
      rafId = 0;
      io?.disconnect();
      io = null;
      unsubFrames?.();
      unsubFrames = null;
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("keydown", onKeyDown);
      delete canvas.dataset.interactive;
      delete canvas.dataset.dragging;
      if (ownedTabIndex) {
        canvas.removeAttribute("tabindex");
        ownedTabIndex = false;
      }
      if (addedCanvasClass) canvas.classList.remove("ply2d-canvas");
    },
  };
}
