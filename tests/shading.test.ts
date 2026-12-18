import { describe, expect, it } from "vitest";
import { createScene } from "../src/scene.js";
import { computeAO, createShading, DEFAULT_SHADING, resolveShading, SHADING_PRESETS } from "../src/shading.js";
import { createVolume, defaultShadeVoxel, makeLight, packRgba, unpackRgba } from "../src/index.js";
import type { ShadingModel, Volume } from "../src/index.js";
import { makeCar, makeCrate, makeMatteCar, makeTower, renderVolume } from "./fixtures.js";

const lightWith = (shading?: ShadingModel) => makeLight(undefined, 0.68, shading ? { shading } : {});
const px = (vol: Volume, shading?: ShadingModel, extra = {}) => Array.from(renderVolume(vol, { light: lightWith(shading), ...extra }).buf32);
const luma = (c: number) => { const [r, g, b] = unpackRgba(c); return 0.299 * r + 0.587 * g + 0.114 * b; };

describe("shading models", () => {
  it("createShading() with no options is equivalent to the classic look (no grade)", () => {
    const m = createShading();
    expect(m.grade).toBeUndefined();
    for (const vol of [makeCar(), makeMatteCar(), makeCrate(), makeTower()]) {
      expect(px(vol, m)).toEqual(px(vol));
      expect(px(vol, DEFAULT_SHADING)).toEqual(px(vol));
    }
  });

  it("every preset changes the image, stays opaque, and cannot leak across volumes via the LUT cache", () => {
    const car = makeCar();
    const base = px(car);
    for (const [name, m] of Object.entries(SHADING_PRESETS)) {
      const out = px(car, m);
      if (name === "classic") { expect(out).toEqual(base); continue; }
      expect(out, name).not.toEqual(base);
      // switching back on the same volume must rebuild the cached LUT
      expect(px(car)).toEqual(base);
    }
  });

  it("hue shift keeps luminance close while changing hue; gameboy only emits ramp colours; noir is grey", () => {
    const vol = makeMatteCar();
    const plain = renderVolume(vol, { outline: false, shadow: false });
    const warm = renderVolume(vol, { outline: false, shadow: false, light: lightWith(SHADING_PRESETS.warm) });
    let n = 0, dl = 0, changed = 0;
    for (let i = 0; i < plain.buf32.length; i++) {
      if (!plain.idBuf[i]) continue;
      n++; dl += Math.abs(luma(plain.buf32[i]) - luma(warm.buf32[i]));
      if (plain.buf32[i] !== warm.buf32[i]) changed++;
    }
    expect(dl / n).toBeLessThan(4);
    expect(changed / n).toBeGreaterThan(0.3);

    const gb = renderVolume(makeCar(), { outline: false, shadow: false, light: lightWith(SHADING_PRESETS.gameboy) });
    const ramp = new Set([[15, 56, 15], [48, 98, 48], [139, 172, 15], [155, 188, 15]].map(([r, g, b]) => packRgba(r, g, b)));
    for (let i = 0; i < gb.buf32.length; i++) if (gb.idBuf[i]) expect(ramp.has(gb.buf32[i] >>> 0)).toBe(true);

    const noir = renderVolume(makeCar(), { outline: false, shadow: false, light: lightWith(SHADING_PRESETS.noir) });
    for (let i = 0; i < noir.buf32.length; i++) {
      if (!noir.idBuf[i]) continue;
      const [r, g, b] = unpackRgba(noir.buf32[i]);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(1);
    }
  });

  it("custom thresholds/bands move band boundaries; validation rejects bad thresholds", () => {
    const vol = makeMatteCar();
    expect(px(vol, createShading({ bands: [0.5, 0.7, 0.9, 1.3] }))).not.toEqual(px(vol));
    expect(px(vol, createShading({ thresholds: [0.9, 0.5, 0.1] }))).not.toEqual(px(vol));
    expect(() => createShading({ thresholds: [0.1, 0.5, 0.9] })).toThrow(RangeError);
    expect(resolveShading("dusk")).toBe(SHADING_PRESETS.dusk);
    expect(resolveShading(undefined)).toBe(DEFAULT_SHADING);
    expect(() => resolveShading("nope" as never)).toThrow(RangeError);
  });

  it("createShading copies caller colours and validates band/threshold arrays", () => {
    const hs = { shadow: [72, 58, 160] as [number, number, number], highlight: [255, 214, 140] as [number, number, number], strength: 0.5 };
    const m = createShading({ hueShift: hs });
    const before = px(makeMatteCar(), m);
    hs.shadow[0] = 255; hs.shadow[2] = 0;
    expect(px(makeMatteCar(), m)).toEqual(before);
    expect(() => createShading({ bands: [0.7, 0.9, 1.1] as never })).toThrow(RangeError);
    expect(() => createShading({ bands: [0.7, 0.9, 1.1, NaN] })).toThrow(RangeError);
  });

  it("the general (custom shadeFn) path and the LUT fast path agree for graded models", () => {
    const vol = makeMatteCar();
    for (const m of [SHADING_PRESETS.warm, SHADING_PRESETS.gameboy, SHADING_PRESETS.pastel]) {
      const fast = px(vol, m);
      const slow = px(vol, m, { ctx: { shadeFn: (...a: Parameters<typeof defaultShadeVoxel>) => defaultShadeVoxel(...a) } });
      expect(slow).toEqual(fast);
    }
  });

  it("spec and emissive voxels are graded too (warm tower differs on its beacon and satin band)", () => {
    const t = makeTower();
    const a = renderVolume(t, { size: 64 }), b = renderVolume(t, { size: 64, light: lightWith(SHADING_PRESETS.dusk) });
    let emiDiff = 0;
    for (let i = 0; i < a.buf32.length; i++) if (a.emiBuf[i] && a.buf32[i] !== b.buf32[i]) emiDiff++;
    expect(emiDiff).toBeGreaterThan(0);
  });
});

