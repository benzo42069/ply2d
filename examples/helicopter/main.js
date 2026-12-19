// ply2d helicopter rotor-wash demo: a voxel helicopter over procedural grass, snow or sand.
// Everything is drawn on a plain 2D canvas (no WebGL): ground and grass blades are written straight
// into the ply2d stage before the voxel entities, so blades depth-test against trees and rocks.
import { createVolume, MAT_MATTE, MAT_GLASS, MAT_SATIN, MAT_CHROME, packRgba, rotZXY, makeLight, createSpriteStack, encodeStrip } from "../../dist/index.js";
import { createScene } from "../../dist/scene.js";
import { createDebris } from "../../dist/fx.js";
import { editVolume } from "../../dist/edit.js";
import { computeAO, createShading, SHADING_PRESETS } from "../../dist/shading.js";
import { applyBloom } from "../../dist/post.js";
import { createFlipbook } from "../../dist/anim.js";

// ------------------------------------------------------------------------------------ setup
const AW = 288, AH = 180;
const SQUASH = 0.68;
const LIGHT = [-0.52, -0.40, 0.75];
const SHADOW_DX = 0.52 / 0.75, SHADOW_DY = 0.40 / 0.75; // ground offset per unit of height
const FW = 1200, FH = 900; // field size in world units (1 unit = 1 art pixel horizontally)
const HX = FW / 2, HY = FH / 2;
const CELL = 2.5; // grass blade grid spacing
const DS = 4; // snow-disturbance map resolution (world units per cell)
const DW = FW / DS, DH = FH / DS;

const view = document.getElementById("view");
view.width = AW; view.height = AH;
const vctx = view.getContext("2d");
const img = vctx.createImageData(AW, AH);

const scene = createScene(AW, AH, { background: packRgba(0, 0, 0), shadows: false, outline: true });
const cam = scene.camera;
const stage = scene.stage;
const debris = createDebris({ max: 3000, life: 1.8, size: 1, seed: 7 });

const NIGHT_SHADING = createShading({
  name: "night", bands: [0.34, 0.46, 0.62, 0.8], saturation: 0.75,
  hueShift: { shadow: [24, 34, 100], highlight: [150, 180, 255], strength: 0.65 },
});

// ------------------------------------------------------------------------------------ utils
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const hash2 = (x, y) => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};
let seed = 1;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
const unpack = (c) => [c & 255, (c >>> 8) & 255, (c >>> 16) & 255];
const mixCol = (a, b, t) => { const A = unpack(a), B = unpack(b); return packRgba(lerp(A[0], B[0], t), lerp(A[1], B[1], t), lerp(A[2], B[2], t)); };
const rgb = (r, g, b) => packRgba(r, g, b);

// Smooth value noise for terrain textures.
function valueNoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const h = (a, b) => (hash2(a + s * 131, b - s * 71) & 65535) / 65535;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}
const fbm = (x, y, s) => valueNoise(x / 90, y / 90, s) * 0.55 + valueNoise(x / 30, y / 30, s + 1) * 0.3 + valueNoise(x / 9, y / 9, s + 2) * 0.15;

// ------------------------------------------------------------------------------------ voxel models
function ellipsoid(vb, cx, cy, cz, rx, ry, rz, color, mat, keep = () => true) {
  for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++)
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2;
        if (d <= 1 && keep(x, y, z)) vb.set(x, y, z, typeof color === "function" ? color(x, y, z) : color, mat);
      }
}

const HELI = { w: 17, l: 48, h: 18, pivot: [8, 23.5, 0], hub: [8, 20, 17] };
const RED = [214, 52, 46], RED_D = [170, 36, 38], WHITE = [238, 238, 232], GLASS = [70, 132, 186], DARK = [40, 42, 50], GREY = [120, 126, 136];

/** Helicopter body. `phase` 0..2 = tail-rotor blade angle, `strobe` = tail beacon on. */
function makeHeli(phase, strobe) {
  const vb = createVolume(HELI.w, HELI.l, HELI.h);
  // skids + struts
  for (const x of [3, 13]) {
    vb.fillBox(x, 9, 0, x, 36, 0, GREY, MAT_CHROME);
    vb.set(x, 8, 1, GREY, MAT_CHROME); vb.set(x, 7, 2, GREY, MAT_CHROME);
    for (const y of [13, 31]) vb.fillBox(x, y, 1, x, y, 4, DARK, MAT_SATIN);
  }
  // cabin
  ellipsoid(vb, 8, 19, 8.5, 6.2, 12.5, 5.2, (x, y, z) => (z >= 6 && z <= 7 ? WHITE : z < 6 ? RED_D : RED), MAT_SATIN, (x, y, z) => z >= 4);
  // cockpit glass (front upper part) and side windows
  ellipsoid(vb, 8, 19, 8.5, 6.3, 12.6, 5.3, GLASS, MAT_GLASS, (x, y, z) => z >= 8 && y <= 12);
  for (const x of [2, 14]) vb.fillBox(x, 15, 9, x, 21, 10, GLASS, MAT_GLASS);
  // engine deck, exhaust and mast
  vb.fillBox(5, 15, 12, 11, 27, 13, WHITE, MAT_SATIN);
  vb.fillBox(6, 25, 13, 10, 28, 14, GREY, MAT_SATIN);
  vb.fillBox(7, 28, 13, 9, 29, 13, DARK);
  vb.fillCylinder(8, 20, 14, 17, 1.2, DARK, MAT_CHROME);
  // tail boom (tapering tube along +y)
  for (let y = 29; y <= 45; y++) {
    const r = lerp(2.4, 1.2, (y - 29) / 16);
    for (let z = 6; z <= 14; z++) for (let x = 4; x <= 12; x++) if ((x - 8) ** 2 + (z - 10) ** 2 <= r * r) vb.set(x, y, z, y % 6 < 3 ? RED : WHITE, MAT_SATIN);
  }
  // fin + stabiliser
  vb.fillBox(8, 42, 10, 8, 46, 15, RED, MAT_SATIN);
  vb.fillBox(8, 43, 16, 8, 45, 16, WHITE, MAT_SATIN);
  vb.fillBox(4, 39, 10, 12, 40, 10, WHITE, MAT_SATIN);
  // tail rotor: two blades in the y-z plane on the right of the fin
  const a = (phase / 3) * Math.PI;
  for (let t = -4; t <= 4; t += 0.5) vb.set(10, 44 + Math.cos(a) * t, 13 + Math.sin(a) * t, DARK);
  vb.set(9, 44, 13, GREY, MAT_CHROME);
  // navigation lights: red port (-x), green starboard (+x), white tail strobe, belly light
  vb.set(3, 39, 11, [255, 40, 40], MAT_MATTE, true);
  vb.set(13, 39, 11, [40, 255, 90], MAT_MATTE, true);
  if (strobe) vb.set(8, 46, 17, [255, 255, 255], MAT_MATTE, true);
  else vb.set(8, 46, 17, [150, 150, 150]);
  vb.fillBox(7, 9, 4, 9, 10, 4, [255, 244, 210], MAT_MATTE, true);
  const vol = vb.build({ normals: true, name: "helicopter", pivot: HELI.pivot });
  return computeAO(vol, { strength: 0.8 });
}

