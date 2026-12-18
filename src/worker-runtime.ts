// Worker entry for `createWorkerSpriteStack` (ply2d/worker). Renders frames into an OffscreenCanvas.
import { renderStackFrame } from "./controller.js";
import { applyBloom } from "./post.js";
import { SHADING_PRESETS } from "./shading.js";
import { createStage } from "./stage.js";
import { attachLazyVolumeViews } from "./volume.js";
import type { FromWorker, ToWorker, WorkerRenderOptions } from "./worker-protocol.js";
import type { Stage, Volume } from "./types.js";

export interface WorkerRuntime {
  handle(msg: ToWorker): void;
  /** The art-pixel stage of the last rendered frame (for inspection and tests). */
  readonly stage: Stage | null;
}

/**
 * Message handler used inside the worker (exported so it can be driven directly in tests or hosted
 * in a custom worker). `post` sends replies to the main thread.
 */
export function createWorkerRuntime(post: (m: FromWorker) => void): WorkerRuntime {
  let canvas: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  let opts: WorkerRenderOptions = {};
  const volumes = new Map<number, Volume>();
  let stage: Stage | null = null;
  let art: OffscreenCanvas | null = null;
  let artCtx: OffscreenCanvasRenderingContext2D | null = null;
  let img: ImageData | null = null;

  const render = (id: number, size: [number, number], scale: number, state: Parameters<typeof renderStackFrame>[2], seq: number) => {
    if (!canvas || !ctx) return;
    const t0 = performance.now();
    const [aw, ah] = size;
    if (!stage || stage.aw !== aw || stage.ah !== ah) {
      stage = createStage(aw, ah);
      art = new OffscreenCanvas(aw, ah);
      artCtx = art.getContext("2d");
      img = new ImageData(new Uint8ClampedArray(stage.buf32.buffer as ArrayBuffer), aw, ah); // zero-copy view
    }
    if (canvas.width !== aw * scale) canvas.width = aw * scale;
    if (canvas.height !== ah * scale) canvas.height = ah * scale;
    const shading = opts.shading ? SHADING_PRESETS[opts.shading] : undefined;
    renderStackFrame(stage, volumes.get(id) ?? null, state, { ...opts, shading });
    if (opts.glow) applyBloom(stage, typeof opts.glow === "object" ? opts.glow : {});
    if (artCtx && img && art) {
      artCtx.putImageData(img, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(art, 0, 0, aw, ah, 0, 0, canvas.width, canvas.height);
    }
    post({ type: "rendered", seq, ms: performance.now() - t0 });
  };

  return {
    get stage() { return stage; },
    handle(msg) {
      try {
        switch (msg.type) {
          case "init":
            canvas = msg.canvas;
            ctx = canvas.getContext("2d");
            opts = msg.opts;
            post({ type: "ready" });
            break;
          case "volume":
            volumes.set(msg.id, attachLazyVolumeViews({
              ...msg.vol,
              _celLut: null, _celAmb: Number.NaN, _celEmi: Number.NaN,
              _lazyOcc: null, _lazyRgb: null, _lazyNorm: null, _lazyMat: null, _lazyEmi: null, _lazySurf: null,
            }));
            break;
          case "drop":
            volumes.delete(msg.id);
            break;
          case "opts":
            opts = msg.opts;
            break;
          case "frame":
            render(msg.id, msg.size, msg.scale, msg.state, msg.seq);
            break;
        }
      } catch (e) {
        post({ type: "error", message: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}

// When loaded as a worker, wire the runtime to the worker's message channel.
declare const WorkerGlobalScope: unknown;
const g = globalThis as unknown as { postMessage?: (m: unknown) => void; addEventListener?: (t: string, f: (e: MessageEvent) => void) => void };
if (typeof WorkerGlobalScope !== "undefined" && typeof g.postMessage === "function" && g.addEventListener) {
  const rt = createWorkerRuntime((m) => g.postMessage!(m));
  g.addEventListener("message", (e: MessageEvent) => rt.handle(e.data as ToWorker));
}
