// Storm Keeper: a ply2d 0.3 showcase. A voxel lighthouse island at night in a storm, lit entirely on
// the CPU: twin volumetric beams, lanterns with screen-space shadows, emissive window spill, sea fog,
// lightning, rain, colour grading and Scale2x/3x upscaling. No WebGL anywhere.
import { createVolume, MAT_MATTE, MAT_GLASS, MAT_SATIN, MAT_CHROME, packRgba, makeLight, createSpriteStack } from "../../dist/index.js";
import { createScene } from "../../dist/scene.js";
import { computeAO, createShading, SHADING_PRESETS } from "../../dist/shading.js";
import { applyBloom, applyGrade, GRADE_PRESETS } from "../../dist/post.js";
import { enableGBuffer, applyLighting, writeSurface } from "../../dist/lights.js";
import { upscale, createUpscaler } from "../../dist/upscale.js";

// ------------------------------------------------------------------------------------ constants
const AW = 320, AH = 200;
const SQUASH = 0.68;
const LIGHT_DIR = [-0.45, -0.55, 0.7];
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const rgb = (r, g, b) => packRgba(r, g, b);
const hash2 = (x, y) => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
function noise(x, y, s = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const h = (a, b) => (hash2(a + s * 131, b - s * 71) & 65535) / 65535;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}
const fbm = (x, y, s) => noise(x / 24, y / 24, s) * 0.6 + noise(x / 9, y / 9, s + 1) * 0.3 + noise(x / 3, y / 3, s + 2) * 0.1;

// ------------------------------------------------------------------------------------ models
const ISLAND = { w: 132, l: 100, h: 24 };
const heightMap = new Float32Array(ISLAND.w * ISLAND.l); // top height per column (0 = sea)

function makeIsland() {
  const { w, l, h } = ISLAND;
  const vb = createVolume(w, l, h);
  for (let y = 0; y < l; y++) for (let x = 0; x < w; x++) {
    const dx = (x - w * 0.46) / (w * 0.5), dy = (y - l * 0.5) / (l * 0.5);
    const r = Math.sqrt(dx * dx * 1.0 + dy * dy * 1.25) + (fbm(x, y, 3) - 0.5) * 0.55;
    if (r > 0.92) continue;
    let top = Math.pow(1 - r / 0.92, 0.55) * 17 + fbm(x, y, 9) * 5;
    // flat plateau for the lighthouse and cottage
    const pl = Math.hypot(x - 52, y - 44);
    if (pl < 26) top = lerp(top, 15, clamp(1 - pl / 26, 0, 1) * 0.85 + 0.15 * (pl < 20 ? 1 : 0));
    const H = Math.max(1, Math.min(h - 1, Math.round(top)));
    heightMap[y * w + x] = H;
    for (let z = 0; z < H; z++) {
      let c;
      const n = (hash2(x * 3 + z, y * 5 - z) % 24) - 12;
      if (z === H - 1) c = H <= 3 ? [176 + n, 160 + n, 120 + n] : [70 + n, 104 + n, 58 + n]; // sand or grass
      else if (z >= H - 2 && H > 3) c = [96 + n, 84 + n, 62 + n]; // soil
      else if (z < 2) c = [58 + n, 62 + n, 70 + n]; // wet rock
      else c = [104 + n, 106 + n, 112 + n]; // cliff
      vb.set(x, y, z, c);
    }
  }
  const vol = vb.build({ normals: true, name: "island" });
  return computeAO(vol, { strength: 0.9, radius: 2 });
}

function makeLighthouse() {
  const vb = createVolume(15, 15, 52);
  const c = 7;
  for (let z = 0; z < 40; z++) {
    const r = lerp(5.6, 4.2, z / 40);
    const band = Math.floor(z / 7) % 2 === 0;
    vb.fillCylinder(c, c, z, z, r, band ? [236, 234, 226] : [196, 40, 44], MAT_SATIN);
  }
  vb.fillBox(c - 1, 1, 0, c + 1, 2, 4, [70, 50, 36]); // door
  vb.fillCylinder(c, c, 40, 40, 7, [60, 62, 70], MAT_CHROME); // gallery
  for (let a = 0; a < 24; a++) { const t = (a / 24) * Math.PI * 2; vb.set(c + Math.cos(t) * 6.6, c + Math.sin(t) * 6.6, 41, [40, 42, 48]); } // railing
  vb.fillCylinder(c, c, 41, 45, 3.6, [255, 236, 170], MAT_MATTE, true); // lamp (emissive)
  vb.fillCylinder(c, c, 46, 47, 4.4, [150, 30, 36], MAT_SATIN); // dome
  vb.fillCylinder(c, c, 48, 49, 2.6, [150, 30, 36], MAT_SATIN);
  vb.set(c, c, 50, [60, 62, 70], MAT_CHROME); vb.set(c, c, 51, [60, 62, 70], MAT_CHROME);
  return computeAO(vb.build({ normals: true, name: "lighthouse" }), { strength: 0.8 });
}