/** Four-blade main rotor (61 x 61 x 2) with yellow tips. */
function makeRotor() {
  const R = 30, vb = createVolume(2 * R + 1, 2 * R + 1, 2);
  for (let b = 0; b < 4; b++) {
    const a = (b / 4) * Math.PI * 2 + 0.2;
    const ca = Math.cos(a), sa = Math.sin(a);
    for (let t = 2; t <= R; t += 0.5) for (const w of [-0.5, 0.5]) {
      const x = R + ca * t - sa * w, y = R + sa * t + ca * w;
      vb.set(x, y, 1, t > R - 3 ? [236, 196, 40] : [38, 40, 48], MAT_SATIN);
    }
  }
  vb.fillCylinder(R, R, 0, 1, 2.2, GREY, MAT_CHROME);
  return vb.build({ normals: true, name: "rotor", pivot: [R, R, 0] });
}

/** Pine tree; with `snowy`, top surfaces get snow voxels (returned so the wash can blow them off). */
function makePine(s, snowy) {
  const H = 18 + Math.floor(s * 10), R = 5 + s * 2.5, W = Math.ceil(R) * 2 + 3;
  const c = (W - 1) / 2;
  const vb = createVolume(W, W, H + 1);
  vb.fillCylinder(c, c, 0, 4, 1.3, [96, 62, 40]);
  for (let z = 3; z <= H; z++) {
    const k = (H - z) / (H - 3);
    const tier = ((z - 3) % 5) / 5;
    const r = Math.max(0.6, R * k * (1 - tier * 0.45) + 0.6);
    const g = 70 + ((z * 37) % 30);
    vb.fillCylinder(c, c, z, z, r, [34, g, 52]);
  }
  const snow = [];
  if (snowy) {
    vb.recolor((x, y, z) => {
      if (z >= 4 && !vb.get(x, y, z + 1)) { snow.push([x, y, z]); return { color: [236, 242, 250] }; }
    });
  }
  const vol = computeAO(vb.build({ normals: true, name: "pine" }), { strength: 0.9 });
  return { vol, snow, height: H };
}

function makeBroadleaf(s) {
  const R = 7 + s * 3, W = Math.ceil(R) * 2 + 3, c = (W - 1) / 2, H = Math.ceil(R * 2 + 7);
  const vb = createVolume(W, W, H);
  vb.fillCylinder(c, c, 0, 7, 1.4, [104, 70, 44]);
  ellipsoid(vb, c, c, 7 + R * 0.9, R, R, R * 0.85, (x, y, z) => {
    const n = hash2(x * 7 + z, y * 13 - z) % 100;
    return n < 15 ? [92, 150, 60] : n < 55 ? [64, 124, 50] : [48, 104, 44];
  });
  return { vol: computeAO(vb.build({ normals: true, name: "tree" }), { strength: 0.9 }), snow: [], height: H };
}

function makeRock(s, snowy, tint) {
  const R = 3 + s * 4, W = Math.ceil(R) * 2 + 2, c = (W - 1) / 2;
  const vb = createVolume(W, W, Math.ceil(R * 1.3) + 1);
  ellipsoid(vb, c, c, 0, R, R * 0.8, R * 1.1, (x, y, z) => {
    const n = (hash2(x * 3, y * 5 + z) % 30) - 15;
    return [tint[0] + n, tint[1] + n, tint[2] + n];
  }, MAT_MATTE, (x, y, z) => valueNoise(x / 2.2, y / 2.2 + z, 9) > 0.18);
  const snow = [];
  if (snowy) vb.recolor((x, y, z) => { if (z >= 1 && !vb.get(x, y, z + 1)) { snow.push([x, y, z]); return { color: [236, 242, 250] }; } });
  return { vol: computeAO(vb.build({ normals: true, name: "rock" }), { strength: 1 }), snow, height: Math.ceil(R * 1.1) };
}

function makeCactus(s) {
  const H = 14 + Math.floor(s * 8), vb = createVolume(11, 5, H + 1);
  const G = [70, 138, 72], G2 = [56, 116, 60];
  vb.fillCylinder(5, 2, 0, H, 1.6, G);
  const a1 = 5 + Math.floor(s * 4);
  vb.fillBox(1, 2, a1, 4, 2, a1 + 1, G2); vb.fillCylinder(1.5, 2, a1, a1 + 6, 1.1, G2);
  const a2 = 8 + Math.floor(s * 3);
  vb.fillBox(6, 2, a2, 9, 2, a2 + 1, G2); vb.fillCylinder(9, 2, a2, a2 + 5, 1.1, G2);
  return { vol: computeAO(vb.build({ normals: true, name: "cactus" }), { strength: 0.8 }), snow: [], height: H };
}

function makePadLight(color) {
  return createVolume(2, 2, 2).fillBox(0, 0, 0, 1, 1, 0, [60, 62, 70]).fillBox(0, 0, 1, 1, 1, 1, color, MAT_MATTE, true).build({ normals: true, name: "pad light" });
}

// Helicopter frames: 3 tail-rotor phases x strobe off/on, driven by a ply2d/anim flipbook.
const heliVols = [0, 1, 2].map((p) => makeHeli(p, false)).concat([0, 1, 2].map((p) => makeHeli(p, true)));
const tailFlip = createFlipbook({ frames: heliVols.slice(0, 3), durations: 28 });
let strobe = false;
const heliFrames = {
  get volume() { return heliVols[tailFlip.frame + (strobe ? 3 : 0)]; },
  get playing() { return true; },
  update(dt) { return tailFlip.update(dt); },
};
const rotorVol = makeRotor();

// Voxel lists for the projected ground shadow.
function voxelList(vol) {
  const out = [];
  const { w, l, h, strideZ, voxId, pivot } = vol;
  for (let z = 0; z < h; z++) for (let y = 0; y < l; y++) for (let x = 0; x < w; x++) {
    if (voxId[z * strideZ + y * w + x]) out.push(x - pivot[0], y - pivot[1], z - pivot[2]);
  }
  return new Float32Array(out);
}
const heliPts = voxelList(heliVols[0]);
const rotorPts = voxelList(rotorVol);

// ------------------------------------------------------------------------------------ world state
const MODES = {
  grass: { name: "Grass" }, snow: { name: "Snow" }, sand: { name: "Sand" },
};
const TIMES = {
  day: { ambient: 1, tint: [1, 1, 1], shading: SHADING_PRESETS.warm, lightAmb: 1 },
  dusk: { ambient: 0.86, tint: [1.04, 0.9, 0.84], shading: SHADING_PRESETS.dusk, lightAmb: 0.92 },
  night: { ambient: 0.42, tint: [0.62, 0.74, 1.15], shading: NIGHT_SHADING, lightAmb: 0.75 },
};
const state = {
  mode: "grass", time: "day", glow: true, exploded: false, autopilot: true,
  t: 0,
};