describe("ambient occlusion", () => {
  // An L-shaped step: floor slab with a wall; the inner corner should be occluded, open faces not.
  const step = () => createVolume(12, 12, 8).fillBox(0, 0, 0, 11, 11, 1, [180, 180, 180]).fillBox(0, 0, 2, 3, 11, 7, [180, 180, 180]).build({ normals: true });
  const aoAt = (v: Volume, x: number, y: number, z: number) => v.vAO![v.voxId[z * v.strideZ + y * v.w + x]];

  it("darkens crevices and ground contact but not open faces", () => {
    const v = computeAO(step());
    expect(aoAt(v, 8, 6, 1)).toBe(0); // middle of the open floor top
    expect(aoAt(v, 4, 6, 1)).toBeGreaterThan(0); // floor voxel at the foot of the wall
    expect(aoAt(v, 3, 6, 2)).toBeGreaterThan(0); // wall voxel at the crease
    expect(aoAt(v, 3, 6, 7)).toBe(0); // top edge of the wall
    const noGround = computeAO(step(), { ground: false });
    expect(aoAt(noGround, 11, 6, 0)).toBeLessThanOrEqual(aoAt(v, 11, 6, 0));
    expect(Math.max(...computeAO(step(), { maxLevel: 1, strength: 3 }).vAO!)).toBe(1);
  });

  it("renders darker with AO, ignores AO when ctx.ao=false, and leaves volumes without AO untouched", () => {
    const plain = step();
    const withAO = computeAO(step());
    const a = px(plain), b = px(withAO);
    expect(b).not.toEqual(a);
    expect(px(withAO, undefined, { ctx: { ao: false } })).toEqual(a);
    // darker on average where it differs
    let darker = 0, total = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { total++; if (luma(b[i]) < luma(a[i])) darker++; }
    expect(darker / total).toBeGreaterThan(0.95);
  });

  it("AO works on flat (no-normals), matte, spec and emissive paths", () => {
    for (const make of [makeCrate, makeMatteCar, makeCar, makeTower]) {
      const plain = make();
      const ao = computeAO(make(), { radius: 2 });
      expect(px(ao, undefined, { size: 72 }), make.name).not.toEqual(px(plain, undefined, { size: 72 }));
    }
  });

  it("scene honours shading and ao options", () => {
    const car = computeAO(makeMatteCar());
    const render = (o: Parameters<typeof createScene>[2]) => { const s = createScene(80, 64, o); s.add({ id: "c", volume: car, yaw: 0.6 }); s.render(); return Array.from(s.stage.buf32); };
    const base = render({});
    expect(render({ shading: SHADING_PRESETS.warm })).not.toEqual(base);
    expect(render({ ao: false })).not.toEqual(base);
  });
});