function makeCottage() {
  const W = 22, L = 15, vb = createVolume(W, L, 20);
  const wall = [214, 206, 188], roof = [118, 46, 40];
  vb.fillBox(0, 0, 0, W - 1, L - 1, 8, wall, MAT_MATTE);
  for (let z = 9; z < 17; z++) { const k = z - 9; vb.fillBox(0, k, z, W - 1, L - 1 - k, z, roof, MAT_SATIN); }
  vb.fillBox(16, 3, 12, 18, 5, 18, [90, 84, 80]); // chimney
  const win = [255, 196, 110];
  for (const x of [3, 4, 11, 12, 17, 18]) for (const z of [3, 4, 5]) { vb.set(x, 0, z, win, MAT_MATTE, true); vb.set(x, L - 1, z, win, MAT_MATTE, true); }
  for (const y of [5, 6, 9, 10]) for (const z of [3, 4, 5]) vb.set(0, y, z, win, MAT_MATTE, true);
  vb.fillBox(7, 0, 0, 8, 0, 5, [90, 60, 40]); // door
  return computeAO(vb.build({ normals: true, name: "cottage" }), { strength: 0.8 });
}

function makeDock() {
  const vb = createVolume(9, 46, 5);
  for (let y = 0; y < 46; y++) vb.fillBox(0, y, 3, 8, y, 3, y % 3 === 2 ? [104, 74, 50] : [132, 96, 64]);
  for (let y = 4; y < 46; y += 8) for (const x of [0, 8]) vb.fillBox(x, y, 0, x, y, 4, [80, 58, 40]);
  return vb.build({ normals: true, name: "dock" });
}

function makeLanternPost() {
  const vb = createVolume(5, 5, 14);
  vb.fillBox(2, 2, 0, 2, 2, 10, [50, 46, 44]);
  vb.fillBox(1, 1, 10, 3, 3, 12, [255, 200, 110], MAT_MATTE, true);
  vb.fillBox(1, 1, 13, 3, 3, 13, [40, 40, 44]);
  return vb.build({ normals: true, name: "lantern" });
}

function makeBoat() {
  const vb = createVolume(13, 30, 18);
  for (let y = 0; y < 30; y++) {
    const t = y / 29, half = 6 * Math.min(1, Math.sin(Math.min(1, t * 1.25) * Math.PI * 0.5 + 0.15) * (t > 0.85 ? (1 - t) * 6.5 : 1));
    for (let z = 0; z < 5; z++) {
      const hw = Math.max(0.5, half - (4 - z) * 0.55);
      for (let x = 0; x < 13; x++) if (Math.abs(x - 6) <= hw) vb.set(x, y, z, z < 2 ? [40, 54, 74] : z === 4 ? [140, 104, 70] : [190, 50, 46], MAT_SATIN);
    }
  }
  vb.fillBox(3, 14, 5, 9, 22, 9, [226, 222, 210]); // cabin
  vb.fillBox(3, 14, 10, 9, 22, 10, [60, 70, 90]);
  for (const y of [16, 17, 19, 20]) for (const x of [3, 9]) vb.set(x, y, 7, [255, 210, 130], MAT_MATTE, true);
  vb.set(6, 14, 7, [255, 210, 130], MAT_MATTE, true);
  vb.fillBox(6, 8, 5, 6, 8, 16, [60, 50, 40]); // mast
  vb.fillBox(6, 8, 17, 6, 8, 17, [255, 220, 140], MAT_MATTE, true); // masthead lantern
  return computeAO(vb.build({ normals: true, name: "boat", pivot: [6, 15, 0] }), { strength: 0.7 });
}

function makePine(s) {
  const H = 14 + Math.floor(s * 8), R = 3.6 + s * 1.6, W = Math.ceil(R) * 2 + 3, c = (W - 1) / 2;
  const vb = createVolume(W, W, H + 1);
  vb.fillCylinder(c, c, 0, 3, 1, [86, 60, 40]);
  for (let z = 3; z <= H; z++) {
    const k = (H - z) / (H - 3), tier = ((z - 3) % 4) / 4;
    vb.fillCylinder(c, c, z, z, Math.max(0.6, R * k * (1 - tier * 0.4) + 0.5), [30, 66 + ((z * 29) % 22), 46]);
  }
  return computeAO(vb.build({ normals: true, name: "pine" }), { strength: 0.9 });
}

