import { describe, expect, it, vi } from "vitest";
import { applyBloom } from "../src/post.js";
import { createSpriteStack, createStage, drawVolumeInverse, makeLight, packRgba, rotZXY, unpackRgba } from "../src/index.js";
import { createTurntableCache } from "../src/cache.js";
import { createScene } from "../src/scene.js";
import { makeCrate, makeMatteCar, makeTower, renderVolume } from "./fixtures.js";

const opaque = packRgba(30, 34, 44);

describe("applyBloom (ply2d/post)", () => {
  it("is a no-op when nothing glows", () => {
    const st = renderVolume(makeMatteCar(), { bg: opaque });
    const before = Array.from(st.buf32);
    applyBloom(st, { radius: 5, intensity: 2 });
    expect(Array.from(st.buf32)).toEqual(before);
  });

  it("brightens pixels around emissive voxels only, leaves the emissive pixels and far pixels alone", () => {
    const st = renderVolume(makeTower(), { bg: opaque, size: 64 });
    const before = Uint32Array.from(st.buf32);
    applyBloom(st, { radius: 4 });
    let brighter = 0, darker = 0;
    let ex0 = 64, ey0 = 64, ex1 = -1, ey1 = -1;
    for (let i = 0; i < before.length; i++) {
      if (st.emiBuf[i]) { expect(st.buf32[i]).toBe(before[i]); const x = i % 64, y = (i / 64) | 0; ex0 = Math.min(ex0, x); ex1 = Math.max(ex1, x); ey0 = Math.min(ey0, y); ey1 = Math.max(ey1, y); continue; }
      const [r0, g0, b0] = unpackRgba(before[i]), [r1, g1, b1] = unpackRgba(st.buf32[i]);
      if (r1 + g1 + b1 > r0 + g0 + b0) brighter++;
      if (r1 < r0 || g1 < g0 || b1 < b0) darker++;
    }
    expect(brighter).toBeGreaterThan(30);
    expect(darker).toBe(0);
    // far from the beacon (bottom rows) nothing changes
    for (let y = 56; y < 64; y++) for (let x = 0; x < 64; x++) expect(st.buf32[y * 64 + x]).toBe(before[y * 64 + x]);
    expect(ex1).toBeGreaterThan(ex0);
  });

  it("posterizes into dithered levels, supports tint, threshold, and transparent backgrounds", () => {
    const smooth = renderVolume(makeTower(), { bg: opaque, size: 64 });
    const stepped = renderVolume(makeTower(), { bg: opaque, size: 64 });
    applyBloom(smooth, { radius: 4 });
    applyBloom(stepped, { radius: 4, levels: 3 });
    expect(Array.from(stepped.buf32)).not.toEqual(Array.from(smooth.buf32));
    const distinct = (st: typeof smooth) => new Set(Array.from(st.buf32).filter((c, i) => !st.emiBuf[i] && c !== opaque)).size;
    expect(distinct(stepped)).toBeLessThan(distinct(smooth));

    const tinted = renderVolume(makeTower(), { bg: opaque, size: 64 });
    const pre = Uint32Array.from(tinted.buf32);
    applyBloom(tinted, { radius: 4, tint: "#00ffff" });
    let changed = 0;
    for (let i = 0; i < pre.length; i++) {
      if (tinted.buf32[i] !== pre[i]) changed++;
      expect(unpackRgba(tinted.buf32[i])[0]).toBe(unpackRgba(pre[i])[0]); // cyan tint never adds red
    }
    expect(changed).toBeGreaterThan(20);

    // Threshold: a bright non-emissive pixel glows.
    const st = createStage(32, 32);
    st.clear(opaque);
    st.setPixel(16, 16, packRgba(255, 255, 255), 1, 128);
    const ref = Array.from(st.buf32);
    applyBloom(st, { radius: 3 });
    expect(Array.from(st.buf32)).toEqual(ref);
    applyBloom(st, { radius: 3, threshold: 240 });
    expect(st.buf32[16 * 32 + 18]).not.toBe(opaque);

    // Transparent background: glow becomes partial coverage.
    const tr = renderVolume(makeTower(), { size: 64 });
    const before = Uint32Array.from(tr.buf32);
    applyBloom(tr, { radius: 4 });
    let covered = 0;
    for (let i = 0; i < before.length; i++) if ((before[i] >>> 24) === 0 && (tr.buf32[i] >>> 24) > 0) covered++;
    expect(covered).toBeGreaterThan(20);
  });

  it("sparse (kernel splat) and dense (box blur) modes give the same image", () => {
    for (const o of [{ radius: 3 }, { radius: 6, passes: 3 }, { radius: 4, levels: 3 }]) {
      const a = renderVolume(makeTower(), { bg: opaque, size: 64 }), b = renderVolume(makeTower(), { bg: opaque, size: 64 });
      applyBloom(a, { ...o, mode: "sparse" });
      applyBloom(b, { ...o, mode: "dense" });
      let maxDiff = 0;
      for (let i = 0; i < a.buf32.length; i++) {
        const ca = unpackRgba(a.buf32[i]), cb = unpackRgba(b.buf32[i]);
        for (let c = 0; c < 4; c++) maxDiff = Math.max(maxDiff, Math.abs(ca[c] - cb[c]));
      }
      expect(maxDiff, JSON.stringify(o)).toBeLessThanOrEqual(1); // float summation order only
    }
  });

  it("sparse and dense agree at stage edges and corners too", () => {
    const stageWith = (pts: Array<[number, number]>) => {
      const st = createStage(40, 30);
      st.clear(opaque);
      for (const [x, y] of pts) st.setPixel(x, y, packRgba(255, 200, 120), 1, 128, 1);
      return st;
    };
    for (const pts of [[[0, 15]], [[0, 0]], [[39, 29], [38, 29]], [[1, 1], [20, 0]]] as Array<Array<[number, number]>>) {
      for (const o of [{ radius: 3 }, { radius: 8, passes: 4 }]) {
        const a = stageWith(pts), b = stageWith(pts);
        applyBloom(a, { ...o, mode: "sparse" });
        applyBloom(b, { ...o, mode: "dense" });
        let maxDiff = 0;
        for (let i = 0; i < a.buf32.length; i++) {
          const ca = unpackRgba(a.buf32[i]), cb = unpackRgba(b.buf32[i]);
          for (let c = 0; c < 4; c++) maxDiff = Math.max(maxDiff, Math.abs(ca[c] - cb[c]));
        }
        expect(maxDiff, JSON.stringify({ pts, o })).toBeLessThanOrEqual(1);
      }
    }
  });

  it("translucent backgrounds blend continuously with opaque ones; bad radius values are clamped", () => {
    const at = (alpha: number) => {
      const st = createStage(16, 16);
      st.clear(packRgba(40, 40, 200, alpha));
      st.setPixel(8, 8, packRgba(255, 200, 120), 1, 128, 1);
      applyBloom(st, { radius: 3 });
      return unpackRgba(st.buf32[8 * 16 + 10]);
    };
    const a255 = at(255), a254 = at(254);
    for (let c = 0; c < 3; c++) expect(Math.abs(a255[c] - a254[c])).toBeLessThanOrEqual(2);
    for (const radius of [Infinity, NaN, -5, 1e9]) {
      const st = createStage(16, 16);
      st.clear(opaque);
      st.setPixel(8, 8, packRgba(255, 200, 120), 1, 128, 1);
      expect(() => applyBloom(st, { radius })).not.toThrow();
    }
  });

  it("cached sprites in scenes never inherit stale emissive flags from sprites drawn earlier", () => {
    const tower = makeTower(), crate = makeCrate();
    const light = makeLight();
    const cacheOf = (v: typeof tower) => createTurntableCache((st, a, ax, ay) => {
      const M = rotZXY(a, 0, 0);
      const [px, py] = v.pivot;
      drawVolumeInverse(st, v, { M, bx: -(M[0] * px + M[1] * py), by: -(M[3] * px + M[4] * py), bz: 0 }, { originX: ax, originY: ay, light });
    }, { size: 56, steps: 8 });
    const s = createScene(64, 64, { background: opaque, shadows: false });
    s.add({ id: "t", cache: cacheOf(tower), x: 0, y: -6 });
    // the crate is drawn later (nearer) right on top of the tower's beacon
    s.add({ id: "c", cache: cacheOf(crate), x: 0, y: 4, z: 16 });
    s.render();
    const st = s.stage;
    let overlapEmissive = 0;
    for (let i = 0; i < st.buf32.length; i++) {
      // a pixel showing crate colours must not be flagged emissive
      const [r, g, b] = unpackRgba(st.buf32[i]);
      if (st.emiBuf[i] && r > 100 && g > 60 && g < 140 && b < 90) overlapEmissive++;
    }
    expect(overlapEmissive).toBe(0);
  });

  it("controller and scene postProcess hooks run; cached emissive sprites glow in scenes", () => {
    const hook = vi.fn();
    const ctrl = createSpriteStack(document.createElement("canvas"), { volume: makeTower(), postProcess: hook, pauseOffscreen: false });
    expect(hook).toHaveBeenCalledWith(ctrl.stage, expect.objectContaining({ originX: expect.any(Number), squash: 0.68, sinE: expect.any(Number) }));
    ctrl.destroy();

    const tower = makeTower();
    const light = makeLight();
    const cache = createTurntableCache((st, a, ax, ay) => {
      const M = rotZXY(a, 0, 0);
      drawVolumeInverse(st, tower, { M, bx: -3.5 * M[0] - 3.5 * M[1], by: -3.5 * M[3] - 3.5 * M[4], bz: 0 }, { originX: ax, originY: ay, light });
    }, { size: 56, steps: 16 });
    const run = (post?: (s: import("../src/index.js").Stage) => void) => {
      const s = createScene(96, 80, { background: opaque, postProcess: post });
      s.add({ id: "t", volume: tower, cache, yaw: 0.5 });
      s.add({ id: "c", volume: makeCrate(), x: 26, y: 10 });
      s.render();
      return Array.from(s.stage.buf32);
    };
    expect(run((st) => applyBloom(st))).not.toEqual(run());
  });
});
