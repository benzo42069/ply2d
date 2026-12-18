// Deterministic CPU benchmark against a built dist/.
//
//   node scripts/bench.mjs                    run cases, compare with bench/baseline.json (report only)
//   node scripts/bench.mjs --write            record bench/baseline.json
//   node scripts/bench.mjs --ab <root>        interleaved A/B: this repo's dist vs <root>/dist, same process.
//                                              This is the trustworthy phase-gate comparison (noise cancels).
//   add --strict to fail when any gated case is >5% slower (A/B mode: vs <root>; else vs baseline).
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const abIdx = args.indexOf("--ab");
const abRoot = abIdx >= 0 ? path.resolve(args[abIdx + 1]) : null;
const write = args.includes("--write");
const strict = args.includes("--strict");

async function load(base) {
  const d = path.join(base, "dist");
  return {
    core: await import(path.join(d, "index.js")),
    scene: await import(path.join(d, "scene.js")),
    cache: await import(path.join(d, "cache.js")),
  };
}

/** Build the case set for one dist. Each case is a function(i) doing one unit of work. */
function makeCases({ core, scene: sceneMod, cache: cacheMod }) {
  const { createVolume, createStage, drawVolumeInverse, drawProjectedShadow, applyOutlines, makeLight, rotZXY, MAT_GLASS, MAT_CHROME } = core;
  const { createScene } = sceneMod;
  const { createTurntableCache, blitCachedSprite } = cacheMod;
  const car = createVolume(26, 48, 14, { name: "f1" })
    .fillBox(4, 2, 1, 21, 45, 4, [214, 62, 52])
    .fillBox(8, 10, 5, 17, 36, 8, [232, 78, 66])
    .fillBox(9, 18, 8, 16, 26, 11, [118, 178, 214], MAT_GLASS)
    .fillBox(0, 4, 0, 4, 12, 6, [34, 38, 46])
    .fillBox(0, 34, 0, 4, 42, 6, [34, 38, 46])
    .fillBox(2, 0, 2, 23, 2, 3, [240, 240, 240], MAT_CHROME)
    .fillBox(10, 44, 5, 15, 47, 13, [30, 30, 36])
    .mirrorX().bevel(1).build({ normals: true });
  const matte = createVolume(26, 48, 14).fillBox(4, 2, 1, 21, 45, 6, [214, 62, 52]).fillBox(8, 10, 7, 17, 36, 11, [232, 78, 66]).bevel(1).build({ normals: true });
  const crate = createVolume(10, 10, 8).fillBox(0, 0, 0, 9, 9, 7, [170, 120, 70]).build({ normals: true });
  const light = makeLight(undefined, 0.68);
  const drawOne = (stage, vol, yaw, ox, oy) => {
    const M = rotZXY(yaw, 0, 0);
    const [px, py, pz] = vol.pivot;
    const inst = { vol, M, partId: 1, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -pz };
    drawProjectedShadow(stage, [inst], { originX: ox, originY: oy, squash: 0.68 });
    drawVolumeInverse(stage, vol, inst, { originX: ox, originY: oy, squash: 0.68, light });
  };
  const cacheOf = (vol, size) => {
    const c = createTurntableCache((st, a, ax, ay) => {
      const M = rotZXY(a, 0, 0);
      const [px, py, pz] = vol.pivot;
      drawVolumeInverse(st, vol, { M, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -pz }, { originX: ax, originY: ay, light });
    }, { size, steps: 72 });
    for (let k = 0; k < 72; k++) c.get((k / 72) * Math.PI * 2);
    return c;
  };

  const cases = {};
  const st96 = createStage(96, 96);
  cases.live_1car = { iters: 200, fn: (i) => { st96.clear(0); drawOne(st96, car, i * 0.07, 48, 54); applyOutlines(st96); } };
  cases.live_1matte = { iters: 200, fn: (i) => { st96.clear(0); drawOne(st96, matte, i * 0.07, 48, 54); applyOutlines(st96); } };

  const s100 = createScene(640, 360, { background: 0 });
  for (let i = 0; i < 100; i++) s100.add({ id: "c" + i, volume: car, x: (i % 10) * 60 - 290, y: Math.floor(i / 10) * 50 - 230, yaw: i * 0.3 });
  const s100list = s100.list();
  cases.scene_100_live = { iters: 20, fn: () => { for (const e of s100list) e.yaw += 0.05; s100.render(); } };

  const carCache = cacheOf(car, 80);
  const st640 = createStage(640, 360);
  cases.cached_1000_depth = { iters: 20, fn: (f) => {
    st640.clear(0);
    for (let i = 0; i < 1000; i++) blitCachedSprite(st640, carCache.get(i * 0.1 + f * 0.05), (i * 37) % 600 + 20, (i * 53) % 320 + 20, i * 0.01);
  } };

  const crateCache = cacheOf(crate, 40);
  for (const withVol of [true, false]) {
    const sc = createScene(640, 360, { background: 0 });
    for (let i = 0; i < 300; i++) sc.add({ id: "k" + i, volume: withVol ? crate : undefined, cache: crateCache, x: (i % 20) * 30 - 290, y: Math.floor(i / 20) * 22 - 160, yaw: i * 0.37 });
    const list = sc.list();
    cases[withVol ? "scene_300_cached_vol" : "scene_300_cached"] = { iters: 40, fn: () => { for (const e of list) e.yaw += 0.09; sc.render(); } };
  }
  return cases;
}

function timeOnce(c, runIters) {
  const t0 = performance.now();
  for (let i = 0; i < runIters; i++) c.fn(i);
  return (performance.now() - t0) / runIters;
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

const A = makeCases(await load(root));
const B = abRoot ? makeCases(await load(abRoot)) : null;
const RUNS = 15;
const results = {};
const versus = {};
for (const name of Object.keys(A)) {
  const a = A[name];
  const b = B?.[name];
  for (let i = 0; i < 10; i++) { a.fn(i); if (b) b.fn(i); } // warm-up both
  const ta = [], tb = [];
  for (let r = 0; r < RUNS; r++) {
    // Alternate order each run so drift and GC hit both sides equally.
    if (b && r % 2) { tb.push(timeOnce(b, b.iters)); ta.push(timeOnce(a, a.iters)); }
    else { ta.push(timeOnce(a, a.iters)); if (b) tb.push(timeOnce(b, b.iters)); }
  }
  results[name] = median(ta);
  if (b) versus[name] = median(tb);
}

const baseFile = path.join(root, "bench", "baseline.json");
const base = !abRoot && fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, "utf8")).cases : null;
const ref = abRoot ? versus : base;
let slow = false;
for (const [k, v] of Object.entries(results)) {
  const b = ref?.[k];
  const pct = b ? ((v - b) / b) * 100 : null;
  if (pct !== null && pct > 5) slow = true;
  console.log(`${k.padEnd(22)} ${v.toFixed(4).padStart(9)} ms` +
    (b ? `   ${abRoot ? "vs ab" : "baseline"} ${b.toFixed(4)} ms  (${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%)` : ""));
}
if (write) {
  fs.mkdirSync(path.dirname(baseFile), { recursive: true });
  fs.writeFileSync(baseFile, JSON.stringify({ node: process.version, date: new Date().toISOString().slice(0, 10), cases: results }, null, 2) + "\n");
  console.log("wrote bench/baseline.json");
}
if (strict && slow) { console.error("benchmark regression > 5%"); process.exit(1); }