function makeRock(s) {
  const R = 3 + s * 4, W = Math.ceil(R) * 2 + 2, c = (W - 1) / 2, vb = createVolume(W, W, Math.ceil(R) + 2);
  for (let z = 0; z <= R; z++) for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const d = ((x - c) / R) ** 2 + ((y - c) / (R * 0.8)) ** 2 + (z / (R * 0.9)) ** 2;
    if (d <= 1 && noise(x / 2, y / 2 + z, 5) > 0.2) { const n = (hash2(x, y * 7 + z) % 20) - 10; vb.set(x, y, z, [86 + n, 90 + n, 98 + n]); }
  }
  return computeAO(vb.build({ normals: true, name: "rock" }), { strength: 1 });
}

// ------------------------------------------------------------------------------------ scene
const view = document.getElementById("view");
view.width = AW; view.height = AH;
const vctx = view.getContext("2d");
let img = vctx.createImageData(AW, AH);

const scene = createScene(AW, AH, { background: rgb(8, 12, 24), shadows: false, outline: true });
const cam = scene.camera;
const stage = scene.stage;
const gb = enableGBuffer(stage);

const NIGHT = createShading({ name: "storm", bands: [0.5, 0.64, 0.82, 1.0], saturation: 0.8, hueShift: { shadow: [20, 30, 80], highlight: [170, 190, 230], strength: 0.55 } });

const islandVol = makeIsland();
const island = scene.add({ id: "island", volume: islandVol, x: 0, y: 0, radius: 70 });
const islandH = (wx, wy) => {
  const x = Math.floor(wx + islandVol.pivot[0]), y = Math.floor(wy + islandVol.pivot[1]);
  if (x < 0 || y < 0 || x >= ISLAND.w || y >= ISLAND.l) return 0;
  return heightMap[y * ISLAND.w + x];
};
const LH = { x: 52 - ISLAND.w / 2 + 8, y: 44 - ISLAND.l / 2 - 4 };
LH.z = islandH(LH.x, LH.y);
const lighthouseVol = makeLighthouse();
scene.add({ id: "lighthouse", volume: lighthouseVol, x: LH.x, y: LH.y, z: LH.z, radius: 10 });
const COT = { x: LH.x - 22, y: LH.y + 12 };
COT.z = islandH(COT.x, COT.y);
scene.add({ id: "cottage", volume: makeCottage(), x: COT.x, y: COT.y, z: COT.z, yaw: 0.25, radius: 14 });
const DOCK = { x: -8, y: 64 };
scene.add({ id: "dock", volume: makeDock(), x: DOCK.x, y: DOCK.y, z: -1, radius: 24 });
const LANT = { x: DOCK.x + 4, y: DOCK.y + 21, z: 2 };
scene.add({ id: "lantern", volume: makeLanternPost(), x: LANT.x, y: LANT.y, z: LANT.z });
const boatVol = makeBoat();
const boat = scene.add({ id: "boat", volume: boatVol, x: 90, y: 40, z: 0, radius: 16 });
const trees = [];
seed = 11;
for (let k = 0; k < 9; k++) {
  const a = rnd() * Math.PI * 2, r = 8 + rnd() * 26;
  const x = COT.x - 10 + Math.cos(a) * r, y = COT.y + 4 + Math.sin(a) * r * 0.7;
  const h = islandH(x, y);
  if (h < 6 || Math.hypot(x - LH.x, y - LH.y) < 12 || Math.hypot(x - COT.x, y - COT.y) < 14) continue;
  trees.push({ ent: scene.add({ id: `pine${k}`, volume: makePine(rnd()), x, y, z: h - 1, yaw: rnd() * 6, radius: 6 }), ph: rnd() * 6 });
}
const seaRocks = [];
for (const [x, y, s] of [[-78, 20, 0.8], [-70, 34, 0.4], [74, -36, 0.9], [62, -48, 0.5], [30, 58, 0.6], [-40, -58, 0.7]]) {
  seaRocks.push({ x, y, r: 4 + s * 4 });
  scene.add({ id: `rock${x}`, volume: makeRock(s), x, y, z: -1, radius: 6 });
}

// coastline distance (for foam): world cells 2x2 around the island
const CW = 200, CH = 170, CS = 2;
const coast = new Float32Array(CW * CH).fill(99);
{
  // multi-source BFS-ish distance from land cells
  const land = new Uint8Array(CW * CH);
  for (let cy = 0; cy < CH; cy++) for (let cx = 0; cx < CW; cx++) {
    const wx = (cx - CW / 2) * CS, wy = (cy - CH / 2) * CS;
    let isLand = islandH(wx, wy) > 0;
    for (const r of seaRocks) if (Math.hypot(wx - r.x, wy - r.y) < r.r * 0.8) isLand = true;
    if (isLand) { land[cy * CW + cx] = 1; coast[cy * CW + cx] = 0; }
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let cy = 1; cy < CH - 1; cy++) for (let cx = 1; cx < CW - 1; cx++) {
      const i = cy * CW + cx;
      coast[i] = Math.min(coast[i], coast[i - 1] + 1, coast[i - CW] + 1, coast[i - CW - 1] + 1.41, coast[i - CW + 1] + 1.41);
    }
    for (let cy = CH - 2; cy > 0; cy--) for (let cx = CW - 2; cx > 0; cx--) {
      const i = cy * CW + cx;
      coast[i] = Math.min(coast[i], coast[i + 1] + 1, coast[i + CW] + 1, coast[i + CW + 1] + 1.41, coast[i + CW - 1] + 1.41);
    }
  }
}
const coastAt = (wx, wy) => {
  const cx = Math.floor(wx / CS + CW / 2), cy = Math.floor(wy / CS + CH / 2);
  return cx < 0 || cy < 0 || cx >= CW || cy >= CH ? 99 : coast[cy * CW + cx];
};

