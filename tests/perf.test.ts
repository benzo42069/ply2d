import { describe, expect, it } from "vitest";
import { createRelightableCache, blitCachedSprite } from "../src/cache.js";
import { SHADING_PRESETS, computeAO } from "../src/shading.js";
import { applyOutlines, createStage, drawVolumeInverse, makeLight, rotZXY } from "../src/index.js";
import type { Light, Volume } from "../src/index.js";
import { makeCar, makeHouse, makeTower } from "./fixtures.js";

/** Live render with the same framing the relightable cache uses. */
function live(vol: Volume, yaw: number, light: Light, size: number, ax: number, ay: number) {
  const st = createStage(size, size);
  st.clear(0);
  const M = rotZXY(yaw, 0, 0);
  const [px, py, pz] = vol.pivot;
  drawVolumeInverse(st, vol, { M, partId: 1, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -pz }, { originX: ax, originY: ay, light });
  applyOutlines(st);
  return st;
}

describe("createRelightableCache", () => {
  it("matches live renders for several lights and shading models without re-baking", () => {
    for (const vol of [makeCar(), makeTower(), makeHouse()]) {
      const size = 72, ax = 36, ay = Math.round(36 + vol.h * 0.3);
      const cache = createRelightableCache(vol, { steps: 16, size, anchorX: ax, anchorY: ay });
      const lights = [makeLight(), makeLight([0.6, 0.2, 0.7]), makeLight([-0.2, 0.8, 0.4], 0.68, { ambient: 0.85, shading: SHADING_PRESETS.dusk })];
      for (const light of lights) {
        cache.setLight(light);
        for (const k of [0, 3, 9]) {
          const yaw = cache.quantize!(k * (Math.PI * 2 / 16));
          const ref = live(vol, yaw, light, size, ax, ay);
          const st = createStage(size, size);
          st.clear(0);
          blitCachedSprite(st, cache.get(yaw), ax, ay, 0, { ignoreZ: true });
          let solid = 0, same = 0;
          for (let i = 0; i < ref.buf32.length; i++) {
            if (!ref.buf32[i] && !st.buf32[i]) continue;
            solid++;
            if (ref.buf32[i] === st.buf32[i]) same++;
          }
          expect(solid).toBeGreaterThan(100);
          expect(same / solid, `${vol.name} k=${k}`).toBeGreaterThan(0.999);
        }
      }
      expect(cache.stats().misses).toBe(3); // three angles baked once, re-shaded for every light
    }
  });
});

import { createWorkerSpriteStack } from "../src/worker.js";
import { createWorkerRuntime } from "../src/worker-runtime.js";
import { createSpriteStack, createVolume } from "../src/index.js";
import { editVolume } from "../src/edit.js";
import { vi } from "vitest";

