// ply2d/lights, ply2d/upscale and applyGrade.
import { describe, expect, it } from "vitest";
import { createStage, createVolume, packRgba, MAT_MATTE } from "../src/index.js";
import { renderStackFrame } from "../src/controller.js";
import { applyLighting, enableGBuffer, disableGBuffer, unprojectPixel, writeSurface } from "../src/lights.js";
import { upscale, createUpscaler } from "../src/upscale.js";
import { applyGrade, GRADE_PRESETS } from "../src/post.js";
import { makeCar, makeCrate, makeTower, renderVolume, viewFor } from "./fixtures.js";

const lum = (c: number) => (c & 255) + ((c >>> 8) & 255) + ((c >>> 16) & 255);
const sumLum = (b: Uint32Array) => { let s = 0; for (const c of b) s += lum(c); return s; };

describe("G-buffer (ply2d/lights)", () => {
  it("does not change the drawn colours, depth or ids", () => {
    for (const vol of [makeCar(), makeCrate(), makeTower()]) {
      for (const yaw of [0.3, 2.1]) {
        const a = renderVolume(vol, { yaw });
        const b = renderVolume(vol, { yaw, gbuffer: true });
        expect(Array.from(b.buf32)).toEqual(Array.from(a.buf32));
        expect(Array.from(b.zBuf)).toEqual(Array.from(a.zBuf));
        expect(Array.from(b.idBuf)).toEqual(Array.from(a.idBuf));
      }
    }
  });

  it("records world normals, albedo and ids for drawn voxels; emissive voxels stay unlit", () => {
    const vol = createVolume(6, 6, 4).fillBox(0, 0, 0, 5, 5, 3, [200, 100, 50]).set(2, 2, 3, [255, 255, 0], MAT_MATTE, true).build({ normals: true });
    const st = renderVolume(vol, { gbuffer: true, yaw: 0, outline: false, shadow: false });
    const gb = st.gbuf!;
    let tops = 0, emissive = 0, recorded = 0;
    for (let i = 0; i < st.aw * st.ah; i++) {
      if (!st.idBuf[i]) continue;
      expect(gb.id[i]).toBe(st.idBuf[i]);
      if (st.emiBuf[i]) { emissive++; expect(gb.albedo[i]).toBe(0); continue; }
      recorded++;
      expect(gb.albedo[i]).toBe(packRgba(200, 100, 50));
      const n = [gb.normal[i * 3], gb.normal[i * 3 + 1], gb.normal[i * 3 + 2]];
      expect(Math.abs(Math.hypot(n[0], n[1], n[2]) - 127)).toBeLessThan(3);
      if (n[2] > 100) tops++;
    }
    expect(recorded).toBeGreaterThan(20);
    expect(emissive).toBeGreaterThan(0);
    expect(tops).toBeGreaterThan(5); // the top face points up
    disableGBuffer(st);
    expect(st.gbuf).toBeNull();
  });

  it("unprojectPixel inverts the projection", () => {
    const vol = makeCar();
    const v = viewFor(vol);
    for (const [x, y, z] of [[3, -4, 2], [-10, 7, 0.5], [0, 0, 9]]) {
      const sx = v.originX + x, sy = v.originY + y * v.squash - z * v.lift, d = y * v.cosE + z * v.sinE;
      const p = unprojectPixel(v, sx, sy, d);
      expect(p[0]).toBeCloseTo(x, 6); expect(p[1]).toBeCloseTo(y, 6); expect(p[2]).toBeCloseTo(z, 6);
    }
    expect(unprojectPixel(v, v.originX + 2, v.originY + 5, -1e9)).toEqual([2, 5 / v.squash, 0]);
  });
});