// ------------------------------------------------------------------------------------ state
const WEATHER = {
  storm: { label: "Storm", rain: 1, lightning: true, ambient: 0.86, fog: { color: rgb(44, 58, 88), density: 0.5, height: 26, distance: 0.16 }, grade: { ...GRADE_PRESETS.moonlight, exposure: 1.12, contrast: 1.12, vignette: 0.3 }, beam: 0.9, sea: [16, 34, 58], wind: 1 },
  clear: { label: "Clear night", rain: 0, lightning: false, ambient: 0.85, fog: { color: rgb(30, 44, 74), density: 0.3, height: 18, distance: 0.1 }, grade: { ...GRADE_PRESETS.moonlight, exposure: 1.1, vignette: 0.3 }, beam: 0.8, sea: [14, 30, 56], wind: 0.35 },
  dusk: { label: "Dusk", rain: 0, lightning: false, ambient: 0.92, fog: { color: rgb(150, 120, 150), density: 0.22, height: 20, distance: 0.22 }, grade: { ...GRADE_PRESETS.sunset, saturation: 1.05, split: { shadow: [50, 40, 110], highlight: [255, 190, 130], amount: 0.14 } }, beam: 0.45, sea: [30, 56, 92], wind: 0.5 },
};
const state = {
  weather: "storm", lights: true, shadows: true, fog: true, beams: true, bloom: true, grade: true,
  upscale: 3, compare: false, split: 0.5, t: 0, flash: 0, strike: null, nextStrike: 3, camAuto: true,
};
let camTarget = { x: 0, y: 8 };

function setWeather(w) {
  state.weather = w;
  const W = WEATHER[w];
  scene.light = makeLight(LIGHT_DIR, SQUASH, { shading: w === "dusk" ? SHADING_PRESETS.dusk : NIGHT, ambient: w === "dusk" ? 1 : 0.9 });
  scene.background = rgb(...W.sea);
}

// ------------------------------------------------------------------------------------ particles
const RAIN_N = 900;
const rain = { x: new Float32Array(RAIN_N), y: new Float32Array(RAIN_N), z: new Float32Array(RAIN_N), splash: new Float32Array(RAIN_N) };
for (let i = 0; i < RAIN_N; i++) { rain.x[i] = (Math.random() - 0.5) * 420; rain.y[i] = (Math.random() - 0.5) * 360; rain.z[i] = Math.random() * 140; }
const smoke = [];
const spray = [];

// ------------------------------------------------------------------------------------ simulation
const boatPath = (t) => {
  const a = t * 0.07 + 1.2;
  return { x: Math.cos(a) * 118, y: Math.sin(a) * 92 + 6, yaw: a + Math.PI }; // nose follows the path
};
let beamAngle = 0;
const lightsOut = [];
const stats = { sceneMs: 0, lightMs: 0, postMs: 0, upMs: 0, frameMs: 0, lights: 0 };