describe("createWorkerSpriteStack (ply2d/worker)", () => {
  it("renders in the worker runtime exactly what the main-thread controller renders, and resends edited volumes", () => {
    const ctx2d = { clearRect() {}, drawImage() {}, putImageData() {}, imageSmoothingEnabled: true };
    class FakeOffscreen { width = 0; height = 0; constructor(w = 0, h = 0) { this.width = w; this.height = h; } getContext() { return ctx2d; } }
    class FakeImageData { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen);
    vi.stubGlobal("ImageData", FakeImageData);
    try {
      const posted: string[] = [];
      let runtime: ReturnType<typeof createWorkerRuntime> | null = null;
      const listeners: Array<(e: { data: unknown }) => void> = [];
      const fakeWorker = {
        postMessage(m: { type: string }) {
          posted.push(m.type);
          // structuredClone like a real worker boundary (OffscreenCanvas stub is passed through).
          const msg = m.type === "init" ? m : structuredClone(m);
          runtime!.handle(msg as Parameters<typeof runtime.handle>[0]);
        },
        addEventListener(type: string, f: (e: { data: unknown }) => void) { if (type === "message") listeners.push(f); },
        terminate: vi.fn(),
      };
      runtime = createWorkerRuntime((m) => listeners.forEach((f) => f({ data: structuredClone(m) })));
      const canvas = document.createElement("canvas") as HTMLCanvasElement & { transferControlToOffscreen: () => unknown };
      canvas.transferControlToOffscreen = () => new FakeOffscreen();
      const car = makeCar();
      const opts = { volume: car, yaw: 1.1, pitch: 0.2, spread: 1.4, background: "#202030", shadow: { dither: true }, outline: "#101018", pauseOffscreen: false } as const;
      const stack = createWorkerSpriteStack(canvas, { ...opts, worker: fakeWorker as unknown as Worker, shading: "warm" });
      expect(stack.inWorker).toBe(true);
      const main = createSpriteStack(document.createElement("canvas"), { ...opts, shading: SHADING_PRESETS.warm });
      expect(Array.from(runtime.stage!.buf32)).toEqual(Array.from(main.stage.buf32));
      // pose changes flow through
      stack.setPose({ yaw: 2.5 });
      main.setPose({ yaw: 2.5 });
      expect(Array.from(runtime.stage!.buf32)).toEqual(Array.from(main.stage.buf32));
      // volume sent once; an edit (version bump) resends it
      expect(posted.filter((t) => t === "volume").length).toBe(1);
      const ed = editVolume(car); ed.carveSphere(8, 12, 5, 3); ed.commit();
      stack.render(); main.render();
      expect(posted.filter((t) => t === "volume").length).toBe(2);
      expect(Array.from(runtime.stage!.buf32)).toEqual(Array.from(main.stage.buf32));
      // re-baking AO (no version bump) resends it too
      computeAO(car, { strength: 0.8 });
      stack.render(); main.render();
      expect(posted.filter((t) => t === "volume").length).toBe(3);
      expect(Array.from(runtime.stage!.buf32)).toEqual(Array.from(main.stage.buf32));
      stack.destroy();
      expect(fakeWorker.terminate).toHaveBeenCalled();
      main.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps at most one frame in flight and sends only the newest state when the worker catches up", () => {
    class FakeOffscreen { width = 0; height = 0; getContext() { return null; } }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen);
    try {
      const frames: Array<{ seq: number; state: { yaw: number } }> = [];
      let reply: ((e: { data: unknown }) => void) | null = null;
      const slowWorker = {
        postMessage(m: { type: string; seq: number; state: { yaw: number } }) { if (m.type === "frame") frames.push(m); },
        addEventListener(type: string, f: (e: { data: unknown }) => void) { if (type === "message") reply = f; },
        terminate() {},
      };
      const canvas = document.createElement("canvas") as HTMLCanvasElement & { transferControlToOffscreen: () => unknown };
      canvas.transferControlToOffscreen = () => new FakeOffscreen();
      const stack = createWorkerSpriteStack(canvas, { volume: makeCar(), worker: slowWorker as unknown as Worker, pauseOffscreen: false });
      for (let i = 1; i <= 50; i++) stack.setPose({ yaw: i * 0.1 }); // worker busy: nothing more is sent
      expect(frames.length).toBe(1);
      reply!({ data: { type: "rendered", seq: frames[0].seq, ms: 50 } });
      expect(frames.length).toBe(2);
      expect(frames[1].state.yaw).toBeCloseTo(5); // the newest pose, not the 49 stale ones
      stack.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("drops worker-side volumes beyond the LRU cap", () => {
    class FakeOffscreen { width = 0; height = 0; getContext() { return null; } }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreen);
    try {
      const sent: Array<{ type: string; id?: number; seq?: number }> = [];
      let reply: ((e: { data: unknown }) => void) | null = null;
      const w = {
        postMessage(m: { type: string; id?: number; seq?: number }) { sent.push(m); if (m.type === "frame") queueMicrotask(() => reply!({ data: { type: "rendered", seq: m.seq, ms: 0 } })); },
        addEventListener(type: string, f: (e: { data: unknown }) => void) { if (type === "message") reply = f; },
        terminate() {},
      };
      const canvas = document.createElement("canvas") as HTMLCanvasElement & { transferControlToOffscreen: () => unknown };
      canvas.transferControlToOffscreen = () => new FakeOffscreen();
      const tiny = () => createVolume(2, 2, 2).set(0, 0, 0, [9, 9, 9]).build();
      const stack = createWorkerSpriteStack(canvas, { volume: tiny(), worker: w as unknown as Worker, pauseOffscreen: false });
      for (let i = 0; i < 1100; i++) stack.setVolume(tiny());
      const uploads = sent.filter((m) => m.type === "volume").length;
      const drops = sent.filter((m) => m.type === "drop").length;
      expect(uploads).toBe(1101);
      expect(uploads - drops).toBeLessThanOrEqual(1024);
      stack.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to the main thread when workers are unavailable", () => {
    const stack = createWorkerSpriteStack(document.createElement("canvas"), { volume: makeCar(), pauseOffscreen: false });
    expect(stack.inWorker).toBe(false);
    expect(() => stack.update({ yaw: 1, glow: true })).not.toThrow();
    stack.destroy();
  });
});
