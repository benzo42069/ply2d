// Golden-image regression tests. Default renders must stay byte-identical across the upgrade.
// Regenerate intentionally with: npm run test:golden:update   (GOLDEN_PNG=1 also writes PNGs)
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it as vitestIt } from "vitest";
import { createScene } from "../src/scene.js";
import { createTurntableCache, renderSpriteSheet } from "../src/cache.js";
import { encodePng } from "../src/importers/png.js";
import {
  applyOutlines,
  compositeStage,
  createSpriteStack,
  createStage,
  decodeStripVolume,
  drawDecal,
  drawVolumeInverse,
  encodeStrip,
  makeLight,
  packRgba,
  rotZXY,
} from "../src/index.js";
import type { Stage, Volume } from "../src/index.js";
import { makeCar, makeCrate, makeHouse, makeHull, makeMatteCar, makeTower, renderVolume } from "./fixtures.js";
import { computeAO, SHADING_PRESETS } from "../src/shading.js";
import { applyBloom, applyGrade, GRADE_PRESETS } from "../src/post.js";
import { applyLighting } from "../src/lights.js";
import { upscale } from "../src/upscale.js";
import { renderStackFrame } from "../src/controller.js";
import { viewFor } from "./fixtures.js";

const dir = path.join(import.meta.dirname, "golden");
const hashFile = path.join(dir, "hashes.json");
const update = process.env.UPDATE_GOLDEN === "1";
const stored: Record<string, string> = fs.existsSync(hashFile) ? JSON.parse(fs.readFileSync(hashFile, "utf8")) : {};
const fresh: Record<string, string> = {};
// Count registered vs finished cases so a filtered run (e.g. `-t "car yaw"`) never reports orphans
// and never drops hashes it didn't regenerate. (process.argv is the worker's, so it can't tell.)
let registered = 0, finished = 0;
const it = ((name: string, fn: () => unknown) => { registered++; return vitestIt(name, fn); }) as (name: string, fn: () => unknown) => void;
afterEach(() => { finished++; });

function hashPixels(buf: Uint32Array): string {
  return createHash("sha256").update(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)).digest("hex").slice(0, 32);
}

async function check(name: string, w: number, h: number, buf: Uint32Array) {
  expect(fresh[name], `duplicate golden name "${name}"`).toBeUndefined();
  const hsh = hashPixels(buf);
  fresh[name] = hsh;
  if (update || process.env.GOLDEN_PNG === "1") {
    const png = await encodePng({ width: w, height: h, data: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) });
    fs.mkdirSync(path.join(dir, "png"), { recursive: true });
    fs.writeFileSync(path.join(dir, "png", `${name}.png`), png);
  }
  if (!update) {
    expect(stored[name], `no golden for "${name}"; run npm run test:golden:update`).toBeDefined();
    expect(hsh, `golden mismatch for "${name}"`).toBe(stored[name]);
  }
}
const checkStage = (name: string, st: Stage) => check(name, st.aw, st.ah, st.buf32);

function cacheOf(vol: Volume, size = 40, steps = 36) {
  const light = makeLight(undefined, 0.68);
  return createTurntableCache((st, a, ax, ay) => {
    const M = rotZXY(a, 0, 0);
    const [px, py, pz] = vol.pivot;
    drawVolumeInverse(st, vol, { M, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -pz }, { originX: ax, originY: ay, light });
  }, { size, steps });
}

