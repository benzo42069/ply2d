import { createSpriteStack, type SpriteStackController, type SpriteStackOptions } from "./controller.js";
import { volumeToWire, type FromWorker, type ToWorker, type WorkerRenderOptions } from "./worker-protocol.js";
import type { Volume } from "./types.js";

export type { WorkerRenderOptions } from "./worker-protocol.js";

/** Options for `createWorkerSpriteStack`: the controller options plus worker-safe render options. */
export interface WorkerSpriteStackOptions extends Omit<SpriteStackOptions, "shading" | "postProcess" | "onFrame" | "detail" | "upscale"> {
  /** Shading preset name (custom models can't cross threads). */
  shading?: WorkerRenderOptions["shading"];
  /** Glow around emissive voxels, rendered in the worker. */
  glow?: WorkerRenderOptions["glow"];
  /**
   * Provide your own worker (e.g. from a bundler-specific import). By default ply2d starts
   * `new Worker(new URL("./worker-entry.js", import.meta.url), { type: "module" })`. A custom worker
   * should host `createWorkerRuntime` from `ply2d/worker-runtime`.
   */
  worker?: Worker;
  /** Called with the worker's render time for each frame (ms), for profiling. */
  onRendered?: (ms: number) => void;
  /** Called when the worker fails to load or reports an error (default: `console.error`). */
  onError?: (error: Error) => void;
}

export interface WorkerSpriteStackController extends Omit<SpriteStackController, "update" | "stage"> {
  /** True when rendering really runs in a worker (false when it fell back to the main thread). */
  readonly inWorker: boolean;
  update(options: Partial<WorkerSpriteStackOptions>): void;
}

const canUseWorker = (canvas: HTMLCanvasElement, supplied: boolean) =>
  (supplied || typeof Worker !== "undefined") && typeof OffscreenCanvas !== "undefined" &&
  typeof (canvas as { transferControlToOffscreen?: unknown }).transferControlToOffscreen === "function";

function renderOpts(o: Partial<WorkerSpriteStackOptions>): WorkerRenderOptions {
  return { squash: o.squash, spacing: o.spacing, background: o.background, shadow: o.shadow, outline: o.outline, planeHysteresis: o.planeHysteresis, ao: o.ao, shading: o.shading, glow: o.glow };
}

/**
 * Like `createSpriteStack`, but rendering runs in a Web Worker on an `OffscreenCanvas`, keeping the
 * main thread free. Input, spin, explode and flipbook frames are still handled on the main thread by a
 * headless controller, which sends a small state message per frame; volumes are sent once each (and
 * again after edits). Falls back to `createSpriteStack` when workers or OffscreenCanvas aren't available.
 * Not available in the worker: `postProcess` callbacks, custom shading models, `detail`, `upscale`, `stage`, `toDataURL`.
 * The canvas is transferred for good: after `destroy()` it can't be reused with `createSpriteStack`.
 *
 * @example
 * const stack = createWorkerSpriteStack(canvas, { volume, scale: 6, interactive: true, autoSpin: true, glow: true });
 */