let baseTex = new Uint32Array(FW * FH); // ground colour per world unit
let underTex = new Uint32Array(FW * FH); // what the snow covers
let grassMask = new Uint8Array(FW * FH); // blade height scale (0 = bare)
const disturb = new Float32Array(DW * DH); // snow blown away (0..1)

const PAD = { x: 0, y: 0, r: 26 };
const heli = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0.6, yawRate: 0, pitch: 0, roll: 0, rpm: 0, rotorAngle: 0, targetAlt: 0 };
let heliEnt, rotorEnt;
let props = [];

function buildGround() {
  const m = state.mode;
  for (let ty = 0; ty < FH; ty++) {
    const wy = ty - HY;
    for (let tx = 0; tx < FW; tx++) {
      const wx = tx - HX, i = ty * FW + tx;
      const n = fbm(wx, wy, m === "sand" ? 5 : 3);
      const n2 = valueNoise(wx / 4, wy / 4, 11);
      // a dirt track curving through the field
      const track = Math.abs(wy - Math.sin(wx / 140) * 90 - 120) < 7 + n * 6;
      const padD = Math.hypot(wx - PAD.x, wy - PAD.y);
      let c, under = 0, mask = 0;
      if (m === "grass") {
        const g = n * 0.8 + n2 * 0.2;
        c = rgb(52 + g * 40, 92 + g * 46, 40 + g * 20);
        mask = clamp(Math.round((0.55 + n * 0.7) * 255), 0, 255);
        if (track) { c = rgb(128 + n2 * 30, 104 + n2 * 22, 72 + n2 * 14); mask = 0; }
      } else if (m === "snow") {
        const s = 0.9 + n * 0.1 + (n2 > 0.93 ? 0.06 : 0);
        c = rgb(222 * s, 230 * s, 242 * s);
        under = rgb(72 + n * 40, 82 + n * 34, 64 + n * 20);
        mask = n2 > 0.7 ? 140 : 0; // dry stalks poking through
        if (track) { c = rgb(196, 204, 220); under = rgb(110, 96, 80); }
      } else {
        const dune = Math.sin(wx / 23 + Math.sin(wy / 37) * 2 + n * 4) * 0.5 + 0.5;
        c = rgb(214 + dune * 18 - n * 20, 178 + dune * 16 - n * 18, 120 + dune * 10 - n * 16);
        mask = n2 > 0.86 && n > 0.45 ? 170 : 0; // sparse dry tufts
        if (track) { c = rgb(186, 150, 104); mask = 0; }
      }
      // helipad: concrete disc, yellow ring, white H
      if (padD < PAD.r + 3) {
        mask = 0;
        c = padD > PAD.r ? rgb(70, 72, 78) : rgb(150 + n2 * 14, 150 + n2 * 14, 156 + n2 * 14);
        if (padD > PAD.r - 3 && padD <= PAD.r - 1) c = rgb(236, 196, 52);
        const hx = Math.abs(wx - PAD.x), hy = Math.abs(wy - PAD.y);
        if ((hx >= 7 && hx <= 10 && hy <= 11) || (hx < 7 && hy <= 1.5)) c = rgb(244, 244, 240);
        under = c;
      }
      baseTex[i] = c; underTex[i] = under || c; grassMask[i] = mask;
    }
  }
  disturb.fill(0);
}

function clearProps() {
  for (const p of props) scene.remove(p.ent.id);
  props = [];
}

function buildProps() {
  clearProps();
  seed = state.mode === "snow" ? 99 : state.mode === "sand" ? 7 : 42;
  // Clusters near the autopilot route so the low passes hit them, plus scattered extras.
  const clusters = [[-70, 205], [-200, -170], [250, 150], [200, -90], [-300, 60], [80, -230], [-120, 330], [380, -20]];
  const spots = [];
  for (const [cx, cy] of clusters) for (let k = 0; k < 4; k++) spots.push([cx + (rnd() - 0.5) * 70, cy + (rnd() - 0.5) * 50]);
  for (let k = 0; k < 22; k++) spots.push([(rnd() - 0.5) * (FW - 120), (rnd() - 0.5) * (FH - 120)]);
  let n = 0;
  for (const [x, y] of spots) {
    if (Math.hypot(x - PAD.x, y - PAD.y) < PAD.r + 22) continue;
    const s = rnd();
    let m;
    if (state.mode === "grass") m = rnd() < 0.55 ? makeBroadleaf(s) : rnd() < 0.7 ? makePine(s, false) : makeRock(s, false, [128, 126, 120]);
    else if (state.mode === "snow") m = rnd() < 0.8 ? makePine(s, true) : makeRock(s, true, [110, 112, 120]);
    else m = rnd() < 0.5 ? makeCactus(s) : makeRock(s, false, [170, 112, 76]);
    const ent = scene.add({ id: `prop${n++}`, volume: m.vol, x, y, yaw: rnd() * Math.PI * 2, radius: 6 });
    props.push({ ent, vol: m.vol, snow: m.snow, height: m.height, editor: null, dirty: false, phase: rnd() * 6, broad: m.vol.name === "tree" });
  }
  // pad lights
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const ent = scene.add({ id: `padlight${k}`, volume: makePadLight(k % 2 ? [90, 255, 120] : [255, 230, 90]), x: PAD.x + Math.cos(a) * (PAD.r + 4), y: PAD.y + Math.sin(a) * (PAD.r + 4) });
    props.push({ ent, vol: ent.volume, snow: [], height: 2, light: true });
  }
}

function setMode(m) {
  state.mode = m;
  buildGround();
  buildProps();
  particles.n = 0; clouds.length = 0; debris.clear();
}
function setTime(t) {
  state.time = t;
  const T = TIMES[t];
  scene.light = makeLight(LIGHT, SQUASH, { shading: T.shading, ambient: T.lightAmb });
}

// ------------------------------------------------------------------------------------ particles
const PMAX = 4000;
const particles = {
  n: 0, x: new Float32Array(PMAX), y: new Float32Array(PMAX), z: new Float32Array(PMAX),
  vx: new Float32Array(PMAX), vy: new Float32Array(PMAX), vz: new Float32Array(PMAX),
  life: new Float32Array(PMAX), col: new Uint32Array(PMAX), grav: new Float32Array(PMAX),
};
function spawnP(x, y, z, vx, vy, vz, life, col, grav) {
  const P = particles;
  let i = P.n < PMAX ? P.n++ : (Math.random() * PMAX) | 0;
  P.x[i] = x; P.y[i] = y; P.z[i] = z; P.vx[i] = vx; P.vy[i] = vy; P.vz[i] = vz; P.life[i] = life; P.col[i] = col; P.grav[i] = grav;
}
const clouds = [];

