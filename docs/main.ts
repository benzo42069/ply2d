// ply2d playground: every engine feature on one page. Run with `npm run dev`.
import { createSpriteStack, createVolume, encodeStrip, makeLight, MAT_CHROME, MAT_GLASS, MAT_SATIN, rotZXY } from "../src/index.js";
import type { FrameSource, Stage, Volume } from "../src/index.js";
import { computeAO, SHADING_PRESETS, type ShadingPresetName } from "../src/shading.js";
import { applyBloom } from "../src/post.js";
import { createFlipbook, type Flipbook } from "../src/anim.js";
import { editVolume } from "../src/edit.js";
import { createDebris } from "../src/fx.js";
import { renderSpriteSheet } from "../src/cache.js";
import { loadFrames } from "../src/importers/load.js";
import { encodePng } from "../src/importers/png.js";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("stage");
const hud = $("hud");
const err = $("err");

// ---------------------------------------------------------------- built-in demo models
const demos: Record<string, () => Volume[] | { frames: Volume[]; clips: { name: string; from: number; to: number; direction?: "forward" | "pingpong" }[]; durations: number }> = {
  car: () => [createVolume(16, 26, 12, { name: "coupe" })
    .fillBox(2, 2, 2, 13, 23, 5, [214, 62, 52]).fillBox(3, 8, 6, 12, 17, 9, [232, 78, 66])
    .fillBox(4, 7, 6, 11, 8, 8, [118, 178, 214], MAT_GLASS).fillBox(4, 17, 6, 11, 18, 8, [118, 178, 214], MAT_GLASS)
    .fillBox(1, 4, 0, 2, 8, 3, [34, 38, 46]).fillBox(1, 17, 0, 2, 21, 3, [34, 38, 46])
    .fillBox(3, 2, 3, 5, 2, 4, [255, 238, 170], MAT_CHROME, true).fillBox(6, 23, 3, 9, 23, 4, [255, 60, 50], MAT_SATIN, true)
    .mirrorX().bevel(1).build({ normals: true })],
  house: () => [createVolume(22, 20, 18, { name: "cottage" })
    .fillBox(0, 0, 0, 21, 19, 1, [110, 160, 90]).fillBox(3, 3, 2, 18, 16, 9, [230, 214, 180])
    .fillBox(8, 16, 2, 12, 16, 6, [120, 80, 50]).fillBox(9, 17, 2, 11, 17, 5, [90, 60, 40])
    .fillBox(5, 16, 5, 6, 16, 7, [255, 220, 140], MAT_GLASS, true).fillBox(14, 16, 5, 15, 16, 7, [255, 220, 140], MAT_GLASS, true)
    .fillBox(2, 2, 10, 19, 17, 11, [190, 70, 60]).fillBox(4, 4, 12, 17, 15, 13, [200, 80, 66])
    .fillBox(6, 6, 14, 15, 13, 15, [210, 90, 72]).fillBox(14, 6, 12, 16, 8, 17, [140, 140, 150]).build({ normals: true })],
  lamp: () => [createVolume(14, 14, 26, { name: "lamp" })
    .fillBox(6, 6, 0, 7, 7, 18, [60, 64, 74]).fillBox(4, 4, 0, 9, 9, 1, [70, 74, 84]).fillBox(4, 4, 19, 9, 9, 20, [60, 64, 74])
    .fillBox(5, 5, 21, 8, 8, 23, [255, 210, 120], MAT_GLASS, true).fillBox(4, 4, 24, 9, 9, 24, [60, 64, 74]).build({ normals: true })],
  walker: () => {
    // A tiny robot with a 4-pose walk cycle and a 2-pose idle, all built procedurally.
    const pose = (lA: number, lB: number, bob: number, eye: [number, number, number]) => createVolume(12, 10, 18, { name: "walker" })
      .fillBox(3, 3 + lA, 0, 4, 4 + lA, 5, [70, 76, 90]).fillBox(7, 3 + lB, 0, 8, 4 + lB, 5, [70, 76, 90])
      .fillBox(2, 2, 6 + bob, 9, 7, 12 + bob, [236, 180, 60]).fillBox(3, 1, 13 + bob, 8, 7, 16 + bob, [230, 232, 236])
      .fillBox(4, 0, 14 + bob, 4, 0, 15 + bob, eye, 0, true).fillBox(7, 0, 14 + bob, 7, 0, 15 + bob, eye, 0, true)
      .fillBox(1, 3, 8 + bob, 1, 5, 11 + bob, [70, 76, 90]).fillBox(10, 3, 8 + bob, 10, 5, 11 + bob, [70, 76, 90])
      .build({ normals: true });
    const cyan: [number, number, number] = [80, 230, 255];
    return {
      frames: [pose(-2, 2, 0, cyan), pose(0, 0, 1, cyan), pose(2, -2, 0, cyan), pose(0, 0, 1, cyan), pose(0, 0, 0, cyan), pose(0, 0, 0, [255, 120, 80])],
      clips: [{ name: "walk", from: 0, to: 3 }, { name: "idle", from: 4, to: 5, direction: "pingpong" }],
      durations: 140,
    };
  },
};