describe("applyLighting", () => {
  const vol = makeCrate();
  const view = viewFor(vol);

  it("adds coloured light near the light, nothing beyond its radius, and clears the albedo after", () => {
    const base = renderVolume(vol, { gbuffer: true });
    const lit = renderVolume(vol, { gbuffer: true });
    applyLighting(lit, view, { lights: [{ x: 0, y: 0, z: 14, color: "#ff8000", radius: 30, intensity: 1.5 }] });
    let brighter = 0;
    for (let i = 0; i < lit.buf32.length; i++) {
      const a = base.buf32[i], b = lit.buf32[i];
      if (a === b) continue;
      brighter++;
      expect(b & 255).toBeGreaterThanOrEqual(a & 255);
      expect((b >>> 16) & 255).toBe((a >>> 16) & 255); // orange adds no blue
    }
    expect(brighter).toBeGreaterThan(30);
    expect(lit.gbuf!.albedo.every((v) => v === 0)).toBe(true);
    // a light far away changes nothing
    const far = renderVolume(vol, { gbuffer: true });
    applyLighting(far, view, { lights: [{ x: 500, y: 500, z: 10, radius: 30 }] });
    expect(Array.from(far.buf32)).toEqual(Array.from(base.buf32));
  });

  it("does nothing to surfaces it has no G-buffer data for", () => {
    const st = renderVolume(vol); // no G-buffer while drawing
    const before = Array.from(st.buf32);
    applyLighting(st, view, { lights: [{ x: 0, y: 0, z: 14, radius: 40 }] });
    expect(Array.from(st.buf32)).toEqual(before);
    expect(st.gbuf).toBeTruthy(); // enabled for the next frame
  });

  it("spot lights only light inside their cone", () => {
    const wide = renderVolume(vol, { gbuffer: true }), narrow = renderVolume(vol, { gbuffer: true }), none = renderVolume(vol, { gbuffer: true });
    const L = { x: 0, y: 0, z: 30, radius: 60, intensity: 2 };
    applyLighting(wide, view, { lights: [{ ...L, dir: [0, 0, -1], cone: 60 }] });
    applyLighting(narrow, view, { lights: [{ ...L, dir: [0, 0, -1], cone: 4 }] });
    applyLighting(none, view, { lights: [{ ...L, dir: [0, 0, 1], cone: 30 }] }); // pointing up, away
    const changed = (s: typeof wide) => s.buf32.reduce((n, c, i) => n + (c !== renderVolume(vol).buf32[i] ? 1 : 0), 0);
    expect(changed(wide)).toBeGreaterThan(changed(narrow));
    expect(changed(none)).toBe(0);
  });

  it("screen-space shadows block light behind an occluder", () => {
    // A wall between a light and the floor: the floor behind the wall stays darker with shadows on.
    const scene = createVolume(30, 30, 12).fillBox(0, 0, 0, 29, 29, 0, [180, 180, 180]).fillBox(13, 6, 1, 16, 24, 11, [120, 120, 140]).build({ normals: true });
    const v = viewFor(scene, { size: 90 });
    const on = renderVolume(scene, { size: 90, yaw: 0, gbuffer: true, shadow: false });
    const off = renderVolume(scene, { size: 90, yaw: 0, gbuffer: true, shadow: false });
    const light = { x: -10, y: 0, z: 8, radius: 60, intensity: 2 };
    applyLighting(on, v, { lights: [{ ...light, shadows: true }] });
    applyLighting(off, v, { lights: [light] });
    expect(sumLum(on.buf32)).toBeLessThan(sumLum(off.buf32));
  });

  it("ambient, fog, rim, spill and volumetric beams each change the frame; emissive pixels keep their colour under ambient and fog", () => {
    const tower = makeTower();
    const v = viewFor(tower, { size: 64 });
    const dark = packRgba(16, 18, 30);
    const ref = renderVolume(tower, { size: 64, bg: dark, gbuffer: true });
    const run = (o: Parameters<typeof applyLighting>[2]) => { const s = renderVolume(tower, { size: 64, bg: dark, gbuffer: true }); applyLighting(s, v, o); return s; };
    const amb = run({ ambient: 0.5 });
    expect(sumLum(amb.buf32)).toBeLessThan(sumLum(ref.buf32));
    for (let i = 0; i < ref.buf32.length; i++) if (ref.emiBuf[i]) expect(amb.buf32[i]).toBe(ref.buf32[i]);
    const fog = run({ fog: { color: "#c0d0ff", density: 0.7, height: 30 } });
    expect(sumLum(fog.buf32)).toBeGreaterThan(sumLum(ref.buf32));
    for (let i = 0; i < ref.buf32.length; i++) if (ref.emiBuf[i]) expect(fog.buf32[i]).toBe(ref.buf32[i]);
    expect(sumLum(run({ rim: { color: "#ffffff", intensity: 0.5, dir: [1, 0] } }).buf32)).toBeGreaterThan(sumLum(ref.buf32));
    expect(sumLum(run({ spill: { radius: 12, intensity: 2 } }).buf32)).toBeGreaterThan(sumLum(ref.buf32));
    const beam = run({ lights: [{ x: 0, y: 0, z: 22, radius: 40, dir: [1, 0.3, -0.6], cone: 18, volumetric: 1.2 }] });
    let bgLit = 0;
    for (let i = 0; i < ref.buf32.length; i++) if (!ref.idBuf[i] && beam.buf32[i] !== ref.buf32[i]) bgLit++;
    expect(bgLit).toBeGreaterThan(20); // the beam shows in the air over the background
  });

  it("bands quantise the added light and writeSurface lets custom ground receive light", () => {
    const st = createStage(40, 40);
    const gb = enableGBuffer(st);
    st.clear(packRgba(40, 40, 40));
    for (let i = 0; i < 1600; i++) writeSurface(gb, i, packRgba(100, 100, 100), 0, 0, 127, packRgba(40, 40, 40));
    const v = { originX: 20, originY: 20, squash: 0.68, lift: 1, sinE: 0.68, cosE: Math.sqrt(1 - 0.68 * 0.68) };
    applyLighting(st, v, { lights: [{ x: 0, y: 0, z: 10, radius: 25, intensity: 1 }], bands: 3 });
    const levels = new Set(Array.from(st.buf32, (c) => c & 255));
    expect(levels.size).toBeLessThanOrEqual(4); // base + 3 bands
    expect(Math.max(...levels)).toBeGreaterThan(40);
  });

  it("is deterministic", () => {
    const opts = { ambient: 0.7, lights: [{ x: 2, y: 1, z: 12, color: "#66aaff", radius: 40, shadows: true, volumetric: 0.6 }], fog: { color: "#203040", density: 0.4 }, rim: {}, spill: {} };
    const a = renderVolume(makeTower(), { size: 64, gbuffer: true }), b = renderVolume(makeTower(), { size: 64, gbuffer: true });
    const v = viewFor(makeTower(), { size: 64 });
    applyLighting(a, v, opts); applyLighting(b, v, opts);
    expect(Array.from(a.buf32)).toEqual(Array.from(b.buf32));
  });
});