function step(dt) {
  state.t += dt;
  const t = state.t, W = WEATHER[state.weather];
  beamAngle += dt * 0.85;
  // boat
  const p = boatPath(t), p2 = boatPath(t + 0.2);
  boat.x = p.x; boat.y = p.y; boat.yaw = Math.atan2(p2.x - p.x, -(p2.y - p.y));
  boat.pitch = Math.sin(t * 1.3) * 0.06 * (0.4 + W.wind); boat.roll = Math.sin(t * 0.9 + 1) * 0.09 * (0.4 + W.wind);
  boat.z = Math.sin(t * 1.6) * 0.8 - 1;
  // trees in the wind
  for (const tr of trees) { tr.ent.swayX = (Math.sin(t * 1.7 + tr.ph) * 0.8 + 1.2) * W.wind; tr.ent.swayY = Math.cos(t * 1.3 + tr.ph) * 0.4 * W.wind; }
  // rain
  if (W.rain) for (let i = 0; i < RAIN_N; i++) {
    if (rain.splash[i] > 0) { rain.splash[i] -= dt; if (rain.splash[i] <= 0) { rain.z[i] = 120 + Math.random() * 30; rain.x[i] = cam.x + (Math.random() - 0.5) * 420; rain.y[i] = cam.y + (Math.random() - 0.5) * 360; } continue; }
    rain.z[i] -= 190 * dt; rain.x[i] += 55 * W.wind * dt; rain.y[i] += 12 * dt;
    const ground = islandH(rain.x[i], rain.y[i]);
    if (rain.z[i] <= ground) { rain.z[i] = ground; rain.splash[i] = 0.12; }
  }
  // chimney smoke
  if (Math.random() < dt * 9) smoke.push({ x: COT.x + 7, y: COT.y - 2, z: COT.z + 19, age: 0, life: 2.5 + Math.random(), r: 2 + Math.random() * 1.5 });
  for (let i = smoke.length - 1; i >= 0; i--) { const s = smoke[i]; s.age += dt; s.x += (14 + 20 * W.wind) * dt; s.z += 6 * dt; if (s.age > s.life) smoke.splice(i, 1); }
  // spray on the sea rocks and the dock posts
  for (const r of seaRocks) if (Math.random() < dt * 3 * (0.3 + W.wind)) for (let k = 0; k < 14; k++) {
    const a = Math.random() * Math.PI * 2;
    spray.push({ x: r.x + Math.cos(a) * r.r, y: r.y + Math.sin(a) * r.r, z: 1, vx: Math.cos(a) * 20, vy: Math.sin(a) * 20, vz: 25 + Math.random() * 25, life: 0.8 });
  }
  for (let i = spray.length - 1; i >= 0; i--) { const s = spray[i]; s.life -= dt; s.vz -= 90 * dt; s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt; if (s.life <= 0 || s.z < 0) spray.splice(i, 1); }
  // lightning
  state.flash = Math.max(0, state.flash - dt * 3.2);
  if (W.lightning) {
    state.nextStrike -= dt;
    if (state.nextStrike <= 0) strike();
  }
  if (state.strike) { state.strike.age += dt; if (state.strike.age > 0.5) state.strike = null; }
  // camera: slow drift, or user drag
  if (state.camAuto) camTarget = { x: Math.sin(t * 0.06) * 30, y: 8 + Math.cos(t * 0.045) * 16 };
  cam.follow(camTarget.x, camTarget.y, dt);
}

function strike(at) {
  const a = Math.random() * Math.PI * 2, r = 70 + Math.random() * 90;
  const x = at ? at.x : cam.x + Math.cos(a) * r, y = at ? at.y : cam.y + Math.sin(a) * r * 0.6;
  // jagged bolt in world space, from high above down to the strike point
  const pts = [];
  let px = x + (Math.random() - 0.5) * 60, py = y - 30, pz = 230;
  for (let k = 0; k <= 14; k++) { const u = k / 14; pts.push([lerp(px, x, u) + (Math.random() - 0.5) * 14 * (1 - u), lerp(py, y, u), lerp(pz, 0, u)]); }
  state.strike = { x, y, pts, age: 0 };
  state.flash = 1;
  state.nextStrike = 4 + Math.random() * 7;
}

// ------------------------------------------------------------------------------------ rendering
const raw = new Uint32Array(AW * AH);
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

function drawSea(st, ox, oy) {
  const { buf32, zBuf } = st;
  const W = WEATHER[state.weather], t = state.t, sq = cam.squash, cosE = scene.light.cosE;
  const [sr, sg, sb] = W.sea;
  const amp = 0.5 + W.wind * 0.6;
  for (let sy = 0; sy < AH; sy++) {
    const wy = (sy - oy) / sq;
    const row = sy * AW;
    for (let sx = 0; sx < AW; sx++) {
      const i = row + sx, wx = sx - ox;
      const h1 = Math.sin(wx * 0.09 + wy * 0.03 + t * 1.4), h2 = Math.sin(wx * 0.04 - wy * 0.11 - t * 1.0), h3 = Math.sin((wx + wy) * 0.21 + t * 2.3);
      const h = (h1 * 0.5 + h2 * 0.7 + h3 * 0.22) * amp;
      const gx = (Math.cos(wx * 0.09 + wy * 0.03 + t * 1.4) * 0.045 + Math.cos(wx * 0.04 - wy * 0.11 - t * 1.0) * 0.028 + Math.cos((wx + wy) * 0.21 + t * 2.3) * 0.046) * amp;
      const gy = (Math.cos(wx * 0.09 + wy * 0.03 + t * 1.4) * 0.015 - Math.cos(wx * 0.04 - wy * 0.11 - t * 1.0) * 0.077 + Math.cos((wx + wy) * 0.21 + t * 2.3) * 0.046) * amp;
      let k = 0.85 + h * 0.12;
      let r = sr * k, g = sg * k, b = sb * k;
      const d = coastAt(wx, wy);
      if (d < 7) {
        const foam = Math.sin(d * 1.4 - t * 2.6 + noise(wx / 6, wy / 6, 2) * 3) * 0.5 + 0.5;
        const f = foam * (1 - d / 7);
        if (f > 0.55) { r = lerp(r, 190, 0.75); g = lerp(g, 206, 0.75); b = lerp(b, 222, 0.75); } else if (f > 0.4) { r = lerp(r, 120, 0.4); g = lerp(g, 140, 0.4); b = lerp(b, 166, 0.4); }
      } else if (h > 0.95 * amp && ((hash2(sx >> 1, (sy + (t * 6 | 0)) >> 1) & 7) === 0)) { r += 40; g += 46; b += 50; } // whitecaps
      const c = rgb(r, g, b);
      buf32[i] = c;
      zBuf[i] = wy * cosE;
      const nl = 1 / Math.sqrt(1 + gx * gx * 400 + gy * gy * 400);
      writeSurface(gb, i, c, Math.round(-gx * 20 * nl * 127), Math.round(-gy * 20 * nl * 127), Math.round(nl * 127));
    }
  }
}

