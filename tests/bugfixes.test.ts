// Regression tests for Phase 1 bug fixes. Each case fails on v0.1.1.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSpriteStack, createStage, drawProjectedShadow, drawVolumeInverse, makeLight, rotZXY } from "../src/index.js";
import type { Stage, Volume } from "../src/index.js";
import { bakeSpanSprite, blitCachedSprite, createTurntableCache } from "../src/cache.js";
import { bakeShadowPoints, createScene, MAX_SCENE_ENTITIES } from "../src/scene.js";
import { makeCar, makeCrate, makeHull, makeTower } from "./fixtures.js";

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

  for (const withLive of [false, true]) {
    it(`lazy cached picking agrees with the visible pixels (${withLive ? "with" : "without"} live entities)`, () => {
      const crate = makeCrate(), tower = makeTower();
      const caches = new Map([[crate, cacheFor(crate)], [tower, cacheFor(tower)]]);
      const s = createScene(160, 120, { background: 0 });
      const placed: Array<{ id: string; vol: Volume; x: number; y: number; z: number; yaw: number }> = [];
      for (let i = 0; i < 14; i++) {
        const vol = i % 3 === 0 ? tower : crate;
        const p = { id: "c" + i, vol, x: ((i * 23) % 120) - 60 + (i % 2) * 0.4, y: ((i * 17) % 80) - 40, z: i === 5 ? 6 : 0, yaw: i * 0.9 };
        placed.push(p);
        s.add({ id: p.id, volume: vol, cache: caches.get(vol), x: p.x, y: p.y, z: p.z, yaw: p.yaw });
      }
      if (withLive) { s.add({ id: "live1", volume: makeCar(), x: -10, y: 4, yaw: 0.4 }); s.add({ id: "live2", volume: crate, x: 30, y: -8, yaw: 2 }); }
      const q = s.render();
      const st = s.stage;
      let checked = 0, unique = 0;
      for (let y = 0; y < st.ah; y++) for (let x = 0; x < st.aw; x++) {
        const i = y * st.aw + x;
        const hit = s.pick(x, y);
        if (st.idBuf[i] !== 0) { expect(hit?.id.startsWith("live")).toBe(true); continue; }
        // Which cached sprites have a solid pixel here with exactly the visible colour?
        const cands = placed.filter((p) => {
          const sp = caches.get(p.vol)!.get(p.yaw);
          const cx = Math.round(q.originX + p.x), cy = Math.round(q.originY + p.y * 0.68 - p.z);
          const dx = x - cx, dy = y - cy;
          let off = 0;
          for (let r = 0; r < sp.runCount; r++) {
            const len = sp.runs[r * 3 + 2];
            if (sp.runs[r * 3] === dy && dx >= sp.runs[r * 3 + 1] && dx < sp.runs[r * 3 + 1] + len) {
              const k = off + dx - sp.runs[r * 3 + 1];
              return (sp.flags![k] & 1) === 1 && sp.px[k] === st.buf32[i];
            }
            off += len;
          }
          return false;
        }).map((p) => p.id);
        if (hit) { checked++; expect(cands).toContain(hit.id); }
        if (cands.length === 1) { unique++; expect(hit?.id).toBe(cands[0]); }
      }
      expect(checked).toBeGreaterThan(400);
      expect(unique).toBeGreaterThan(300);
    });
  }

  it("lazy picking: off-stage queries, depth written by hooks, and resize() never return hidden cached entities", () => {
    const crate = makeCrate();
    const cache = cacheFor(crate);
    const s = createScene(64, 48, { background: 0 });
    s.add({ id: "edge", volume: crate, cache, x: -30, y: 0 }); // sprite hangs off the left edge
    s.render();
    for (let y = 0; y < 48; y++) { expect(s.pick(-1, y)).toBeNull(); expect(s.pick(-3, y)).toBeNull(); }
    expect(s.pick(1, 24) ?? s.pick(2, 24) ?? s.pick(0, 26)).not.toBeNull();
    // A live entity forces depth-tested blits; a hook then stamps near depth (id 0) over a stripe.
    s.add({ id: "live", volume: crate, x: 20, y: 0 });
    s.add({ id: "mid", volume: crate, cache, x: 0, y: 0 });
    let stripeHits = 0, visibleHits = 0;
    // An fx/terrain hook stamps near depth (id 0) over a stripe before entities are drawn.
    s.render({ onBeforeEntities: (st) => { for (let y = 20; y < 26; y++) for (let x = 24; x < 40; x++) { st.zBuf[y * 64 + x] = 1e6; st.buf32[y * 64 + x] = 0xff00ff00; } } });
    for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
      const hit = s.pick(x, y);
      if (x >= 24 && x < 40 && y >= 20 && y < 26) { if (hit) stripeHits++; }
      else if (hit?.id === "mid") visibleHits++;
    }
    expect(stripeHits).toBe(0);
    expect(visibleHits).toBeGreaterThan(10);
    s.resize(80, 60);
    for (let y = 0; y < 60; y++) for (let x = 0; x < 80; x++) expect(s.pick(x, y)).toBeNull();
  });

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

  it("baked shadow points reproduce drawProjectedShadow exactly at integer anchors", () => {
    const cases: Array<[Volume, Record<string, number>, Record<string, unknown>]> = [
      [makeCar(), { yaw: 0.8 }, {}],
      [makeTower(), { yaw: 2.1, swayX: 2.5, swayY: -1 }, { shiftX: 0.6, shiftY: 0.1 }],
      [makeHull(), { yaw: 4 }, { squash: 0.5 }],
      [makeCar(), { yaw: 1.3, sliceSpread: 2 }, { stride: 1 }],
    ];
    for (const [vol, pose, opt] of cases) {
      const M = rotZXY(pose.yaw, 0, 0);
      const inst = { vol, M, bx: -vol.pivot[0], by: -vol.pivot[1], bz: 0, swayX: pose.swayX, swayY: pose.swayY, sliceSpread: pose.sliceSpread, spreadZ0: 4 };
      const live = createStage(120, 120), baked = createStage(120, 120);
      live.clear(0); baked.clear(0);
      drawProjectedShadow(live, [inst], { originX: 60, originY: 69, ...opt });
      drawProjectedShadow(baked, [], { originX: 0, originY: 0, ...opt, baked: [{ x: 60, y: 69, points: bakeShadowPoints(inst, opt) }] });
      expect(count(live, (i) => live.shBuf[i] !== 0)).toBeGreaterThan(30);
      expect(Array.from(baked.shBuf)).toEqual(Array.from(live.shBuf));
      expect(Array.from(baked.buf32)).toEqual(Array.from(live.buf32));
    }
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
    ctrl.update({ pauseOffscreen: false });
    ctrl.update({ pauseOffscreen: true });
    expect(observers.length).toBe(2); // no observer is created after destroy()
  });
});

