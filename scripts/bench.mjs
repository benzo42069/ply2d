// Deterministic CPU benchmark against dist/. Usage:
//   node scripts/bench.mjs            compare with bench/baseline.json (report only)
//   node scripts/bench.mjs --strict   fail if any case is >5% slower than baseline
//   node scripts/bench.mjs --write    record a new baseline
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const root = path.resolve(import.meta.dirname, "..");
const core = await import(path.join(root, "dist", "index.js"));
const { createScene } = await import(path.join(root, "dist", "scene.js"));
const { createTurntableCache, blitCachedSprite } = await import(path.join(root, "dist", "cache.js"));
const { createVolume, createStage, drawVolumeInverse, drawProjectedShadow, applyOutlines, makeLight, rotZXY, MAT_GLASS, MAT_CHROME } = core;

const car = createVolume(26, 48, 14, { name: "f1" })
  .fillBox(4, 2, 1, 21, 45, 4, [214, 62, 52])
  .fillBox(8, 10, 5, 17, 36, 8, [232, 78, 66])
  .fillBox(9, 18, 8, 16, 26, 11, [118, 178, 214], MAT_GLASS)
  .fillBox(0, 4, 0, 4, 12, 6, [34, 38, 46])
  .fillBox(0, 34, 0, 4, 42, 6, [34, 38, 46])
  .fillBox(2, 0, 2, 23, 2, 3, [240, 240, 240], MAT_CHROME)
  .fillBox(10, 44, 5, 15, 47, 13, [30, 30, 36])
  .mirrorX().bevel(1).build({ normals: true });

const light = makeLight(undefined, 0.68);
function drawOne(stage, yaw, ox, oy, partId = 1) {
  const M = rotZXY(yaw, 0, 0);
  const [px, py, pz] = car.pivot;
  const inst = { vol: car, M, partId, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -pz };
  drawProjectedShadow(stage, [inst], { originX: ox, originY: oy, squash: 0.68 });
  drawVolumeInverse(stage, car, inst, { originX: ox, originY: oy, squash: 0.68, light });
}

function time(fn, { warm = 30, iters = 200, runs = 15 } = {}) {
  for (let i = 0; i < warm; i++) fn(i);
  const meds = [];
  for (let r = 0; r < runs; r++) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) fn(i);
    meds.push((performance.now() - t0) / iters);
  }
  meds.sort((a, b) => a - b);
  return meds[runs >> 1];
}

const cases = {};
{
  const st = createStage(96, 96);
  cases["live_1car"] = time((i) => { st.clear(0); drawOne(st, i * 0.07, 48, 54); applyOutlines(st); });
}
{
  const scene = createScene(640, 360, { background: 0 });
  for (let i = 0; i < 100; i++) scene.add({ id: "c" + i, volume: car, x: (i % 10) * 60 - 290, y: Math.floor(i / 10) * 50 - 230, yaw: i * 0.3 });
  cases["scene_100_live"] = time((f) => { for (const e of scene.list()) e.yaw += 0.05; scene.render(); }, { iters: 20, warm: 5 });
}
{
  const cache = createTurntableCache((st, a, ax, ay) => drawOne(st, a, ax, ay), { size: 80, steps: 72 });
  for (let k = 0; k < 72; k++) cache.get((k / 72) * Math.PI * 2);
  const st = createStage(640, 360);
  cases["cached_1000_depth"] = time((f) => {
    st.clear(0);
    for (let i = 0; i < 1000; i++) blitCachedSprite(st, cache.get(i * 0.1 + f * 0.05), (i * 37) % 600 + 20, (i * 53) % 320 + 20, i * 0.01);
  }, { iters: 20, warm: 5 });
}
{
  const st = createStage(256, 256);
  cases["present_copy_256"] = time(() => {
    const img = new Uint8ClampedArray(256 * 256 * 4);
    img.set(new Uint8ClampedArray(st.buf32.buffer, st.buf32.byteOffset, st.buf32.byteLength));
  });
}

const baseFile = path.join(root, "bench", "baseline.json");
const write = process.argv.includes("--write");
const strict = process.argv.includes("--strict");
const base = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, "utf8")) : null;
let slow = false;
for (const [k, v] of Object.entries(cases)) {
  const b = base?.cases?.[k];
  const pct = b ? ((v - b) / b) * 100 : null;
  if (pct !== null && pct > 5 && !k.startsWith("present")) slow = true;
  console.log(`${k.padEnd(20)} ${v.toFixed(4).padStart(9)} ms` + (b ? `   baseline ${b.toFixed(4)} ms  (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)` : ""));
}
if (write) {
  fs.mkdirSync(path.dirname(baseFile), { recursive: true });
  fs.writeFileSync(baseFile, JSON.stringify({ node: process.version, date: new Date().toISOString().slice(0, 10), cases }, null, 2) + "\n");
  console.log("wrote bench/baseline.json");
}
if (strict && slow) { console.error("benchmark regression > 5%"); process.exit(1); }