function drawOverlay(st, ox, oy) {
  const sq = cam.squash, cosE = scene.light.cosE, sinE = scene.light.sinE, W = WEATHER[state.weather];
  // rain streaks; drops inside a beam catch the light
  if (W.rain) {
    const lamp = lampPos();
    const beams = beamDirs();
    for (let i = 0; i < RAIN_N; i++) {
      const x = rain.x[i], y = rain.y[i], z = rain.z[i];
      const sx = Math.round(ox + x), sy = Math.round(oy + y * sq - z);
      if (sx < 1 || sx >= AW - 2 || sy < 1 || sy >= AH - 3) continue;
      const d = y * cosE + z * sinE + 0.5;
      if (rain.splash[i] > 0) { st.setPixel(sx - 1, sy, rgb(150, 170, 200), d); st.setPixel(sx + 1, sy, rgb(150, 170, 200), d); continue; }
      let lit = 0;
      if (state.beams && state.lights) for (const b of beams) {
        const vx = x - lamp.x, vy = y - lamp.y, vz = z - lamp.z, len = Math.hypot(vx, vy, vz);
        if (len < 320 && (vx * b[0] + vy * b[1] + vz * b[2]) / len > 0.985) lit = 1;
      }
      const c = lit ? rgb(255, 252, 236) : rgb(132, 150, 178);
      st.setPixel(sx, sy, c, d); st.setPixel(sx - 1, sy - 1, c, d); if (lit) st.setPixel(sx - 2, sy - 2, c, d);
    }
  }
  // spray
  for (const s of spray) st.setPixel(Math.round(ox + s.x), Math.round(oy + s.y * sq - s.z), rgb(200, 214, 230), s.y * cosE + s.z * sinE + 0.5);
  // chimney smoke: dithered haze
  const { buf32, zBuf } = st;
  for (const s of smoke) {
    const u = s.age / s.life, r = s.r * (1 + u * 2), a0 = (1 - u) * 0.6;
    const cx = ox + s.x, cy = oy + s.y * sq - s.z, depth = s.y * cosE + s.z * sinE;
    for (let py = Math.max(0, cy - r | 0); py <= Math.min(AH - 1, cy + r | 0); py++) for (let px = Math.max(0, cx - r | 0); px <= Math.min(AW - 1, cx + r | 0); px++) {
      const d2 = ((px - cx) ** 2 + (py - cy) ** 2) / (r * r);
      if (d2 >= 1) continue;
      const i = py * AW + px;
      if (zBuf[i] > depth + 2 || a0 * (1 - d2) < BAYER[((py & 3) << 2) | (px & 3)]) continue;
      const b = buf32[i];
      buf32[i] = ((((b & 0xfefefe) >>> 1) + ((rgb(90, 92, 100) & 0xfefefe) >>> 1)) | 0xff000000) >>> 0;
    }
  }
  // lightning bolt (emissive, so bloom picks it up)
  if (state.strike && state.strike.age < 0.25) {
    const pts = state.strike.pts;
    for (let k = 0; k < pts.length - 1; k++) {
      const [x0, y0, z0] = pts[k], [x1, y1, z1] = pts[k + 1];
      const a = [ox + x0, oy + y0 * sq - z0], b = [ox + x1, oy + y1 * sq - z1];
      const n = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])));
      for (let s = 0; s <= n; s++) {
        const u = n ? s / n : 0, x = Math.round(lerp(a[0], b[0], u)), y = Math.round(lerp(a[1], b[1], u));
        if (x < 0 || x >= AW || y < 0 || y >= AH) continue;
        const i = y * AW + x;
        buf32[i] = rgb(236, 240, 255); st.emiBuf[i] = 1; zBuf[i] = 1e6;
      }
    }
  }
}