// ------------------------------------------------------------------------------------ controls
const keys = new Set();
addEventListener("keydown", (e) => { if (e.target instanceof HTMLInputElement) return; keys.add(e.code); if (/Arrow|Key[WASDQE]|Space|Shift/.test(e.code)) { manual(); e.preventDefault(); } });
addEventListener("keyup", (e) => keys.delete(e.code));
const joy = { x: 0, y: 0, up: 0 };
function manual() { if (state.autopilot) { state.autopilot = false; onUi?.(); } }
let onUi = null;

// ------------------------------------------------------------------------------------ autopilot
const ROUTE = [
  { hold: 1.4, alt: 0 },
  { x: 0, y: 0, alt: 44 },
  { x: 190, y: -60, alt: 46 },
  { x: 250, y: 140, alt: 20 },
  { x: -70, y: 210, alt: 13 },
  { x: -290, y: 60, alt: 38 },
  { x: -200, y: -170, alt: 15 },
  { x: 60, y: -120, alt: 34 },
  { x: 0, y: 0, alt: 26 },
  { land: true },
];
let routeIdx = 0, holdT = 0;
function autopilot(dt) {
  const s = ROUTE[routeIdx];
  let tx = heli.x, ty = heli.y, alt = heli.z;
  if (s.hold !== undefined) {
    holdT += dt; alt = s.alt; tx = PAD.x; ty = PAD.y;
    if (holdT > s.hold) { holdT = 0; routeIdx++; }
  } else if (s.land) {
    tx = PAD.x; ty = PAD.y;
    const d = Math.hypot(heli.x - tx, heli.y - ty);
    alt = d < 6 ? 0 : 26;
    if (heli.z < 0.3 && d < 6) { routeIdx = 0; holdT = 0; }
  } else {
    tx = s.x; ty = s.y; alt = s.alt;
    if (Math.hypot(heli.x - tx, heli.y - ty) < 14 && Math.abs(heli.z - alt) < 12) routeIdx++;
  }
  const dx = tx - heli.x, dy = ty - heli.y, d = Math.hypot(dx, dy);
  const sp = Math.min(78, d * 1.1);
  return { vx: d > 0.01 ? (dx / d) * sp : 0, vy: d > 0.01 ? (dy / d) * sp : 0, alt };
}

// ------------------------------------------------------------------------------------ simulation
const stats = { blades: 0, groundMs: 0, sceneMs: 0, frameMs: 0, snowBlown: 0 };
let ws = { gx: 0, gy: 0, I: 0, R: 30 };

