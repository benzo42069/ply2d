import { createSpriteStack, type SpriteStackController, type SpriteStackOptions } from "./controller.js";
import { volumeToWire, type FromWorker, type ToWorker, type WorkerRenderOptions } from "./worker-protocol.js";
import type { Volume } from "./types.js";

export type { WorkerRenderOptions } from "./worker-protocol.js";

/** Options for `createWorkerSpriteStack`: the controller options plus worker-safe render options. */
export interface WorkerSpriteStackOptions extends Omit<SpriteStackOptions, "shading" | "postProcess" | "onFrame"> {
  /** Shading preset name (custom models can't cross threads). */
  shading?: WorkerRenderOptions["shading"];
  /** Glow around emissive voxels, rendered in the worker. */
  glow?: WorkerRenderOptions["glow"];
  /**
   * Provide your own worker (e.g. from a bundler-specific import). By default ply2d starts
   * `new Worker(new URL("./worker-runtime.js", import.meta.url), { type: "module" })`.
   */
  worker?: Worker;
  /** Called with the worker's render time for each frame (ms), for profiling. */
  onRendered?: (ms: number) => void;
}

export interface WorkerSpriteStackController extends Omit<SpriteStackController, "update" | "stage"> {
  /** True when rendering really runs in a worker (false when it fell back to the main thread). */
  readonly inWorker: boolean;
  update(options: Partial<WorkerSpriteStackOptions>): void;
}

const canUseWorker = (canvas: HTMLCanvasElement) =>
  typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" && typeof (canvas as { transferControlToOffscreen?: unknown }).transferControlToOffscreen === "function";

function renderOpts(o: Partial<WorkerSpriteStackOptions>): WorkerRenderOptions {
  return { squash: o.squash, spacing: o.spacing, background: o.background, shadow: o.shadow, outline: o.outline, planeHysteresis: o.planeHysteresis, ao: o.ao, shading: o.shading, glow: o.glow };
}

/**
 * Like `createSpriteStack`, but rendering runs in a Web Worker on an `OffscreenCanvas`, keeping the
 * main thread free. Input, spin, explode and flipbook frames are still handled on the main thread by a
 * headless controller, which sends a small state message per frame; volumes are sent once each (and
 * again after edits). Falls back to `createSpriteStack` when workers or OffscreenCanvas aren't available.
 * Not available in the worker: `postProcess` callbacks, custom shading models, `stage`, `toDataURL`.
 *
 * @example
 * const stack = createWorkerSpriteStack(canvas, { volume, scale: 6, interactive: true, autoSpin: true, glow: true });
 */
export function createWorkerSpriteStack(canvas: HTMLCanvasElement, initial: WorkerSpriteStackOptions = {}): WorkerSpriteStackController {
  if (!initial.worker && !canUseWorker(canvas)) {
    const { shading: _s, glow: _g, worker: _w, onRendered: _r, ...rest } = initial;
    const ctrl = createSpriteStack(canvas, rest);
    return Object.assign(Object.create(ctrl) as SpriteStackController, { inWorker: false, update: (o: Partial<WorkerSpriteStackOptions>) => { const { shading: _a, glow: _b, worker: _c, onRendered: _d, ...r } = o; ctrl.update(r); } }) as unknown as WorkerSpriteStackController;
  }
  const worker = initial.worker ?? new Worker(new URL("./worker-runtime.js", import.meta.url), { type: "module" });
  const offscreen = (canvas as HTMLCanvasElement & { transferControlToOffscreen(): OffscreenCanvas }).transferControlToOffscreen();
  const send = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
  send({ type: "init", canvas: offscreen, opts: renderOpts(initial) }, [offscreen]);
  let onRendered = initial.onRendered;
  worker.addEventListener("message", (e: MessageEvent<FromWorker>) => {
    if (e.data.type === "rendered") onRendered?.(e.data.ms);
    else if (e.data.type === "error") console.error(`ply2d worker: ${e.data.message}`);
  });

  // Volumes are sent once and then referenced by id; a changed `version` (ply2d/edit) resends.
  const ids = new WeakMap<Volume, { id: number; version: number }>();
  let nextId = 1, seq = 0;
  const idFor = (v: Volume | null): number => {
    if (!v) return 0;
    const known = ids.get(v);
    const ver = v.version ?? 0;
    if (known && known.version === ver) return known.id;
    const id = known?.id ?? nextId++;
    ids.set(v, { id, version: ver });
    send({ type: "volume", id, vol: volumeToWire(v) });
    return id;
  };

  const { shading: _s, glow: _g, worker: _w, onRendered: _r, ...ctrlOpts } = initial;
  const ctrl = createSpriteStack(canvas, {
    ...ctrlOpts,
    onFrame: (f) => {
      send({ type: "frame", id: idFor(f.volume), size: f.size, scale: f.scale, seq: ++seq, state: { yaw: f.yaw, pitch: f.pitch, roll: f.roll, spread: f.spread, lightDir: f.lightDir } });
    },
  });
  let current: Partial<WorkerSpriteStackOptions> = { ...initial };

  const api: WorkerSpriteStackController = {
    inWorker: true,
    setVolume: (v) => ctrl.setVolume(v),
    setPose: (p) => ctrl.setPose(p),
    getPose: () => ctrl.getPose(),
    update(o) {
      current = { ...current, ...o };
      if (o.onRendered !== undefined) onRendered = o.onRendered;
      send({ type: "opts", opts: renderOpts(current) });
      const { shading: _a, glow: _b, worker: _c, onRendered: _d, ...r } = o;
      ctrl.update(r);
    },
    explode: (s) => ctrl.explode(s),
    reset: () => ctrl.reset(),
    render: () => ctrl.render(),
    toDataURL: () => "",
    destroy() {
      ctrl.destroy();
      worker.terminate();
    },
  };
  return api;
}