// ---------------------------------------------------------------- state
let source: { kind: "demo"; name: string } | { kind: "file"; file: File } = { kind: "demo", name: "house" };
let frames: Volume[] = [];
let flip: Flipbook | null = null;
const debris = createDebris({ size: 1, life: 2.4, seed: 9 });
const current = () => (flip ? flip.volume : frames[0]);

// A FrameSource that drives both the flipbook and the debris, so the controller keeps animating while
// pieces are in flight even when auto-spin is off.
const driver: FrameSource = {
  get volume() { return current(); },
  get playing() { return debris.count > 0 || !!flip?.playing; },
  update(dt) {
    debris.update(dt);
    const changed = flip ? flip.update(dt) : false;
    return changed || debris.count > 0;
  },
};

const val = (id: string) => Number(($(id) as HTMLInputElement).value);
const checked = (id: string) => ($(id) as HTMLInputElement).checked;
const shadingSel = $<HTMLSelectElement>("shading");
for (const name of Object.keys(SHADING_PRESETS)) shadingSel.append(new Option(name, name));
shadingSel.value = "warm";

const post = (st: Stage) => {
  const vol = current();
  if (vol && debris.count > 0) {
    const sq = val("squash");
    debris.draw(st, { originX: st.aw * 0.5, originY: st.ah * 0.5 + vol.h * 0.3, squash: sq });
  }
  if (checked("glow")) applyBloom(st, { radius: val("glowRadius"), levels: val("glowLevels") });
};

const ctrl = createSpriteStack(canvas, { frames: driver, interactive: { drag: true, tilt: true, shatter: false, keyboard: true }, postProcess: post });

function options() {
  const angle = val("light");
  return {
    scale: val("scale"),
    squash: val("squash"),
    spread: val("spread"),
    autoSpin: val("spin"),
    lightDir: [Math.cos(angle) * 0.7, Math.sin(angle) * 0.7, 0.75] as [number, number, number],
    shading: SHADING_PRESETS[shadingSel.value as ShadingPresetName],
    ao: checked("ao"),
    outline: checked("outline"),
    shadow: checked("shadow"),
    background: ($("bg") as HTMLSelectElement).value,
  };
}

function refreshOutputs() {
  for (const out of document.querySelectorAll("label output")) {
    const input = out.parentElement!.querySelector("input");
    if (input) out.textContent = Number(input.value).toFixed(input.step.includes(".") ? (input.step.length > 3 ? 2 : 1) : 0);
  }
}

function hudText(ms?: number) {
  const v = current();
  if (!v) { hud.textContent = ""; return; }
  hud.innerHTML = `<b>${v.name}</b> ${v.w}×${v.l}×${v.h} · ${v.occCount} voxels · ${v.palCount} colours` +
    (frames.length > 1 ? ` · frame <b>${flip?.frame ?? 0}</b>/${frames.length}` : "") +
    (debris.count ? ` · debris ${debris.count}` : "") + (ms !== undefined ? ` · ${ms.toFixed(2)} ms` : "");
}

function bakeAO() {
  if (!checked("ao")) return;
  for (const f of frames) computeAO(f, { strength: val("aoStrength") });
}

let loadSeq = 0;
async function load() {
  const my = ++loadSeq; // a newer load (e.g. a second quick drop) supersedes this one
  err.textContent = "";
  debris.clear();
  try {
    if (source.kind === "demo") {
      const d = demos[source.name]();
      if (Array.isArray(d)) { frames = d; flip = null; }
      else { frames = d.frames; flip = createFlipbook({ frames: d.frames, clips: d.clips, durations: d.durations, clip: d.clips[0].name }); }
    } else {
      const loaded = await loadFrames(source.file, { slices: val("slices"), normals: true, resolution: 40, colors: 32, fill: true });
      if (my !== loadSeq) return;
      frames = loaded.frames;
      flip = frames.length > 1 ? createFlipbook({ ...loaded }) : null;
    }
  } catch (e) {
    if (my === loadSeq) err.textContent = e instanceof Error ? e.message : String(e);
    return;
  }
  bakeAO();
  const clipSel = $<HTMLSelectElement>("clip");
  clipSel.replaceChildren(new Option("(all frames)", ""));
  for (const c of flip?.clips ?? []) clipSel.append(new Option(c.name, c.name));
  clipSel.value = flip?.clip ?? "";
  $("animBox").hidden = !flip;
  ctrl.update({ ...options(), frames: driver, size: undefined });
  hudText();
}