function step(dt) {
  state.t += dt;
  const t = state.t;
  // --- input / autopilot
  let want;
  if (state.autopilot) want = autopilot(dt);
  else {
    const kx = (keys.has("KeyD") || keys.has("ArrowRight") ? 1 : 0) - (keys.has("KeyA") || keys.has("ArrowLeft") ? 1 : 0);
    const ky = (keys.has("KeyS") || keys.has("ArrowDown") ? 1 : 0) - (keys.has("KeyW") || keys.has("ArrowUp") ? 1 : 0);
    const ix = clamp(kx + joy.x, -1, 1), iy = clamp(ky + joy.y, -1, 1);
    const up = (keys.has("Space") || keys.has("KeyE") ? 1 : 0) - (keys.has("ShiftLeft") || keys.has("ShiftRight") || keys.has("KeyQ") ? 1 : 0) + joy.up;
    heli.targetAlt = clamp(heli.targetAlt + up * 40 * dt, 0, 110);
    want = { vx: ix * 80, vy: iy * 80, alt: heli.targetAlt };
  }
  heli.targetAlt = want.alt;
  // --- flight model
  heli.rpm = Math.min(1, heli.rpm + dt * 0.7);
  const grounded = heli.z < 0.4 && want.alt < 0.5;
  const k = 1 - Math.exp(-1.7 * dt);
  const ax = (grounded ? 0 : want.vx - heli.vx) * k, ay = (grounded ? 0 : want.vy - heli.vy) * k;
  heli.vx += ax; heli.vy += ay;
  if (grounded) { heli.vx *= 0.8; heli.vy *= 0.8; }
  heli.x = clamp(heli.x + heli.vx * dt, -HX + 60, HX - 60);
  heli.y = clamp(heli.y + heli.vy * dt, -HY + 60, HY - 60);
  heli.vz += ((want.alt - heli.z) * 2.6 - heli.vz * 2.6) * dt;
  heli.z = Math.max(0, heli.z + heli.vz * dt);
  if (heli.z === 0 && heli.vz < 0) heli.vz = 0;
  const speed = Math.hypot(heli.vx, heli.vy);
  if (speed > 10) {
    const target = Math.atan2(heli.vx, -heli.vy);
    let dy = target - heli.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const rate = clamp(dy * 2.4, -1.8, 1.8);
    heli.yawRate = lerp(heli.yawRate, rate, 1 - Math.exp(-6 * dt));
  } else heli.yawRate *= Math.exp(-5 * dt);
  heli.yaw += heli.yawRate * dt;
  const fx_ = Math.sin(heli.yaw), fy_ = -Math.cos(heli.yaw);
  const vFwd = heli.vx * fx_ + heli.vy * fy_;
  const aFwd = (ax * fx_ + ay * fy_) / Math.max(dt, 1e-3);
  const targetPitch = grounded ? 0 : clamp(vFwd * 0.0032 + aFwd * 0.004, -0.32, 0.38);
  const targetRoll = grounded ? 0 : clamp(heli.yawRate * 0.28, -0.4, 0.4);
  heli.pitch = lerp(heli.pitch, targetPitch, 1 - Math.exp(-4 * dt));
  heli.roll = lerp(heli.roll, targetRoll, 1 - Math.exp(-4 * dt));
  const bob = heli.z > 1 ? Math.sin(t * 1.7) * 0.5 : 0;
  heli.rotorAngle += heli.rpm * 27 * dt;
  strobe = (t % 1.2) < 0.09;
  heliFrames.update(dt);

  // place entities
  heliEnt.x = heli.x; heliEnt.y = heli.y; heliEnt.z = heli.z + bob;
  heliEnt.yaw = heli.yaw; heliEnt.pitch = heli.pitch; heliEnt.roll = heli.roll;
  const M = rotZXY(heli.yaw, heli.pitch, heli.roll);
  const hl = [HELI.hub[0] - HELI.pivot[0], HELI.hub[1] - HELI.pivot[1], HELI.hub[2] - HELI.pivot[2]];
  const spread = state.exploded ? 2.6 : 1;
  rotorEnt.x = heli.x + M[0] * hl[0] + M[1] * hl[1] + M[2] * hl[2];
  rotorEnt.y = heli.y + M[3] * hl[0] + M[4] * hl[1] + M[5] * hl[2];
  rotorEnt.z = heliEnt.z + (M[6] * hl[0] + M[7] * hl[1] + M[8] * hl[2]) * spread + (spread - 1) * 6;
  rotorEnt.yaw = heli.yaw + heli.rotorAngle; rotorEnt.pitch = heli.pitch; rotorEnt.roll = heli.roll;
  heliEnt.sliceSpread = spread; rotorEnt.sliceSpread = state.exploded ? 2 : 1;

  // --- rotor wash
  const I = heli.rpm * Math.pow(clamp(1 - heli.z / 95, 0, 1), 1.3);
  const R = 28 + heli.z * 0.7;
  ws = { gx: heli.x, gy: heli.y, I, R };
  const mode = state.mode;
  const amb = TIMES[state.time].ambient;
  const dim = (c) => { const [r, g, b] = unpack(c); const T = TIMES[state.time].tint; return packRgba(r * amb * T[0], g * amb * T[1], b * amb * T[2]); };

  // spray particles from the ground ring
  const rate = I * (mode === "snow" ? 1100 : mode === "sand" ? 650 : 160);
  let nSpawn = rate * dt;
  while (nSpawn > 0) {
    if (nSpawn < 1 && Math.random() > nSpawn) break;
    nSpawn--;
    const a = Math.random() * Math.PI * 2, r = R * (0.25 + Math.random() * 0.85);
    const x = heli.x + Math.cos(a) * r, y = heli.y + Math.sin(a) * r;
    if (x < -HX || x >= HX || y < -HY || y >= HY) continue;
    const ti = ((y + HY) | 0) * FW + ((x + HX) | 0);
    let col;
    if (mode === "snow") col = Math.random() < 0.8 ? rgb(240, 245, 252) : rgb(200, 214, 236);
    else if (mode === "sand") col = mixCol(baseTex[ti], rgb(240, 220, 170), Math.random() * 0.5);
    else col = grassMask[ti] ? (Math.random() < 0.7 ? rgb(110, 168, 70) : rgb(196, 190, 96)) : rgb(150, 126, 92);
    const out = 40 + Math.random() * 60;
    const sw = (Math.random() - 0.3) * 30;
    spawnP(x, y, 0.5, Math.cos(a) * out - Math.sin(a) * sw, Math.sin(a) * out + Math.cos(a) * sw, 12 + Math.random() * (mode === "grass" ? 30 : 46),
      0.7 + Math.random() * (mode === "snow" ? 1.6 : 1.0), dim(col), mode === "snow" ? 26 : mode === "sand" ? 40 : 70);
  }
  // dust / snow clouds (soft fx discs)
  if (mode !== "grass") {
    let nc = I * (mode === "sand" ? 36 : mode === "snow" ? 26 : 8) * dt;
    while (nc > 0) {
      if (nc < 1 && Math.random() > nc) break;
      nc--;
      const a = Math.random() * Math.PI * 2, r = R * (0.5 + Math.random() * 0.6);
      clouds.push({ x: heli.x + Math.cos(a) * r, y: heli.y + Math.sin(a) * r, z: 2, vx: Math.cos(a) * 34, vy: Math.sin(a) * 34, age: 0, life: 1.1 + Math.random() * 1.2, r: 4 + Math.random() * 5 });
    }
  }
  // ambient snowfall
  if (mode === "snow") {
    let nf = 70 * dt;
    while (nf-- > 0) spawnP(cam.x + (Math.random() - 0.5) * 380, cam.y + (Math.random() - 0.5) * 380, 90 + Math.random() * 40, 6, 3, -12, 8, dim(rgb(246, 248, 255)), 0);
  }
  // integrate particles: drag, gravity, wash push, ground bounce
  const P = particles;
  const dragK = Math.exp(-1.6 * dt);
  for (let i = 0; i < P.n; i++) {
    P.life[i] -= dt;
    if (P.life[i] <= 0 || P.z[i] < -1) { const L = --P.n; if (i !== L) { P.x[i] = P.x[L]; P.y[i] = P.y[L]; P.z[i] = P.z[L]; P.vx[i] = P.vx[L]; P.vy[i] = P.vy[L]; P.vz[i] = P.vz[L]; P.life[i] = P.life[L]; P.col[i] = P.col[L]; P.grav[i] = P.grav[L]; } i--; continue; }
    const dx = P.x[i] - heli.x, dy = P.y[i] - heli.y, d = Math.hypot(dx, dy) + 0.01;
    if (I > 0.02 && d < R * 2.2 && P.z[i] < heli.z + 10) {
      const f = I * Math.exp(-(d * d) / (R * R * 1.6)) * 140 * dt;
      P.vx[i] += (dx / d) * f; P.vy[i] += (dy / d) * f;
      // recirculation: beyond the ring the air rolls up and back in
      if (d > R * 1.1) { P.vz[i] += f * 0.5; P.vx[i] -= (dx / d) * f * 0.35; P.vy[i] -= (dy / d) * f * 0.35; }
      else if (d < R * 0.5 && P.z[i] > 2) P.vz[i] -= f * 0.8;
    }
    P.vx[i] *= dragK; P.vy[i] *= dragK; P.vz[i] = P.vz[i] * dragK - P.grav[i] * dt;
    P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
    if (P.z[i] < 0) { P.z[i] = 0; P.vz[i] *= -0.25; P.vx[i] *= 0.6; P.vy[i] *= 0.6; }
  }
  for (let i = clouds.length - 1; i >= 0; i--) {
    const c = clouds[i];
    c.age += dt; c.x += c.vx * dt; c.y += c.vy * dt; c.z += 5 * dt; c.vx *= Math.exp(-1.2 * dt); c.vy *= Math.exp(-1.2 * dt);
    if (c.age > c.life) clouds.splice(i, 1);
  }
  if (clouds.length > 260) clouds.splice(0, clouds.length - 260);

  // snow surface: wash blows it away, it slowly settles back
  if (mode === "snow") {
    const r2 = R * 1.6;
    const x0 = Math.max(0, Math.floor((heli.x - r2 + HX) / DS)), x1 = Math.min(DW - 1, Math.ceil((heli.x + r2 + HX) / DS));
    const y0 = Math.max(0, Math.floor((heli.y - r2 + HY) / DS)), y1 = Math.min(DH - 1, Math.ceil((heli.y + r2 + HY) / DS));
    if (I > 0.02) for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const wx = x * DS - HX, wy = y * DS - HY;
      const d2 = (wx - heli.x) ** 2 + (wy - heli.y) ** 2;
      const v = disturb[y * DW + x] + dt * I * 1.1 * Math.exp(-d2 / (R * R * 0.7));
      disturb[y * DW + x] = v > 1 ? 1 : v;
    }
    if (((t * 4) | 0) !== (((t - dt) * 4) | 0)) for (let i = 0; i < disturb.length; i++) if (disturb[i] > 0) disturb[i] = Math.max(0, disturb[i] - 0.004);
  }

  // props: sway in the wash, blow snow off, shake leaves loose
  for (const p of props) {
    if (p.light) continue;
    const e = p.ent;
    const dx = e.x - heli.x, dy = e.y - heli.y, d = Math.hypot(dx, dy) + 0.01;
    const push = I * Math.exp(-(d * d) / (R * R * 2.6));
    const amp = (p.height / 20) * (push * 5 + 0.25);
    const fl = Math.sin(t * (push > 0.1 ? 11 : 1.6) + p.phase);
    e.swayX = (dx / d) * push * 4 * (p.height / 20) + fl * amp * 0.35;
    e.swayY = (dy / d) * push * 4 * (p.height / 20) + Math.cos(t * 1.3 + p.phase) * amp * 0.25;
    if (push > 0.12 && p.snow.length) {
      p.editor ??= editVolume(p.vol);
      let n = Math.min(p.snow.length, Math.ceil(push * 60 * dt + Math.random()));
      const M2 = rotZXY(e.yaw, 0, 0), pv = p.vol.pivot;
      while (n-- > 0) {
        const j = (Math.random() * p.snow.length) | 0;
        const [x, y, z] = p.snow[j];
        p.snow[j] = p.snow[p.snow.length - 1]; p.snow.pop();
        const removed = p.editor.remove(x, y, z);
        if (!removed) continue;
        const lx = x - pv[0], ly = y - pv[1], lz = z - pv[2];
        const wx = e.x + M2[0] * lx + M2[1] * ly, wy = e.y + M2[3] * lx + M2[4] * ly, wz = lz;
        const out = 30 + Math.random() * 40;
        debris.spawn(wx, wy, wz, (dx / d) * out + (Math.random() - 0.5) * 20, (dy / d) * out + (Math.random() - 0.5) * 20, 10 + Math.random() * 30, dim(rgb(240, 245, 252)));
        stats.snowBlown++;
        p.dirty = true;
      }
    }
    if (p.broad && push > 0.15 && Math.random() < push * 40 * dt) {
      const out = 40 + Math.random() * 30, a = Math.random() * Math.PI * 2;
      const lz = p.height * (0.5 + Math.random() * 0.4);
      debris.spawn(e.x + Math.cos(a) * 4, e.y + Math.sin(a) * 4, lz, (dx / d) * out, (dy / d) * out, 10 + Math.random() * 20, dim(Math.random() < 0.6 ? rgb(92, 150, 60) : rgb(200, 170, 60)));
    }
    if (p.dirty && p.editor) { p.editor.commit(); p.dirty = false; }
  }
  debris.update(dt);
  cam.follow(heli.x + heli.vx * 0.35, heli.y + heli.vy * 0.35 - heli.z * 0.4, dt);
}