describe("upscale (ply2d/upscale)", () => {
  const W = packRgba(255, 255, 255), K = packRgba(0, 0, 0);

  it("Scale2x rounds a diagonal step and keeps flat areas flat", () => {
    // 2x2: black top-left, white elsewhere
    const src = new Uint32Array([K, W, W, W]);
    const { data, width, height } = upscale(src, 2, 2, 2);
    expect([width, height]).toEqual([4, 4]);
    const flat = upscale(new Uint32Array(9).fill(W), 3, 3, 2).data;
    expect(flat.every((c) => c === W)).toBe(true);
    // Every output colour comes from the input.
    expect(data.every((c) => c === W || c === K)).toBe(true);
    // A diagonal line gets its corners filled in (more black pixels than nearest-neighbour).
    const diag = new Uint32Array([K, W, W, W, K, W, W, W, K]);
    const s = upscale(diag, 3, 3, 2).data, n = upscale(diag, 3, 3, 2, "nearest").data;
    const count = (b: Uint32Array) => b.reduce((m, c) => m + (c === K ? 1 : 0), 0);
    expect(count(s)).not.toBe(count(n));
  });

  it("Scale3x / Scale4x / nearest sizes, Scale4x = Scale2x twice, and validation", () => {
    const src = new Uint32Array(Array.from({ length: 30 }, (_, i) => ((i * 7) % 5 === 0 ? K : W)));
    expect(upscale(src, 6, 5, 3).data.length).toBe(18 * 15);
    const x4 = upscale(src, 6, 5, 4);
    const twice = upscale(upscale(src, 6, 5, 2).data, 12, 10, 2);
    expect(Array.from(x4.data)).toEqual(Array.from(twice.data));
    const nn = upscale(src, 6, 5, 3, "nearest");
    for (let y = 0; y < 15; y++) for (let x = 0; x < 18; x++) expect(nn.data[y * 18 + x]).toBe(src[((y / 3) | 0) * 6 + ((x / 3) | 0)]);
    // @ts-expect-error invalid factor
    expect(() => upscale(src, 6, 5, 5)).toThrow(RangeError);
    const up = createUpscaler({ factor: 2 });
    const r1 = up.apply(src, 6, 5), r2 = up.apply(src, 6, 5);
    expect(r1.data).toBe(r2.data); // buffer reused
  });
});

