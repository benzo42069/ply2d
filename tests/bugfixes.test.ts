// Regression tests for Phase 1 bug fixes. Each case fails on v0.1.1.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpriteStack, createStage, drawVolumeInverse, makeLight, rotZXY } from "../src/index.js";
import type { Stage, Volume } from "../src/index.js";
import { bakeSpanSprite, blitCachedSprite, createTurntableCache } from "../src/cache.js";
import { createScene, MAX_SCENE_ENTITIES } from "../src/scene.js";
import { makeCrate, makeTower } from "./fixtures.js";

function cacheFor(vol: Volume, steps = 36) {
  const light = makeLight(undefined, 0.68);
  return createTurntableCache((st, a, ax, ay) => {
    const M = rotZXY(a, 0, 0);
    const [px, py, pz] = vol.pivot;
    drawVolumeInverse(st, vol, {
      M, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -(M[6] * px + M[7] * py + M[8] * pz),
    }, { originX: ax, originY: ay, light });
  }, { size: 64, steps });
}
const count = (st: Stage, f: (i: number) => boolean) => { let n = 0; for (let i = 0; i < st.aw * st.ah; i++) if (f(i)) n++; return n; };

describe("Phase 1 bug fixes", () => {
  it("cached scene entities cast the same ground shadow as live ones", () => {
    const crate = makeCrate();
    const cache = cacheFor(crate);
    const yaw = cache.quantize!(0.7); // on a cache step so live and cached poses match exactly
    const shadowOf = (cached: boolean) => {
      const s = createScene(96, 96, { background: 0 });
      s.add({ id: "a", volume: crate, cache: cached ? cache : undefined, yaw });
      s.render();
      return Array.from(s.stage.shBuf);
    };
    const live = shadowOf(false), cached = shadowOf(true);
    expect(live.filter(Boolean).length).toBeGreaterThan(20);
    expect(cached).toEqual(live);
  });

  it("cached entities without a volume, or with shadow:false, cast no shadow", () => {
    const crate = makeCrate();
    const cache = cacheFor(crate);
    const s = createScene(96, 96, { background: 0 });
    s.add({ id: "a", cache, x: -20 });
    s.add({ id: "b", volume: crate, cache, x: 20, shadow: false });
    s.render();
    expect(count(s.stage, (i) => s.stage.shBuf[i] !== 0)).toBe(0);
  });

  for (const withLive of [false, true]) {
    it(`cached entities are pickable (${withLive ? "depth" : "ignoreZ"} blit path), outline ink is not`, () => {
      const crate = makeCrate();
      const s = createScene(128, 96, { background: 0 });
      const ent = s.add({ id: "crate", volume: crate, cache: cacheFor(crate), x: 30 });
      if (withLive) s.add({ id: "live", volume: crate, x: -30 });
      s.render();
      let hits = 0, inkHits = 0;
      const ink = 0xff201a16; // default outline packRgba(22,26,32)
      for (let y = 0; y < 96; y++) for (let x = 64; x < 128; x++) {
        const hit = s.pick(x, y);
        if (hit) { hits++; expect(hit).toBe(ent); if (s.stage.buf32[y * 128 + x] === ink) inkHits++; }
      }
      expect(hits).toBeGreaterThan(50);
      expect(inkHits).toBe(0);
    });
  }

  it("blitCachedSprite restores baked emissive flags and defaults to legacy id 0", () => {
    const tower = makeTower();
    const st = createStage(64, 64);
    st.clear(0);
    const M = rotZXY(0.4, 0, 0);
    drawVolumeInverse(st, tower, { M, bx: -4, by: -4, bz: 0 }, { originX: 32, originY: 48, light: makeLight() });
    st._dirtyAll = true;
    const sp = bakeSpanSprite(st, 32, 48, 0);
    expect(sp.hasEmissive).toBe(true);
    const dst = createStage(64, 64);
    dst.clear(0);
    blitCachedSprite(dst, sp, 32, 48, 0);
    expect(count(dst, (i) => dst.emiBuf[i] !== 0)).toBe(count(st, (i) => st.emiBuf[i] !== 0));
    expect(count(dst, (i) => dst.idBuf[i] !== 0)).toBe(0);
    expect(Array.from(dst.buf32)).toEqual(Array.from(st.buf32));
  });

  it(`scene throws a clear RangeError beyond ${MAX_SCENE_ENTITIES} entities instead of reusing pick IDs`, () => {
    const s = createScene(16, 16);
    for (let i = 0; i < MAX_SCENE_ENTITIES; i++) s.add({ id: "e" + i });
    expect(new Set(s.list().map((e) => e.pickId)).size).toBe(MAX_SCENE_ENTITIES);
    expect(() => s.add({ id: "overflow" })).toThrow(RangeError);
    s.remove("e7");
    const again = s.add({ id: "reuse" });
    expect(again.pickId).toBe(8);
    expect(new Set(s.list().map((e) => e.pickId)).size).toBe(MAX_SCENE_ENTITIES);
  });
});

describe("controller fixes", () => {
  let queue: FrameRequestCallback[] = [];
  const flush = (n = 3) => { for (let k = 0; k < n; k++) { const q = queue; queue = []; q.forEach((cb) => cb(16 * (k + 1))); } };
  afterEach(() => { vi.unstubAllGlobals(); queue = []; });

  it("R key resets pose and reports it; reset() resets silently; pauseOffscreen can be toggled", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { queue.push(cb); return queue.length; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const observers: Array<{ disconnected: boolean }> = [];
    vi.stubGlobal("IntersectionObserver", class { disconnected = false; constructor() { observers.push(this); } observe() {} disconnect() { this.disconnected = true; } });
    const onPoseChange = vi.fn();
    const canvas = document.createElement("canvas");
    const ctrl = createSpriteStack(canvas, { volume: makeCrate(), yaw: 0.3, interactive: true, onPoseChange });
    expect(observers.length).toBe(1);
    ctrl.setPose({ yaw: 2 });
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
    flush();
    expect(ctrl.getPose().yaw).toBeCloseTo(0.3);
    expect(onPoseChange).toHaveBeenLastCalledWith({ yaw: 0.3, pitch: 0, roll: 0 });
    onPoseChange.mockClear();
    ctrl.setPose({ yaw: 1 });
    ctrl.reset();
    flush();
    expect(ctrl.getPose().yaw).toBeCloseTo(0.3);
    expect(onPoseChange).not.toHaveBeenCalled();
    ctrl.update({ pauseOffscreen: false });
    expect(observers[0].disconnected).toBe(true);
    ctrl.update({ pauseOffscreen: true });
    expect(observers.length).toBe(2);
    ctrl.destroy();
    expect(observers[1].disconnected).toBe(true);
  });
});