// ------------------------------------------------------------------------------------ rendering
const light = new Float32Array(AW * AH); // per-pixel light: shadows and the searchlight
const shadowStamp = new Uint8Array(AW * AH);
// Blade colour gradients: [variant][sheen 0..3][step 0..7]
const BLADE = (() => {
  const sets = {
    grass: [[rgb(34, 70, 30), rgb(96, 150, 62)], [rgb(40, 80, 34), rgb(120, 168, 70)], [rgb(30, 64, 32), rgb(84, 140, 64)], [rgb(44, 84, 30), rgb(150, 176, 74)]],
    snow: [[rgb(96, 78, 52), rgb(176, 152, 104)], [rgb(84, 70, 50), rgb(160, 140, 98)], [rgb(104, 88, 60), rgb(190, 170, 120)], [rgb(90, 76, 56), rgb(168, 150, 110)]],
    sand: [[rgb(120, 104, 60), rgb(196, 180, 110)], [rgb(110, 110, 64), rgb(176, 178, 104)], [rgb(130, 110, 64), rgb(210, 190, 120)], [rgb(116, 100, 58), rgb(186, 170, 100)]],
  };
  const sheenCol = { grass: rgb(220, 232, 150), snow: rgb(230, 214, 170), sand: rgb(240, 226, 170) };
  const out = {};
  for (const m of Object.keys(sets)) out[m] = sets[m].map(([a, b]) => [0, 1, 2, 3].map((s) => Array.from({ length: 8 }, (_, k) => mixCol(mixCol(a, b, k / 7), sheenCol[m], (s / 3) * (0.3 + 0.7 * (k / 7)) * 0.9))));
  return out;
})();