describe("applyGrade (ply2d/post)", () => {
  const frame = () => { const st = renderVolume(makeCar(), { bg: packRgba(90, 120, 160) }); return st; };

  it("is the identity with no options, greys out at saturation 0 and snaps to a palette", () => {
    const a = frame(), b = frame();
    applyGrade(b, {});
    expect(Array.from(b.buf32)).toEqual(Array.from(a.buf32));
    const g = frame(); applyGrade(g, { saturation: 0 });
    for (const c of g.buf32) { const r = c & 255, gg = (c >>> 8) & 255, bb = (c >>> 16) & 255; expect(Math.abs(r - gg)).toBeLessThanOrEqual(1); expect(Math.abs(gg - bb)).toBeLessThanOrEqual(1); }
    const p = frame(); applyGrade(p, GRADE_PRESETS.gameboy);
    const allowed = new Set([0x0f380f, 0x306230, 0x8bac0f, 0x9bbc0f].map((h) => packRgba(h >> 16, (h >> 8) & 255, h & 255) & 0xffffff));
    for (const c of p.buf32) expect(allowed.has(c & 0xffffff)).toBe(true);
  });

  it("presets change the frame and keep alpha", () => {
    for (const name of Object.keys(GRADE_PRESETS) as Array<keyof typeof GRADE_PRESETS>) {
      const a = frame(), b = frame();
      applyGrade(b, GRADE_PRESETS[name]);
      expect(Array.from(b.buf32)).not.toEqual(Array.from(a.buf32));
      for (let i = 0; i < a.buf32.length; i++) expect(b.buf32[i] >>> 24).toBe(a.buf32[i] >>> 24);
    }
  });
});

describe("controller detail", () => {
  it("renders at k x resolution with the same silhouette as detail 1", () => {
    const vol = makeCar();
    const st1 = createStage(72, 72), st2 = createStage(144, 144);
    const state = { yaw: 0.9, pitch: 0, roll: 0, spread: 1, lightDir: [-0.52, -0.4, 0.75] as [number, number, number] };
    const v1 = renderStackFrame(st1, vol, state, { shadow: false, outline: false });
    const v2 = renderStackFrame(st2, vol, state, { shadow: false, outline: false, detail: 2 });
    expect(v2.originX).toBe(72);
    expect(v1.squash).toBe(v2.squash);
    let a = 0, b = 0, both = 0;
    for (let y = 0; y < 72; y++) for (let x = 0; x < 72; x++) {
      const p = st1.idBuf[y * 72 + x] !== 0;
      const q = st2.idBuf[(y * 2) * 144 + x * 2] !== 0;
      if (p) a++; if (q) b++; if (p && q) both++;
    }
    expect(b).toBeGreaterThan(a * 0.85);
    expect(both).toBeGreaterThan(a * 0.85);
  });
});