describe("golden renders (default options must not change)", () => {
  const car = makeCar();
  const matte = makeMatteCar();
  const tower = makeTower();
  const crate = makeCrate();
  const hull = makeHull();

  for (const yaw of [0, 0.55, 1.4, 2.6, 4.2]) {
    it(`car yaw ${yaw}`, () => checkStage(`car_yaw_${yaw}`, renderVolume(car, { yaw })));
  }
  it("matte car (fastMatte path)", async () => {
    for (const yaw of [0.3, 1.9, 3.7]) await checkStage(`matte_yaw_${yaw}`, renderVolume(matte, { yaw }));
    await checkStage("matte_roll", renderVolume(matte, { roll: 0.5, pitch: 0.2 }));
  });
  it("planes: pitched, banked, nose-down, natural XY half-step", async () => {
    await checkStage("car_pitch", renderVolume(car, { pitch: 0.5, roll: 0.3 }));
    await checkStage("car_bank", renderVolume(car, { yaw: 1.57, roll: 1.2 }));
    await checkStage("car_nose", renderVolume(car, { pitch: 1.3 }));
    await checkStage("car_xy_halfstep", renderVolume(car, { yaw: 0.2, roll: 0.45 }));
  });
  it("squash / lift / hysteresis / opaque background", async () => {
    await checkStage("car_squash_045", renderVolume(car, { squash: 0.45 }));
    await checkStage("car_lift_15", renderVolume(car, { lift: 1.5, size: 80 }));
    await checkStage("car_lift_06", renderVolume(car, { lift: 0.6 }));
    await checkStage("car_hyst", renderVolume(car, { roll: 0.9, ctx: { planeHysteresis: 0.3 } }));
    await checkStage("car_bg", renderVolume(car, { bg: packRgba(244, 242, 236) }));
    await checkStage("car_plain", renderVolume(car, { shadow: false, outline: false, bg: packRgba(244, 242, 236) }));
  });
  it("shadow options: dither, stride, offset, colours, auto stride", async () => {
    await checkStage("car_shadow_dither", renderVolume(car, { shadow: { dither: true } }));
    await checkStage("car_shadow_cfg", renderVolume(car, { shadow: { near: "#30406080", far: [60, 70, 90, 60], offset: [0.8, -0.1] } }));
    await checkStage("hull_shadow_auto", renderVolume(hull, { size: 96 }));
    await checkStage("hull_shadow_stride1", renderVolume(hull, { size: 96, shadow: { stride: 1 } }));
  });
  it("outline options: colours, crease depth, slice rim", async () => {
    await checkStage("car_outline_color", renderVolume(car, { outline: "#2a0a3c" }));
    await checkStage("car_outline_cfg", renderVolume(car, { outline: { color: [10, 40, 20], crease: "#ff00ff", creaseDepth: 1.5 } }));
    await checkStage("car_spread", renderVolume(car, { spread: 2.2 }));
    await checkStage("car_spread_rim", renderVolume(car, { spread: 1.8, outline: { sliceRim: "#00ffcc" } }));
  });
  it("sway X/Y", async () => {
    await checkStage("tower_sway", renderVolume(tower, { swayX: 3, size: 64 }));
    await checkStage("tower_swayY", renderVolume(tower, { swayY: -2.5, swayX: 1, size: 64 }));
  });
  it("tower emissive + materials, custom light", async () => {
    await checkStage("tower", renderVolume(tower, { size: 64 }));
    await checkStage("tower_light", renderVolume(tower, { size: 64, light: makeLight([0.6, 0.3, 0.5], 0.68, { ambient: 0.9, emissiveBoost: 1.3 }) }));
  });
  it("flat-shaded crate (no normals)", () => checkStage("crate", renderVolume(crate, { size: 40 })));
  it("custom shadeFn path", () =>
    checkStage("car_shadefn", renderVolume(car, { ctx: { shadeFn: (r, g, b, _x, _y, wnz) => packRgba(r * 0.5 + wnz * 60, g, b) } })));
  it("strip round-trip volume (decodeStripVolume with normals/material/emissive maps)", async () => {
    const enc = await encodeStrip(car);
    const back = decodeStripVolume(enc.slices, { w: car.w, l: car.l, h: car.h }, { normals: enc.normals, materials: enc.materials, emissive: enc.emissive });
    await checkStage("car_roundtrip", renderVolume(back));
  });

  it("multi-part rig: overlapping parts with crease lines", async () => {
    const st = createStage(80, 80);
    st.clear(0);
    const light = makeLight();
    const parts: Array<[Volume, number, number, number, number]> = [[matte, 2, -6, 0, 0.4], [crate, 3, 8, 6, 1.1], [tower, 4, 4, -10, 0]];
    for (const [v, id, x, y, yaw] of parts) {
      const M = rotZXY(yaw, 0, 0);
      const [px, py, pz] = v.pivot;
      drawVolumeInverse(st, v, { M, partId: id, bx: x - (M[0] * px + M[1] * py + M[2] * pz), by: y - (M[3] * px + M[4] * py + M[5] * pz), bz: -pz }, { originX: 40, originY: 46, light });
    }
    applyOutlines(st, { creaseDepth: 2 });
    await checkStage("rig_parts", st);
  });

  it("decal and compositeStage", async () => {
    const st = renderVolume(crate, { size: 48 });
    const tex = new Uint32Array(6 * 4);
    for (let i = 0; i < tex.length; i++) tex[i] = (i + (i >> 2)) & 1 ? packRgba(255, 230, 60) : packRgba(30, 30, 40);
    drawDecal(st, tex, 6, 4, [18, 18, 500], [1, 0.3, 0], [-0.2, 1, 0], 1);
    await checkStage("crate_decal", st);
    const world = renderVolume(matte, { size: 96, yaw: 2.2 });
    compositeStage(world, st, 30, 34, 4);
    compositeStage(world, st, 52, 20, -40, { selfId: 9 << 7 });
    compositeStage(world, st, 8, 8, 0, { scale: 0.5, writeDepth: false });
    await checkStage("composite", world);
  });

  it("sprite sheets", async () => {
    const sheet = renderSpriteSheet(car, { directions: 8, shadow: true });
    await check("sheet_car_8", sheet.width, sheet.height, new Uint32Array(sheet.data.buffer));
    const pitched = renderSpriteSheet(tower, { directions: 4, pitch: 0.35, roll: 0.1, lift: 1.2 });
    await check("sheet_tower_pitched", pitched.width, pitched.height, new Uint32Array(pitched.data.buffer));
  });

  it("scene: live + cached entities", async () => {
    const cache = cacheOf(crate);
    const scene = createScene(128, 96);
    scene.add({ id: "car", volume: car, x: -20, y: 0, yaw: 0.9 });
    scene.add({ id: "tower", volume: tower, x: 22, y: -10 });
    scene.add({ id: "crateA", volume: crate, cache, x: 0, y: 22, yaw: 0.3 });
    scene.add({ id: "crateB", volume: crate, cache, x: 30, y: 18, yaw: 2.0 });
    scene.camera.snap(4, 2);
    scene.render();
    await checkStage("scene_mixed", scene.stage);
  });
  it("scene: cached-only (ignoreZ path), custom outline, no shadows", async () => {
    const cache = cacheOf(crate);
    const s1 = createScene(96, 64);
    for (let i = 0; i < 4; i++) s1.add({ id: "c" + i, volume: crate, cache, x: i * 18 - 27, y: (i % 2) * 10 - 5, yaw: i * 0.8 });
    s1.render();
    await checkStage("scene_cached_only", s1.stage);
    const s2 = createScene(96, 64, { shadows: false, outlineOpts: { outlineCol: packRgba(80, 20, 20), creaseDepth: 1 } });
    s2.add({ id: "a", volume: matte, x: -14, yaw: 1 });
    s2.add({ id: "b", volume: tower, x: 14, y: -4 });
    s2.render();
    await checkStage("scene_opts", s2.stage);
  });

  it("Phase 2: shading presets", async () => {
    const house = makeHouse();
    for (const [name, shading] of Object.entries(SHADING_PRESETS)) {
      if (name === "classic") continue;
      const light = makeLight(undefined, 0.68, { shading });
      await checkStage(`preset_${name}_car`, renderVolume(car, { light }));
      await checkStage(`preset_${name}_house`, renderVolume(house, { light, size: 56, yaw: 0.8 }));
      await checkStage(`preset_${name}_tower`, renderVolume(tower, { light, size: 64 }));
    }
  });
  it("Phase 2: ambient occlusion", async () => {
    await checkStage("ao_house", renderVolume(computeAO(makeHouse()), { size: 56, yaw: 0.8 }));
    await checkStage("ao_house_r2", renderVolume(computeAO(makeHouse(), { radius: 2, maxLevel: 3 }), { size: 56, yaw: 2.4 }));
    await checkStage("ao_crate_flat", renderVolume(computeAO(makeCrate()), { size: 40 }));
    await checkStage("ao_car_warm", renderVolume(computeAO(makeCar()), { light: makeLight(undefined, 0.68, { shading: SHADING_PRESETS.warm }) }));
  });

  it("Phase 3: glow", async () => {
    const dark = packRgba(22, 24, 36);
    const t1 = renderVolume(tower, { size: 64, bg: dark }); applyBloom(t1); await checkStage("glow_tower", t1);
    const t2 = renderVolume(tower, { size: 64, bg: dark }); applyBloom(t2, { radius: 5, levels: 3 }); await checkStage("glow_tower_rings", t2);
    const t3 = renderVolume(tower, { size: 64, bg: dark }); applyBloom(t3, { radius: 5, levels: 3, dither: true, tint: "#88ccff" }); await checkStage("glow_tower_dither_tint", t3);
    const t4 = renderVolume(car, { size: 72 }); applyBloom(t4, { radius: 3, intensity: 1.5 }); await checkStage("glow_car_transparent", t4);
    const t5 = renderVolume(car, { bg: dark }); applyBloom(t5, { threshold: 200, haloOnly: false }); await checkStage("glow_car_threshold", t5);
  });

  it("lighting, grading, upscaling and detail (0.3 features)", async () => {
    const night = packRgba(14, 16, 28);
    const tv = viewFor(tower, { size: 64 });
    const lit = (o: Parameters<typeof applyLighting>[2]) => { const s = renderVolume(tower, { size: 64, bg: night, gbuffer: true }); applyLighting(s, tv, o); return s; };
    await checkStage("lights_point", lit({ ambient: 0.6, lights: [{ x: 8, y: 6, z: 10, color: "#ffb060", radius: 40, intensity: 1.4 }] }));
    await checkStage("lights_spot_shadow_beam", lit({ ambient: 0.5, lights: [{ x: -14, y: -6, z: 20, color: "#a0d0ff", radius: 60, dir: [1, 0.4, -0.5], cone: 22, shadows: true, volumetric: 1 }] }));
    await checkStage("lights_fog_rim_spill_bands", lit({ ambient: 0.7, bands: 4, fog: { color: "#283850", density: 0.6, height: 24, distance: 0.2 }, rim: { color: "#ffe0a0", intensity: 0.5 }, spill: { radius: 12 }, lights: [{ x: 0, y: 10, z: 6, color: "#ff4060", radius: 30 }] }));
    for (const name of ["sunset", "moonlight", "gameboy"] as const) {
      const s = renderVolume(car, { bg: packRgba(90, 120, 160) }); applyGrade(s, GRADE_PRESETS[name]); await checkStage(`grade_${name}`, s);
    }
    const src = renderVolume(car, { size: 48 });
    for (const f of [2, 3, 4] as const) { const u = upscale(src.buf32, 48, 48, f); await check(`upscale_x${f}`, u.width, u.height, u.data); }
    const d2 = createStage(144, 144);
    renderStackFrame(d2, car, { yaw: 0.9, pitch: 0.1, roll: 0, spread: 1, lightDir: [-0.52, -0.4, 0.75] }, { detail: 2 });
    await checkStage("ctrl_detail_2", d2);
  });

  it("controller (createSpriteStack) default and option renders", async () => {
    const cases: Array<[string, Parameters<typeof createSpriteStack>[1]]> = [
      ["ctrl_default", { volume: car }],
      ["ctrl_bg", { volume: car, background: "#f4f2ec" }],
      ["ctrl_opts", { volume: tower, yaw: 1.2, pitch: 0.2, squash: 0.55, spacing: 1.3, outline: "#203040", shadow: { dither: true }, lightDir: [0.5, -0.2, 0.8] }],
      ["ctrl_spread", { volume: matte, spread: 2, size: [96, 80] }],
    ];
    for (const [name, opts] of cases) {
      const canvas = document.createElement("canvas");
      const ctrl = createSpriteStack(canvas, { ...opts, pauseOffscreen: false });
      await checkStage(name, ctrl.stage);
      ctrl.destroy();
    }
  });
});

afterAll(() => {
  const complete = finished === registered;
  if (update) {
    fs.mkdirSync(dir, { recursive: true });
    // A complete run rewrites the file (dropping stale names); a partial run only merges what it saw.
    const next = complete ? { ...fresh } : { ...stored, ...fresh };
    const keys = Object.keys(next).sort();
    fs.writeFileSync(hashFile, JSON.stringify(Object.fromEntries(keys.map((k) => [k, next[k]])), null, 2) + "\n");
  } else if (complete) {
    const orphans = Object.keys(stored).filter((k) => !(k in fresh));
    if (orphans.length) throw new Error(`orphaned goldens (case removed or renamed): ${orphans.join(", ")}`);
  }
});