function drawGround(st, ox, oy) {
  const t0 = performance.now();
  const { buf32, zBuf } = st;
  const sq = cam.squash, cosE = cam.cosE, sinE = cam.sinE;
  const mode = state.mode, T = TIMES[state.time];
  const snow = mode === "snow";
  // 1. base terrain (snow blends towards what it covers where the wash cleared it)
  for (let sy = 0; sy < AH; sy++) {
    const wy = (sy - oy) / sq;
    const ty = Math.floor(wy + HY);
    const row = sy * AW;
    for (let sx = 0; sx < AW; sx++) {
      const i = row + sx;
      zBuf[i] = -1e9;
      const tx = sx - ox + HX;
      if (ty < 0 || ty >= FH || tx < 0 || tx >= FW) { buf32[i] = snow ? rgb(180, 188, 204) : mode === "sand" ? rgb(176, 140, 96) : rgb(40, 70, 34); continue; }
      const ti = ty * FW + tx;
      let c = baseTex[ti];
      if (snow) {
        const d = disturb[(ty >> 2) * DW + (tx >> 2)];
        if (d > 0.02) c = mixCol(c, underTex[ti], Math.min(1, d * 1.15));
      }
      buf32[i] = c;
    }
  }
  // 2. grass blades, back to front, bent by ambient wind and the rotor wash
  const { gx, gy, I, R } = ws;
  const invR2 = 1 / (R * R);
  const t = state.t;
  const sets = BLADE[mode];
  const wyTop = (0 - oy) / sq - 2, wyBot = (AH - oy) / sq + 12;
  const wxL = -ox - 8, wxR = AW - ox + 8;
  const iy0 = Math.floor(wyTop / CELL), iy1 = Math.ceil(wyBot / CELL);
  const ix0 = Math.floor(wxL / CELL), ix1 = Math.ceil(wxR / CELL);
  const sparse = mode === "grass" ? 1 : 0;
  let blades = 0;
  for (let iy = iy0; iy <= iy1; iy++) {
    for (let ix = ix0; ix <= ix1; ix++) {
      const h = hash2(ix, iy);
      if (!sparse && (h & 3) !== 0) continue;
      const wx = ix * CELL + ((h & 255) / 255) * CELL, wy = iy * CELL + (((h >>> 8) & 255) / 255) * CELL;
      const tx = Math.floor(wx + HX), ty = Math.floor(wy + HY);
      if (tx < 0 || tx >= FW || ty < 0 || ty >= FH) continue;
      let m = grassMask[ty * FW + tx];
      if (!m) continue;
      if (snow && disturb[(ty >> 2) * DW + (tx >> 2)] < 0.25 && (h & 12) !== 0) continue;
      const H = (3 + ((h >>> 16) & 3) + (mode === "grass" ? 0 : 1.5)) * (m / 255) * (mode === "grass" ? 1.15 : 1);
      if (H < 1.5) continue;
      // bend vector (world units, |b| < 0.93)
      let bx = Math.sin(wx * 0.045 + t * 1.7 + Math.cos(wy * 0.03 + t * 0.7) * 2) * 0.22 + 0.06;
      let by = Math.cos(wx * 0.02 - t * 1.1) * 0.08;
      let sheen = 0, lenK = 1;
      if (I > 0.01) {
        const dx = wx - gx, dy = wy - gy, d2 = dx * dx + dy * dy;
        if (d2 < R * R * 6) {
          const d = Math.sqrt(d2) + 0.01;
          const f = I * Math.exp(-d2 * invR2 * 0.6);
          const ripple = 0.5 + 0.5 * Math.sin(d * 0.36 - t * 13 + (h & 15) * 0.15);
          const b = f * ripple * 1.9;
          const fl = Math.sin(t * 34 + (h & 63)) * 0.22 * f + 0.25 * f;
          const ux = dx / d, uy = dy / d;
          bx += ux * b - uy * fl; by += uy * b + ux * fl;
          sheen = Math.min(3, (b * 4.5) | 0);
          lenK = 1 + f * 0.7;
        }
      }
      let mag = Math.sqrt(bx * bx + by * by);
      if (mag > 0.93) { bx *= 0.93 / mag; by *= 0.93 / mag; mag = 0.93; }
      const up = Math.sqrt(1 - mag * mag);
      const rx = ox + wx, ry = oy + wy * sq;
      const L = H * lenK;
      const tipX = rx + bx * L * 1.15, tipY = ry + by * L * sq - H * up;
      const n = Math.max(1, Math.min(9, Math.ceil(Math.max(Math.abs(tipX - rx), Math.abs(tipY - ry)))));
      const grad = sets[h % 4 >>> 0][sheen];
      const dBase = wy * cosE;
      for (let k = 0; k <= n; k++) {
        const u = k / n;
        const px = (rx + (tipX - rx) * u + 0.5) | 0, py = (ry + (tipY - ry) * u + 0.5) | 0;
        if (px < 0 || px >= AW || py < 0 || py >= AH) continue;
        const i = py * AW + px;
        buf32[i] = grad[(u * 7) | 0];
        zBuf[i] = dBase + u * H * up * sinE;
      }
      blades++;
    }
  }
  stats.blades = blades;
  // 3. lighting: ambient tint, voxel-accurate projected shadow of the helicopter and rotor, searchlight
  const amb = T.ambient;
  light.fill(amb);
  shadowStamp.fill(0);
  const shadowK = state.time === "night" ? 0.82 : 0.62;
  const M = rotZXY(heli.yaw, heli.pitch, heli.roll);
  const stamp = (wx, wy, wz) => {
    const gxp = wx + wz * SHADOW_DX, gyp = wy + wz * SHADOW_DY;
    const sx = (ox + gxp) | 0, sy = (oy + gyp * sq) | 0;
    for (let j = 0; j < 2; j++) {
      const yy = sy + j;
      if (sx < 0 || sx >= AW - 1 || yy < 0 || yy >= AH) continue;
      const i = yy * AW + sx;
      shadowStamp[i] = 1; shadowStamp[i + 1] = 1;
    }
  };
  const hz = heliEnt.z;
  for (let p = 0; p < heliPts.length; p += 3) {
    const lx = heliPts[p], ly = heliPts[p + 1], lz = heliPts[p + 2];
    stamp(heli.x + M[0] * lx + M[1] * ly + M[2] * lz, heli.y + M[3] * lx + M[4] * ly + M[5] * lz, hz + M[6] * lx + M[7] * ly + M[8] * lz);
  }
  const R2 = rotZXY(rotorEnt.yaw, rotorEnt.pitch, rotorEnt.roll);
  for (let p = 0; p < rotorPts.length; p += 3) {
    const lx = rotorPts[p], ly = rotorPts[p + 1];
    stamp(rotorEnt.x + R2[0] * lx + R2[1] * ly, rotorEnt.y + R2[3] * lx + R2[4] * ly, rotorEnt.z + R2[6] * lx + R2[7] * ly);
  }
  // shadow softens and fades with altitude
  const fade = clamp(1 - heli.z / 160, 0.25, 1);
  const sMul = 1 - (1 - shadowK) * fade;
  for (let i = 0; i < light.length; i++) if (shadowStamp[i]) light[i] = amb * sMul;
  // searchlight at night / dusk: a soft pool ahead of the nose
  if (state.time === "night") {
    const fxn = Math.sin(heli.yaw), fyn = -Math.cos(heli.yaw);
    const cx = heli.x + fxn * (26 + heli.z * 0.6), cy = heli.y + fyn * (26 + heli.z * 0.6);
    const rr = 30 + heli.z * 0.3;
    const strength = 1.5;
    const sx0 = Math.max(0, (ox + cx - rr) | 0), sx1 = Math.min(AW - 1, (ox + cx + rr) | 0);
    const sy0 = Math.max(0, (oy + (cy - rr) * sq) | 0), sy1 = Math.min(AH - 1, (oy + (cy + rr) * sq) | 0);
    for (let sy = sy0; sy <= sy1; sy++) for (let sx = sx0; sx <= sx1; sx++) {
      const wx = sx - ox, wy = (sy - oy) / sq;
      const d2 = ((wx - cx) ** 2 + (wy - cy) ** 2) / (rr * rr);
      if (d2 < 1) light[sy * AW + sx] += strength * (1 - d2) * (1 - d2);
    }
  }
  const [tr, tg, tb] = T.tint;
  for (let i = 0; i < buf32.length; i++) {
    const L = light[i];
    if (L === 1 && tr === 1 && tg === 1 && tb === 1) continue;
    const c = buf32[i];
    const lr = L * (L > amb ? 1 : tr), lg = L * (L > amb ? 1 : tg), lb = L * (L > amb ? 0.92 : tb);
    let r = (c & 255) * lr, g = ((c >>> 8) & 255) * lg, b = ((c >>> 16) & 255) * lb;
    buf32[i] = (255 << 24 | (b > 255 ? 255 : b) << 16 | (g > 255 ? 255 : g) << 8 | (r > 255 ? 255 : r)) >>> 0;
  }
  stats.groundMs = performance.now() - t0;
}