describe("review follow-up (0.3)", () => {
  const state = { yaw: 0.7, pitch: 0, roll: 0, spread: 1, lightDir: [-0.52, -0.4, 0.75] as [number, number, number] };

  it("detail > 1 keeps the ground shadow solid (area scales with k^2)", () => {
    const vol = makeCar();
    const shadowArea = (k: number) => {
      const st = createStage(72 * k, 72 * k);
      renderStackFrame(st, vol, state, { detail: k, background: "#f4f2ec", outline: false });
      let n = 0;
      for (let i = 0; i < st.shBuf.length; i++) if (st.shBuf[i] && !st.idBuf[i]) n++;
      return n / (k * k);
    };
    const a1 = shadowArea(1);
    for (const k of [2, 3]) expect(shadowArea(k)).toBeGreaterThan(a1 * 0.8);
  });

  it("lights use world units at detail > 1 (RenderView.scale)", () => {
    const vol = makeCrate();
    const litArea = (k: number) => {
      const st = createStage(72 * k, 72 * k);
      enableGBuffer(st);
      renderStackFrame(st, vol, state, { detail: k, shadow: false, outline: false }); // records the G-buffer
      const before = Array.from(st.buf32);
      const view = renderStackFrame(st, vol, state, { detail: k, shadow: false, outline: false });
      applyLighting(st, view, { lights: [{ x: 4, y: 2, z: 10, radius: 14, intensity: 2, shadows: true }] });
      let n = 0;
      for (let i = 0; i < st.buf32.length; i++) if (st.buf32[i] !== before[i]) n++;
      return n / (k * k);
    };
    const a1 = litArea(1), a2 = litArea(2);
    expect(a1).toBeGreaterThan(10);
    expect(Math.abs(a2 - a1) / a1).toBeLessThan(0.25);
    expect(unprojectPixel({ originX: 10, originY: 10, squash: 0.68, lift: 1, sinE: 0.68, cosE: 0.73, scale: 2 }, 14, 10, -1e9)[0]).toBe(2);
  });

  it("pixels painted over after the voxels (slice-rim outlines, decals) are not lit", () => {
    const car = makeCar();
    const st = renderVolume(car, { gbuffer: true, spread: 2.2, size: 96 });
    const ref = Array.from(st.buf32);
    const rim = packRgba(16, 18, 24);
    const rims: number[] = [];
    for (let i = 0; i < st.buf32.length; i++) if (st.idBuf[i] && st.buf32[i] !== st.gbuf!.drawn[i]) rims.push(i);
    expect(rims.length).toBeGreaterThan(10); // outlines drew over recorded voxels
    applyLighting(st, viewFor(car, { size: 96, spread: 2.2 }), { lights: [{ x: 0, y: 0, z: 20, radius: 80, intensity: 2 }] });
    for (const i of rims) expect(st.buf32[i]).toBe(ref[i]);
    void rim;
  });

  it("beams are not cut off above the highest light", () => {
    const st = createStage(80, 140);
    enableGBuffer(st);
    st.clear(packRgba(0, 0, 0));
    const v = { originX: 40, originY: 110, squash: 0.68, lift: 1, sinE: 0.68, cosE: Math.sqrt(1 - 0.68 * 0.68) };
    applyLighting(st, v, { lights: [{ x: 0, y: 0, z: 40, radius: 50, dir: [0, 0, 1], cone: 20, volumetric: 2, intensity: 2 }], volumetricScale: 1 });
    let top = 999;
    for (let y = 0; y < 140; y++) for (let x = 0; x < 80; x++) if (st.buf32[y * 80 + x] !== packRgba(0, 0, 0)) { top = Math.min(top, y); }
    // apex at screen y 110 - 40 = 70; the beam reaches z = 90, i.e. screen y = 20
    expect(top).toBeLessThan(35);
  });

  it("negative or NaN inputs never corrupt colours", () => {
    const st = renderVolume(makeCrate(), { gbuffer: true, bg: packRgba(32, 32, 32) });
    const before = Array.from(st.buf32);
    applyLighting(st, viewFor(makeCrate()), { ambient: -0.2, lights: [{ x: 0, y: 0, z: 10, radius: 30, intensity: -3 }, { x: NaN, y: 0, z: 0, radius: NaN }], rim: { intensity: -1 } });
    for (let i = 0; i < st.buf32.length; i++) expect(lum(st.buf32[i])).toBeLessThanOrEqual(lum(before[i]));
  });

  it("the G-buffer survives scene and controller stage rebuilds", async () => {
    const { createScene } = await import("../src/scene.js");
    const scene = createScene(40, 30);
    enableGBuffer(scene.stage);
    scene.resize(64, 48);
    expect(scene.stage.gbuf?.albedo.length).toBe(64 * 48);
  });

  it("controller rejects an upscaler with an invalid factor", async () => {
    const { createSpriteStack } = await import("../src/controller.js");
    const canvas = document.createElement("canvas");
    const bad = { factor: 5, apply: (s: Uint32Array, w: number, h: number) => ({ data: s, width: w, height: h }) };
    expect(() => createSpriteStack(canvas, { volume: makeCar(), upscale: bad })).toThrow(RangeError);
    const ok = createSpriteStack(canvas, { volume: makeCar(), pauseOffscreen: false });
    expect(() => ok.update({ upscale: bad })).toThrow(RangeError);
    ok.update({ upscale: createUpscaler({ factor: 2 }), detail: 2, scale: 8 });
    ok.destroy();
  });
});

describe("review follow-up 2 (0.3)", () => {
  it("an unoccluded slab is never shadowed by screen-space shadows, at any detail", () => {
    const slab = createVolume(40, 40, 1).fillBox(0, 0, 0, 39, 39, 0, [180, 180, 180]).build({ normals: true });
    for (const k of [1, 2, 3]) {
      for (const z of [4, 8, 12]) {
        const st = createStage(110 * k, 90 * k);
        enableGBuffer(st);
        const s0 = { yaw: 0, pitch: 0, roll: 0, spread: 1, lightDir: [-0.52, -0.4, 0.75] as [number, number, number] };
        renderStackFrame(st, slab, s0, { detail: k, shadow: false, outline: false });
        const view = renderStackFrame(st, slab, s0, { detail: k, shadow: false, outline: false });
        const L = { x: -15, y: 0, z, radius: 60, intensity: 1.5 };
        const a = createStage(st.aw, st.ah); a.buf32.set(st.buf32);
        const withS = st, noS = createStage(st.aw, st.ah);
        enableGBuffer(noS); renderStackFrame(noS, slab, s0, { detail: k, shadow: false, outline: false });
        renderStackFrame(noS, slab, s0, { detail: k, shadow: false, outline: false });
        applyLighting(withS, view, { lights: [{ ...L, shadows: true }] });
        applyLighting(noS, view, { lights: [L] });
        expect(Array.from(withS.buf32)).toEqual(Array.from(noS.buf32));
        void a;
      }
    }
  });
});
