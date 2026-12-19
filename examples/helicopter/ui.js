// UI wiring for the rotor-wash demo: buttons, touch stick, HUD and the live stats table.
const D = window.heliDemo;
const $ = (id) => document.getElementById(id);

function sync() {
  for (const g of document.querySelectorAll("[data-group]")) {
    for (const b of g.querySelectorAll("button")) b.setAttribute("aria-pressed", String(D.state[g.dataset.group] === b.dataset.v));
  }
  $("auto").setAttribute("aria-pressed", String(D.state.autopilot));
  $("explode").setAttribute("aria-pressed", String(D.state.exploded));
  $("glow").setAttribute("aria-pressed", String(D.state.glow));
  $("pilot").textContent = D.state.autopilot ? "AUTOPILOT" : "MANUAL";
  $("pilot").classList.toggle("off", !D.state.autopilot);
}
D.onUi = sync;

for (const g of document.querySelectorAll("[data-group]")) {
  g.addEventListener("click", (e) => {
    const v = e.target.closest("button")?.dataset.v;
    if (!v) return;
    if (g.dataset.group === "mode") D.setMode(v); else D.setTime(v);
    sync();
  });
}
$("auto").onclick = () => { D.state.autopilot = !D.state.autopilot; if (!D.state.autopilot) D.heli.targetAlt = D.heli.z; sync(); };
$("explode").onclick = () => { D.setExploded(!D.state.exploded); sync(); };
$("glow").onclick = () => { D.state.glow = !D.state.glow; sync(); };
$("reset").onclick = () => { D.reset(); D.state.autopilot = true; sync(); };

// touch / mouse stick
const joyEl = $("joy"), knob = $("knob");
let joyId = null;
const joyMove = (e) => {
  const r = joyEl.getBoundingClientRect();
  let x = (e.clientX - r.left - r.width / 2) / (r.width / 2), y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
  const m = Math.hypot(x, y);
  if (m > 1) { x /= m; y /= m; }
  D.joy.x = x; D.joy.y = y;
  const k = joyEl.clientWidth * 0.3;
  knob.style.transform = `translate(${x * k}px, ${y * k}px)`;
};
joyEl.addEventListener("pointerdown", (e) => { joyId = e.pointerId; joyEl.setPointerCapture(e.pointerId); D.manual(); if (D.heli.targetAlt < 1) D.heli.targetAlt = Math.max(D.heli.z, 30); joyMove(e); e.preventDefault(); });
joyEl.addEventListener("pointermove", (e) => { if (e.pointerId === joyId) joyMove(e); });
const joyEnd = (e) => { if (e.pointerId !== joyId) return; joyId = null; D.joy.x = 0; D.joy.y = 0; knob.style.transform = ""; };
joyEl.addEventListener("pointerup", joyEnd);
joyEl.addEventListener("pointercancel", joyEnd);
for (const [id, v] of [["up", 1], ["down", -1]]) {
  const b = $(id);
  b.addEventListener("pointerdown", (e) => { D.manual(); D.joy.up = v; b.setPointerCapture(e.pointerId); e.preventDefault(); });
  const end = () => { D.joy.up = 0; };
  b.addEventListener("pointerup", end); b.addEventListener("pointercancel", end);
}

// exploded-view captions
const info = (v) => `${v.w}×${v.l}×${v.h} voxels · ${v.h} slices · ${v.occCount.toLocaleString()} filled · ${v.palCount} colours`;
{
  const vi = D.volumeInfo();
  $("mHeli").textContent = info(vi.heli);
  $("mTree").textContent = info(D.exVols.tree);
  const pine = D.exVols.pine;
  if (pine) $("mPine").textContent = info(pine);
}

// HUD + live table
const live = $("live"), hud = $("hud");
let tick = 0;
setInterval(() => {
  const s = D.stats, h = D.heli, vi = D.volumeInfo();
  hud.textContent = `ALT ${h.z.toFixed(0).padStart(3)}  SPD ${Math.hypot(h.vx, h.vy).toFixed(0).padStart(3)}\n${D.fps.toFixed(0)} fps · ${s.frameMs.toFixed(1)} ms`;
  if (tick++ % 2) return;
  const rows = [
    ["Frame", `${s.frameMs.toFixed(2)} ms (${D.fps.toFixed(0)} fps)`],
    ["Ground + grass", `${s.groundMs.toFixed(2)} ms`],
    ["Voxel entities", `${s.sceneMs.toFixed(2)} ms`],
    ["Grass blades drawn", s.blades.toLocaleString()],
    ["Particles + debris", D.particles.toLocaleString()],
    ["Snow voxels blown off", s.snowBlown.toLocaleString()],
    ["Entities", `${vi.entities} (helicopter, rotor, props, pad lights)`],
    ["Voxels in scene", vi.voxels.toLocaleString()],
    ["Rotor wash", `strength ${(D.heli.rpm * Math.pow(Math.max(0, 1 - h.z / 95), 1.3)).toFixed(2)}`],
  ];
  live.innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
}, 250);
sync();