// ---------------------------------------------------------------- wiring
for (const el of document.querySelectorAll("aside input, aside select")) {
  el.addEventListener("input", () => {
    refreshOutputs();
    if ((el as HTMLElement).id === "aoStrength" || (el as HTMLElement).id === "ao") bakeAO();
    if ((el as HTMLElement).id !== "slices" && (el as HTMLElement).id !== "clip" && (el as HTMLElement).id !== "speed") ctrl.update(options());
  });
}
$("clip").addEventListener("change", () => { const v = ($("clip") as HTMLSelectElement).value; flip?.play(v || null, { restart: true }); ctrl.update({}); });
$("speed").addEventListener("input", () => { if (flip) flip.speed = val("speed"); });
$("playPause").addEventListener("click", () => {
  if (!flip) return;
  if (flip.playing) flip.pause(); else flip.play();
  $("playPause").textContent = flip.playing ? "Pause" : "Play";
  ctrl.update({});
});
for (const b of document.querySelectorAll<HTMLButtonElement>("[data-model]")) {
  b.addEventListener("click", () => { source = { kind: "demo", name: b.dataset.model! }; void load(); });
}
$("open").addEventListener("click", () => $<HTMLInputElement>("file").click());
$<HTMLInputElement>("file").addEventListener("change", (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) { source = { kind: "file", file: f }; void load(); }
});
const drop = $("drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("drag"); });
drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("drag");
  const f = e.dataTransfer?.files?.[0];
  if (f) { source = { kind: "file", file: f }; void load(); }
});

$("shatter").addEventListener("click", () => {
  const vol = current();
  if (!vol) return;
  // Carve a sphere near the visible top-front of the volume and throw the pieces.
  const cx = vol.w * (0.3 + Math.random() * 0.4), cy = vol.l * 0.75, cz = vol.h * (0.45 + Math.random() * 0.3);
  const r = Math.max(2.5, Math.max(vol.w, vol.l, vol.h) * 0.22);
  const ed = editVolume(vol);
  const removed = ed.carveSphere(cx, cy, cz, r);
  ed.commit();
  const { yaw, pitch, roll } = ctrl.getPose();
  const M = rotZXY(yaw, pitch, roll);
  const [px, py, pz] = vol.pivot;
  debris.spawnVoxels(removed, { M, bx: -(M[0] * px + M[1] * py + M[2] * pz), by: -(M[3] * px + M[4] * py + M[5] * pz), bz: -(M[6] * px + M[7] * py + M[8] * pz) }, { origin: [cx, cy, cz], impulse: 34, upward: 30 });
  ctrl.update({});
  hudText();
});
$("explode").addEventListener("click", () => ctrl.explode());
$("restore").addEventListener("click", () => void load());

const download = (name: string, data: Uint8Array | string, type = "image/png") => {
  const a = document.createElement("a");
  const url = typeof data === "string" ? data : URL.createObjectURL(new Blob([data as BlobPart], { type }));
  a.href = url;
  a.download = name;
  a.click();
  if (url !== data) setTimeout(() => URL.revokeObjectURL(url), 10_000);
};
$("exStrip").addEventListener("click", async () => {
  const vol = current();
  if (!vol) return;
  const enc = encodeStrip(vol);
  download(`${vol.name}_slices.png`, await encodePng(enc.slices));
  if (enc.normals) download(`${vol.name}_normals.png`, await encodePng(enc.normals));
  enc.manifest.files = { slices: `${vol.name}_slices.png`, ...(enc.normals ? { normals: `${vol.name}_normals.png` } : {}) };
  download(`${vol.name}.stack.json`, new TextEncoder().encode(JSON.stringify(enc.manifest, null, 2)), "application/json");
});
$("exSheet").addEventListener("click", async () => {
  const vol = current();
  if (!vol) return;
  const o = options();
  const sheet = renderSpriteSheet(vol, { directions: 16, squash: o.squash, light: makeLight(o.lightDir, o.squash, { shading: o.shading }), shadow: o.shadow });
  download(`${vol.name}_sheet_16.png`, await encodePng(sheet));
});
// Every animation frame at the current view, side by side in one PNG (import into a GIF tool as a sprite sheet).
$("exFrames").addEventListener("click", async () => {
  const n = flip ? flip.frames.length : 1;
  const w = canvas.width, h = canvas.height;
  const strip = document.createElement("canvas");
  strip.width = w * n; strip.height = h;
  const g = strip.getContext("2d")!;
  const saved = flip ? { clip: flip.clip, frame: flip.frame, playing: flip.playing } : null;
  for (let i = 0; i < n; i++) {
    flip?.seek(i);
    ctrl.render();
    g.drawImage(canvas, i * w, 0);
  }
  if (flip && saved) {
    // Seeking outside a clip leaves it, so switch back to the clip before restoring the frame.
    if (saved.clip !== null) flip.play(saved.clip);
    flip.seek(saved.frame);
    if (saved.playing) flip.play(); else flip.pause();
  }
  ctrl.render();
  download(`${current()?.name ?? "frames"}_frames_${n}.png`, strip.toDataURL("image/png"));
});
$("exPng").addEventListener("click", () => download(`${current()?.name ?? "frame"}.png`, canvas.toDataURL("image/png")));

let last = performance.now();
setInterval(() => { const now = performance.now(); last = now; hudText(); }, 250);
void last;

refreshOutputs();
void load();
// Exposed for end-to-end tests and tinkering in the console.
(globalThis as unknown as { ply2dPlayground: unknown }).ply2dPlayground = { ctrl, debris, get frames() { return frames; }, get flip() { return flip; }, load, setDemo: (name: string) => { source = { kind: "demo", name }; return load(); } };