export function createWorkerSpriteStack(canvas: HTMLCanvasElement, initial: WorkerSpriteStackOptions = {}): WorkerSpriteStackController {
  if (!canUseWorker(canvas, !!initial.worker)) {
    const { shading: _s, glow: _g, worker: _w, onRendered: _r, onError: _e, ...rest } = initial;
    const ctrl = createSpriteStack(canvas, rest);
    return Object.assign(Object.create(ctrl) as SpriteStackController, {
      inWorker: false,
      update: (o: Partial<WorkerSpriteStackOptions>) => { const { shading: _a, glow: _b, worker: _c, onRendered: _d, onError: _f, ...r } = o; ctrl.update(r); },
    }) as unknown as WorkerSpriteStackController;
  }
  const worker = initial.worker ?? new Worker(new URL("./worker-entry.js", import.meta.url), { type: "module" });
  const offscreen = (canvas as HTMLCanvasElement & { transferControlToOffscreen(): OffscreenCanvas }).transferControlToOffscreen();
  const send = (m: ToWorker, transfer: Transferable[] = []) => worker.postMessage(m, transfer);
  send({ type: "init", canvas: offscreen, opts: renderOpts(initial) }, [offscreen]);
  let onRendered = initial.onRendered;
  let onError = initial.onError ?? ((e: Error) => console.error(e));
  // Backpressure: at most one frame in flight; while the worker is busy only the newest state is kept,
  // so a slow frame never builds up a queue of stale frames (input lag stays bounded).
  let inFlight = 0; // seq awaiting "rendered", 0 = none
  let pending: Extract<ToWorker, { type: "frame" }> | null = null;
  const flush = () => {
    if (inFlight || !pending) return;
    const next = pending;
    pending = null; // clear before sending: a worker may answer synchronously (re-entrant flush)
    inFlight = next.seq;
    send(next);
  };
  worker.addEventListener("message", (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    if (m.type === "rendered") {
      onRendered?.(m.ms);
      if (m.seq === inFlight) { inFlight = 0; flush(); }
    } else if (m.type === "error") {
      onError(new Error(`ply2d worker: ${m.message}`));
      inFlight = 0;
      flush();
    }
  });
  worker.addEventListener("error", (e: ErrorEvent) => onError(new Error(`ply2d worker failed: ${e.message || "could not load worker-entry.js"}`)));
  worker.addEventListener("messageerror", () => onError(new Error("ply2d worker: a message could not be deserialized")));

  // Volumes are sent once and then referenced by id; a changed `version` (ply2d/edit) or re-baked AO
  // (computeAO) resends the whole volume. Worker copies are dropped when the main-thread volume is garbage-collected, and the worker
  // never holds more than MAX_WORKER_VOLUMES (least recently used are dropped and resent if needed).
  const MAX_WORKER_VOLUMES = 1024; // above the frame count of most flipbooks, so playback never thrashes
  const ids = new WeakMap<Volume, { id: number; version: number; ao: Uint8Array | null | undefined }>();
  const lru = new Map<number, WeakRef<Volume> | null>(); // id -> volume, in recency order
  const finalizer = typeof FinalizationRegistry !== "undefined"
    ? new FinalizationRegistry<number>((id) => { if (lru.delete(id)) send({ type: "drop", id }); })
    : null;
  let nextId = 1, seq = 0;
  const idFor = (v: Volume | null): number => {
    if (!v) return 0;
    const known = ids.get(v);
    const ver = v.version ?? 0;
    if (known && known.version === ver && known.ao === v.vAO && lru.has(known.id)) {
      const ref = lru.get(known.id)!;
      lru.delete(known.id); lru.set(known.id, ref); // mark most recently used
      return known.id;
    }
    const id = known?.id ?? nextId++;
    if (!known) finalizer?.register(v, id);
    ids.set(v, { id, version: ver, ao: v.vAO });
    send({ type: "volume", id, vol: volumeToWire(v) });
    lru.delete(id);
    lru.set(id, typeof WeakRef !== "undefined" ? new WeakRef(v) : null);
    while (lru.size > MAX_WORKER_VOLUMES) {
      const oldest = lru.keys().next().value as number;
      lru.delete(oldest);
      send({ type: "drop", id: oldest });
    }
    return id;
  };

  const { shading: _s, glow: _g, worker: _w, onRendered: _r, onError: _e, ...ctrlOpts } = initial;
  const ctrl = createSpriteStack(canvas, {
    ...ctrlOpts,
    onFrame: (f) => {
      // Volume upload happens now (in order, before any frame that references it); the frame itself
      // waits if the worker is still busy.
      const id = idFor(f.volume);
      pending = { type: "frame", id, size: f.size, scale: f.scale, seq: ++seq, state: { yaw: f.yaw, pitch: f.pitch, roll: f.roll, spread: f.spread, lightDir: f.lightDir } };
      flush();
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
      if (o.onError !== undefined) onError = o.onError;
      send({ type: "opts", opts: renderOpts(current) });
      const { shading: _a, glow: _b, worker: _c, onRendered: _d, onError: _f, ...r } = o;
      ctrl.update(r);
    },
    explode: (s) => ctrl.explode(s),
    reset: () => ctrl.reset(),
    render: () => ctrl.render(),
    toDataURL: () => {
      throw new Error("toDataURL is unavailable with createWorkerSpriteStack: the canvas is owned by the worker");
    },
    destroy() {
      ctrl.destroy();
      worker.terminate();
    },
  };
  return api;
}