function lampPos() { return { x: LH.x, y: LH.y, z: LH.z + 43 }; }
function beamDirs() {
  const c = Math.cos(beamAngle), s = Math.sin(beamAngle);
  const n = (v) => { const l = Math.hypot(...v); return v.map((q) => q / l); };
  return [n([c, s, -0.07]), n([-c, -s, -0.07])];
}

function buildLights() {
  const W = WEATHER[state.weather], t = state.t;
  lightsOut.length = 0;
  if (!state.lights) return lightsOut;
  const lamp = lampPos();
  if (state.beams) for (const d of beamDirs()) lightsOut.push({ x: lamp.x, y: lamp.y, z: lamp.z, color: rgb(255, 244, 214), intensity: W.beam, radius: 300, dir: d, cone: 6, softness: 0.7, volumetric: (state.fog ? 5 : 3) * (W.beam / 0.9) });
  lightsOut.push({ x: lamp.x, y: lamp.y, z: lamp.z - 2, color: rgb(255, 226, 160), intensity: 0.9, radius: 46 });
  const flick = 0.85 + Math.sin(t * 17) * 0.06 + Math.sin(t * 7.3) * 0.08;
  lightsOut.push({ x: LANT.x, y: LANT.y, z: LANT.z + 11, color: rgb(255, 178, 90), intensity: 1.5 * flick, radius: 52, shadows: state.shadows });
  lightsOut.push({ x: COT.x + 4, y: COT.y - 3, z: COT.z + 6, color: rgb(255, 196, 120), intensity: 0.9, radius: 34, shadows: state.shadows });
  // boat masthead lantern, swinging with the boat
  const swing = Math.sin(t * 1.9) * 2.5;
  const bx = boat.x + Math.sin(boat.yaw) * -7, by = boat.y - Math.cos(boat.yaw) * -7;
  lightsOut.push({ x: bx + swing, y: by, z: 17, color: rgb(255, 214, 140), intensity: 1.2, radius: 44, shadows: state.shadows });
  if (state.flash > 0) {
    const sx = state.strike ? state.strike.x : cam.x, sy = state.strike ? state.strike.y : cam.y;
    lightsOut.push({ x: sx, y: sy, z: 160, color: rgb(200, 214, 255), intensity: 2.6 * state.flash, radius: 520, shadows: false });
  }
  return lightsOut;
}

let compareLast = false;
function post(st, view) {
  const t0 = performance.now();
  raw.set(st.buf32);
  const W = WEATHER[state.weather];
  const lights = buildLights();
  stats.lights = lights.length;
  if (state.lights || state.fog) {
    applyLighting(st, view, {
      ambient: state.lights ? W.ambient + state.flash * 0.9 : 1,
      lights,
      fog: state.fog ? W.fog : undefined,
      rim: state.lights ? { color: state.weather === "dusk" ? rgb(255, 190, 140) : rgb(150, 180, 255), intensity: 0.22, dir: [-1, -1] } : undefined,
      spill: state.lights ? { radius: 14, intensity: 1.3 } : undefined,
      volumetricSteps: 9,
    });
  } else gb.albedo.fill(0);
  const t1 = performance.now();
  if (state.bloom) applyBloom(st, { radius: 4, intensity: 1.1 });
  if (state.grade) applyGrade(st, W.grade);
  const t2 = performance.now();
  stats.lightMs = t1 - t0; stats.postMs = t2 - t1;
}
scene.postProcess = post;

const ups = { 2: createUpscaler({ factor: 2 }), 3: createUpscaler({ factor: 3 }), 4: createUpscaler({ factor: 4 }) };
const upsNear = { 2: createUpscaler({ factor: 2, method: "nearest" }), 3: createUpscaler({ factor: 3, method: "nearest" }), 4: createUpscaler({ factor: 4, method: "nearest" }) };
let compBuf = new Uint32Array(0);

function render() {
  const t0 = performance.now();
  scene.render({ onBeforeEntities: drawSea, onAfterOutlines: drawOverlay });
  const t1 = performance.now();
  const f = state.upscale;
  let out = stage.buf32, w = AW, h = AH;
  let rawOut = raw;
  if (f > 1) {
    out = ups[f].apply(stage.buf32, AW, AH).data;
    if (state.compare) rawOut = upsNear[f].apply(raw, AW, AH).data;
    w = AW * f; h = AH * f;
  }
  if (state.compare) {
    if (compBuf.length !== w * h) compBuf = new Uint32Array(w * h);
    compBuf.set(out);
    const sx = Math.round(state.split * w);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      compBuf.set(rawOut.subarray(row, row + sx), row);
      compBuf[row + sx] = 0xffffffff;
      if (sx + 1 < w) compBuf[row + sx + 1] = 0xffffffff;
    }
    out = compBuf;
  }
  const t2 = performance.now();
  if (view.width !== w) { view.width = w; view.height = h; img = vctx.createImageData(w, h); }
  img.data.set(new Uint8ClampedArray(out.buffer, out.byteOffset, w * h * 4));
  vctx.putImageData(img, 0, 0);
  stats.upMs = t2 - t1;
  stats.sceneMs = t1 - t0 - stats.lightMs - stats.postMs;
  stats.frameMs = performance.now() - t0;
}

