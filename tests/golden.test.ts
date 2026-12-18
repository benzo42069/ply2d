// Golden-image regression tests. Default renders must stay byte-identical across the upgrade.
// Regenerate intentionally with: UPDATE_GOLDEN=1 npx vitest run tests/golden.test.ts
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createScene } from "../src/scene.js";
import { createTurntableCache, renderSpriteSheet } from "../src/cache.js";
import { encodePng } from "../src/importers/png.js";
import { drawVolumeInverse, makeLight, packRgba, rotZXY } from "../src/index.js";
import type { Stage } from "../src/index.js";
import { makeCar, makeCrate, makeTower, renderVolume } from "./fixtures.js";

const dir = path.join(import.meta.dirname, "golden");
const hashFile = path.join(dir, "hashes.json");
const update = process.env.UPDATE_GOLDEN === "1";
const stored: Record<string, string> = fs.existsSync(hashFile) ? JSON.parse(fs.readFileSync(hashFile, "utf8")) : {};
const fresh: Record<string, string> = {};

function hashPixels(buf: Uint32Array): string {
  return createHash("sha256").update(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)).digest("hex").slice(0, 32);
}

async function check(name: string, w: number, h: number, buf: Uint32Array) {
  const hsh = hashPixels(buf);
  fresh[name] = hsh;
  if (update || process.env.GOLDEN_PNG === "1") {
    const png = await encodePng({ width: w, height: h, data: new Uint8Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)) });
    fs.mkdirSync(path.join(dir, "png"), { recursive: true });
    fs.writeFileSync(path.join(dir, "png", `${name}.png`), png);
  }
  if (!update) {
    expect(stored[name], `no golden for "${name}"; run UPDATE_GOLDEN=1`).toBeDefined();
    expect(hsh, `golden mismatch for "${name}"`).toBe(stored[name]);
  }
}
const checkStage = (name: string, st: Stage) => check(name, st.aw, st.ah, st.buf32);

export const GOLDEN_CASES = {
  car: makeCar,
  tower: makeTower,
  crate: makeCrate,
};

describe("golden renders (default options must not change)", () => {
  const car = makeCar();
  const tower = makeTower();
  const crate = makeCrate();

  for (const yaw of [0, 0.55, 1.4, 2.6, 4.2]) {
    it(`car yaw ${yaw}`, () => checkStage(`car_yaw_${yaw}`, renderVolume(car, { yaw })));
  }
  it("car pitched + rolled (XZ/YZ plane switch)", async () => {
    await checkStage("car_pitch", renderVolume(car, { pitch: 0.5, roll: 0.3 }));
    await checkStage("car_bank", renderVolume(car, { yaw: 1.57, roll: 1.2 }));
    await checkStage("car_nose", renderVolume(car, { pitch: 1.3 }));
  });
  it("car squash/hysteresis/no-shadow/no-outline/bg", async () => {
    await checkStage("car_squash_045", renderVolume(car, { squash: 0.45 }));
    await checkStage("car_hyst", renderVolume(car, { roll: 0.9, ctx: { planeHysteresis: 0.3 } }));
    await checkStage("car_plain", renderVolume(car, { shadow: false, outline: false, bg: packRgba(244, 242, 236) }));
  });
  it("car exploded spread and sway", async () => {
    await checkStage("car_spread", renderVolume(car, { spread: 2.2 }));
    await checkStage("tower_sway", renderVolume(tower, { swayX: 3, size: 64 }));
  });
  it("tower emissive + materials, custom light", async () => {
    await checkStage("tower", renderVolume(tower, { size: 64 }));
    await checkStage("tower_light", renderVolume(tower, { size: 64, light: makeLight([0.6, 0.3, 0.5], 0.68, { ambient: 0.9, emissiveBoost: 1.3 }) }));
  });
  it("flat-shaded crate (no normals)", () => checkStage("crate", renderVolume(crate, { size: 40 })));
  it("custom shadeFn path", () =>
    checkStage("car_shadefn", renderVolume(car, { ctx: { shadeFn: (r, g, b, _x, _y, wnz) => packRgba(r * 0.5 + wnz * 60, g, b) } })));

  it("sprite sheet", async () => {
    const sheet = renderSpriteSheet(car, { directions: 8, shadow: true });
    await check("sheet_car_8", sheet.width, sheet.height, new Uint32Array(sheet.data.buffer));
  });

  it("scene: live + cached entities", async () => {
    const light = makeLight(undefined, 0.68);
    const cache = createTurntableCache((st, a, ax, ay) => {
      const M = rotZXY(a, 0, 0);
      const [px, py, pz] = crate.pivot;
      drawVolumeInverse(st, crate, { M, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -pz }, { originX: ax, originY: ay, light });
    }, { size: 40, steps: 36 });
    const scene = createScene(128, 96);
    scene.add({ id: "car", volume: car, x: -20, y: 0, yaw: 0.9 });
    scene.add({ id: "tower", volume: tower, x: 22, y: -10 });
    scene.add({ id: "crateA", volume: crate, cache, x: 0, y: 22, yaw: 0.3 });
    scene.add({ id: "crateB", volume: crate, cache, x: 30, y: 18, yaw: 2.0 });
    scene.camera.snap(4, 2);
    scene.render();
    await checkStage("scene_mixed", scene.stage);
  });

  it("writes hashes when updating", () => {
    if (update) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(hashFile, JSON.stringify({ ...stored, ...fresh }, Object.keys({ ...stored, ...fresh }).sort(), 2) + "\n");
    }
    expect(true).toBe(true);
  });
});
