// UI wiring for Storm Keeper: weather/upscale groups, effect toggles, HUD and live stats.
{
  const S = window.storm;
  const $ = (id) => document.getElementById(id);

  const sync = () => {
    for (const b of document.querySelectorAll('[data-group="weather"] button')) b.setAttribute("aria-pressed", String(S.state.weather === b.dataset.v));
    for (const b of document.querySelectorAll('[data-group="upscale"] button')) b.setAttribute("aria-pressed", String(String(S.state.upscale) === b.dataset.v));
    for (const b of document.querySelectorAll("[data-t]")) b.setAttribute("aria-pressed", String(!!S.state[b.dataset.t]));
    $("stage").classList.toggle("compare", S.state.compare);
    $("strike").disabled = !S.WEATHER[S.state.weather].lightning;
    $("strike").style.opacity = S.WEATHER[S.state.weather].lightning ? "1" : "0.4";
  };
  document.querySelector('[data-group="weather"]').addEventListener("click", (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { S.setWeather(v); sync(); } });
  document.querySelector('[data-group="upscale"]').addEventListener("click", (e) => { const v = e.target.closest("button")?.dataset.v; if (v) { S.state.upscale = Number(v); sync(); } });
  document.querySelector("[data-toggles]").addEventListener("click", (e) => { const t = e.target.closest("button")?.dataset.t; if (t) { S.state[t] = !S.state[t]; sync(); } });
  $("strike").addEventListener("click", () => S.strike());

  const hud = $("hud"), live = $("live");
  let tick = 0;
  setInterval(() => {
    const st = S.stats;
    hud.textContent = `${S.fps.toFixed(0)} fps · ${st.frameMs.toFixed(1)} ms`;
    if (tick++ % 2) return;
    const info = S.info();
    const total = Math.max(0.01, st.sceneMs + st.lightMs + st.postMs + st.upMs);
    const bar = (v) => `<div class="bar" style="width:${Math.max(2, (v / total) * 100).toFixed(0)}%"></div>`;
    const rows = [
      ["Voxels + sea", `${st.sceneMs.toFixed(1)} ms${bar(st.sceneMs)}`],
      ["Lighting, fog, beams", `${st.lightMs.toFixed(1)} ms${bar(st.lightMs)}`],
      ["Bloom + grade", `${st.postMs.toFixed(1)} ms${bar(st.postMs)}`],
      ["Upscale", `${st.upMs.toFixed(1)} ms${bar(st.upMs)}`],
      ["Lights this frame", String(info.lights)],
      ["Voxel models", `${info.ents} (${info.voxels.toLocaleString()} voxels)`],
      ["Raindrops", info.rain.toLocaleString()],
    ];
    live.innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join("");
  }, 250);
  sync();
}