// ------------------------------------------------------------------------------------ boot + loop
setWeather("storm");
cam.snap(0, 8);
const capture = new URLSearchParams(location.search).has("capture");
let last = performance.now(), acc = 0, fps = 0, fpsT = 0, frames = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now; acc += dt;
  while (acc >= 1 / 60) { step(1 / 60); acc -= 1 / 60; }
  render();
  frames++; fpsT += dt;
  if (fpsT > 0.5) { fps = frames / fpsT; frames = 0; fpsT = 0; }
  if (!capture) requestAnimationFrame(frame);
}
if (!capture) requestAnimationFrame(frame);

// camera drag + compare handle
{
  const stageEl = document.getElementById("stage");
  let drag = null;
  stageEl.addEventListener("pointerdown", (e) => {
    const r = view.getBoundingClientRect(), u = (e.clientX - r.left) / r.width;
    const onHandle = state.compare && Math.abs(u - state.split) < 0.06;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, handle: onHandle, cx: camTarget.x, cy: camTarget.y, moved: false };
    stageEl.setPointerCapture(e.pointerId);
  });
  stageEl.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const r = view.getBoundingClientRect();
    if (drag.handle) { state.split = clamp((e.clientX - r.left) / r.width, 0.02, 0.98); return; }
    const k = AW / r.width;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) { drag.moved = true; state.camAuto = false; }
    camTarget = { x: clamp(drag.cx - (e.clientX - drag.x) * k, -120, 120), y: clamp(drag.cy - (e.clientY - drag.y) * k / SQUASH, -100, 110) };
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && !drag.handle && WEATHER[state.weather].lightning) {
      // tap: lightning where you tapped
      const r = view.getBoundingClientRect();
      const sx = (e.clientX - r.left) / r.width * AW, sy = (e.clientY - r.top) / r.height * AH;
      strike({ x: sx - AW / 2 + cam.x, y: (sy - AH / 2) / SQUASH + cam.y });
    }
    drag = null;
  };
  stageEl.addEventListener("pointerup", end);
  stageEl.addEventListener("pointercancel", end);
}

// ------------------------------------------------------------------------------------ model viewer: detail + upscale
function initViewer() {
  const a = document.getElementById("mvPlain"), b = document.getElementById("mvSharp");
  if (!a || !b) return [];
  const orbit = { t: 0 };
  const lightPost = (stg, v) => {
    orbit.t += 1 / 60;
    const r = 30;
    applyLighting(stg, v, {
      ambient: 0.75,
      lights: [{ x: Math.cos(orbit.t * 1.3) * r * 0.6, y: Math.sin(orbit.t * 1.3) * r * 0.6, z: 30 + Math.sin(orbit.t * 0.7) * 14, color: rgb(255, 190, 110), radius: 60, intensity: 1.3, shadows: true }],
      rim: { color: rgb(140, 170, 255), intensity: 0.3, dir: [1, -1] },
    });
    applyBloom(stg, { radius: 3 });
  };
  const common = { volume: lighthouseVol, size: [40, 76], autoSpin: 0.5, pitch: 0.12, interactive: { drag: true, tilt: false }, background: "#0e1322", shading: NIGHT, outline: "#06080f", shadow: false };
  // gbuffer must be on before the first frame draws: enable from inside the first postProcess and redraw.
  const plain = createSpriteStack(a, { ...common, scale: 4, postProcess: (s, v) => { enableGBuffer(s); lightPost(s, v); } });
  const sharp = createSpriteStack(b, { ...common, scale: 4, detail: 2, upscale: createUpscaler({ factor: 2 }), postProcess: (s, v) => { enableGBuffer(s); lightPost(s, v); } });
  return [plain, sharp];
}
const viewers = initViewer();

// ------------------------------------------------------------------------------------ public API
window.storm = {
  state, stats, step, render, setWeather, strike, WEATHER,
  get fps() { return fps; },
  get view() { return view; },
  info() {
    let voxels = 0, ents = 0;
    for (const e of scene.list()) { ents++; if (e.volume) voxels += e.volume.occCount; }
    return { voxels, ents, rain: WEATHER[state.weather].rain ? RAIN_N : 0, lights: stats.lights };
  },
  viewers,
  setCam(x, y) { state.camAuto = false; camTarget = { x, y }; cam.snap(x, y); },
  autoCam() { state.camAuto = true; },
};