function drawFx(st, ox, oy) {
  const sq = cam.squash, cosE = cam.cosE, sinE = cam.sinE;
  // spray particles (depth-tested against the voxel entities and grass)
  const P = particles;
  for (let i = 0; i < P.n; i++) {
    const sx = Math.round(ox + P.x[i]), sy = Math.round(oy + P.y[i] * sq - P.z[i]);
    st.setPixel(sx, sy, P.col[i], P.y[i] * cosE + P.z[i] * sinE + 0.5);
  }
  debris.draw(st, { originX: ox, originY: oy, squash: sq });
  // soft haze: ordered-dither blend so it stays crisp pixel art
  if (clouds.length) {
    const ramp = cloudRamp();
    const { buf32, zBuf } = st;
    for (const c of clouds) {
      const u = c.age / c.life;
      const r = c.r * (1 + u * 1.4), a0 = (1 - u) * (state.mode === "sand" ? 0.8 : 0.65);
      const cx = ox + c.x, cy = oy + c.y * sq - c.z, depth = c.y * cosE + c.z * sinE;
      const x0 = Math.max(0, (cx - r) | 0), x1 = Math.min(AW - 1, (cx + r) | 0);
      const y0 = Math.max(0, (cy - r * 0.8) | 0), y1 = Math.min(AH - 1, (cy + r * 0.8) | 0);
      const ir2 = 1 / (r * r);
      for (let py = y0; py <= y1; py++) {
        const dy = (py - cy) / 0.8;
        const col = ramp[py < cy - r * 0.3 ? 2 : py < cy + r * 0.2 ? 1 : 0];
        for (let px = x0; px <= x1; px++) {
          const d2 = ((px - cx) * (px - cx) + dy * dy) * ir2;
          if (d2 >= 1) continue;
          const i = py * AW + px;
          if (zBuf[i] > depth + 2) continue;
          if (a0 * (1 - d2) < BAYER[((py & 3) << 2) | (px & 3)]) continue;
          const b = buf32[i];
          buf32[i] = ((((b & 0xfefefe) >>> 1) + ((col & 0xfefefe) >>> 1)) | 0xff000000) >>> 0;
        }
      }
    }
  }
}
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
let rampCache = { key: "", ramp: null };
function cloudRamp() {
  const key = state.mode + state.time;
  if (rampCache.key === key) return rampCache.ramp;
  const T = TIMES[state.time], a = T.ambient;
  const base = state.mode === "sand" ? [[196, 162, 116], [214, 184, 140], [230, 206, 166]] : state.mode === "snow" ? [[210, 220, 238], [228, 236, 248], [244, 248, 255]] : [[150, 140, 110], [172, 164, 136], [192, 186, 160]];
  const ramp = base.map(([r, g, b]) => packRgba(r * a * T.tint[0], g * a * T.tint[1], b * a * T.tint[2]));
  rampCache = { key, ramp };
  return ramp;
}

function render() {
  const t0 = performance.now();
  scene.postProcess = state.glow ? (st) => applyBloom(st, { radius: state.time === "night" ? 5 : 3, intensity: state.time === "night" ? 1.25 : state.time === "dusk" ? 0.8 : 0.45 }) : undefined;
  let tg = 0;
  scene.render({ onBeforeEntities: (st, ox, oy) => { drawGround(st, ox, oy); tg = performance.now(); }, onAfterOutlines: drawFx });
  img.data.set(new Uint8ClampedArray(stage.buf32.buffer, 0, AW * AH * 4));
  vctx.putImageData(img, 0, 0);
  const t1 = performance.now();
  stats.sceneMs = t1 - tg;
  stats.frameMs = t1 - t0;
}

// ------------------------------------------------------------------------------------ boot
heliEnt = scene.add({ id: "heli", frames: heliFrames, radius: 20 });
rotorEnt = scene.add({ id: "rotor", volume: rotorVol, radius: 30 });
setTime("day");
setMode("grass");
cam.snap?.(0, 0);

const capture = new URLSearchParams(location.search).has("capture");
let last = performance.now(), acc = 0, fpsT = 0, frames = 0, fps = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  acc += dt;
  while (acc >= 1 / 60) { step(1 / 60); acc -= 1 / 60; }
  render();
  frames++; fpsT += dt;
  if (fpsT > 0.5) { fps = frames / fpsT; frames = 0; fpsT = 0; }
  if (!capture) requestAnimationFrame(frame);
}
if (!capture) requestAnimationFrame(frame);

// ------------------------------------------------------------------------------------ exploded view panel
function sliceStrip(canvas, vol, scale) {
  const enc = encodeStrip(vol, { normals: false });
  const s = enc.slices; // width = w * h, one slice per column block
  const n = vol.h, gap = 3;
  canvas.width = (vol.w + gap) * n * scale; canvas.height = vol.l * scale + 14;
  const c = canvas.getContext("2d");
  c.imageSmoothingEnabled = false;
  const tmp = document.createElement("canvas"); tmp.width = s.width; tmp.height = s.height;
  tmp.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(s.data), s.width, s.height), 0, 0);
  c.font = "10px ui-monospace, monospace"; c.fillStyle = "#8a93a6";
  for (let z = 0; z < n; z++) {
    const x = z * (vol.w + gap) * scale;
    c.fillStyle = "rgba(255,255,255,0.04)"; c.fillRect(x, 0, vol.w * scale, vol.l * scale);
    c.drawImage(tmp, z * vol.w, 0, vol.w, vol.l, x, 0, vol.w * scale, vol.l * scale);
    c.fillStyle = "#8a93a6"; c.fillText(`z${z}`, x, vol.l * scale + 11);
  }
}
const explodedStacks = [];
const exVols = {};
function initExploded() {
  const pine = makePine(0.6, true).vol, tree = makeBroadleaf(0.5).vol;
  exVols.pine = pine; exVols.tree = tree;
  const items = [
    { id: "exHeli", vol: heliVols[3], size: [96, 104], spread: 3.0, strip: "stripHeli", scale: 2 },
    { id: "exTree", vol: tree, size: [72, 104], spread: 2.6, strip: "stripTree", scale: 3 },
    { id: "exPine", vol: pine, size: [64, 104], spread: 2.2, strip: "stripPine", scale: 3 },
  ];
  for (const it of items) {
    const cv = document.getElementById(it.id);
    if (!cv) continue;
    const ctrl = createSpriteStack(cv, {
      volume: it.vol, size: it.size, scale: 4, spread: it.spread, autoSpin: 0.6, pitch: 0.1, interactive: { drag: true, tilt: true },
      background: "#141823", shading: SHADING_PRESETS.warm, outline: "#0b0d13", shadow: false,
    });
    explodedStacks.push(ctrl);
    if (it.strip) sliceStrip(document.getElementById(it.strip), it.vol, it.scale);
  }
}
initExploded();

// ------------------------------------------------------------------------------------ public API (UI + capture)
function volumeInfo() {
  const vols = [heliVols[0], rotorVol, ...props.map((p) => p.vol)];
  let voxels = 0;
  for (const v of vols) voxels += v.occCount;
  return { entities: 2 + props.length, voxels, heli: heliVols[0], rotor: rotorVol };
}
window.heliDemo = {
  state, stats, heli, step, render, setMode, setTime, volumeInfo,
  get fps() { return fps; },
  get particles() { return particles.n + debris.count; },
  set onUi(f) { onUi = f; },
  joy, manual, explodedStacks, exVols,
  setExploded(v) { state.exploded = v; },
  setRoute(i) { routeIdx = i; holdT = 0; state.autopilot = true; },
  place(x, y, z) { Object.assign(heli, { x, y, z, vx: 0, vy: 0, vz: 0, targetAlt: z }); cam.snap(x, y - z * 0.4); },
  get view() { return view; },
  reset() { setMode(state.mode); Object.assign(heli, { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, targetAlt: 0 }); routeIdx = 0; holdT = 0; },
};