describe("shadows on dark backgrounds", () => {
  it("are darker than a dark opaque background; light and transparent backgrounds keep the 0.1.x colours", async () => {
    const { darkBackgroundShadows } = await import("../src/math.js");
    const { resolveShadow } = await import("../src/controller.js");
    const { packRgba, unpackRgba } = await import("../src/index.js");
    const night = packRgba(20, 22, 34);
    const [near, far] = darkBackgroundShadows(night)!;
    const lum = (c: number) => { const [r, g, b] = unpackRgba(c); return 0.299 * r + 0.587 * g + 0.114 * b; };
    expect(lum(near)).toBeLessThan(lum(far));
    expect(lum(far)).toBeLessThan(lum(night));
    expect(resolveShadow(true, night, 0, 0, 0.68)!.nearCol).toBe(near);
    expect(darkBackgroundShadows(packRgba(244, 242, 236))).toBeNull();
    expect(darkBackgroundShadows(0)).toBeNull();
    expect(resolveShadow(true, packRgba(244, 242, 236), 0, 0, 0.68)!.nearCol).toBe(packRgba(196, 202, 212));
  });

  it("scene shadowColors overrides the defaults (and restores the 0.1.x look on dark backgrounds)", async () => {
    const { createScene } = await import("../src/scene.js");
    const { packRgba } = await import("../src/index.js");
    const night = packRgba(20, 22, 34);
    const render = (shadowColors?: [number, number]) => {
      const scene = createScene(64, 64, { background: night, ...(shadowColors ? { shadowColors } : {}) });
      scene.add({ id: "car", volume: makeCar(), x: 0, y: 0 });
      scene.render();
      return new Set(Array.from(scene.stage.buf32));
    };
    const legacy = [packRgba(204, 210, 218), packRgba(228, 232, 238)] as [number, number];
    expect(render().has(legacy[0])).toBe(false);
    expect(render(legacy).has(legacy[0])).toBe(true);
  });
});
