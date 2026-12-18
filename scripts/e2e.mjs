// End-to-end tests in real headless Chrome: examples, worker renderer, React adapter, playground.
//   node scripts/e2e.mjs            (expects `npm run build` and `npm run build:playground` first)
// Env: CHROME_PATH (default: /usr/bin/google-chrome or PUPPETEER_EXECUTABLE_PATH).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { build } from "esbuild";
import puppeteer from "puppeteer-core";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, "e2e-artifacts");
fs.mkdirSync(outDir, { recursive: true });
const { decodePng } = await import(path.join(root, "dist", "importers", "png.js"));

// 1. Bundle the React test app (react + ply2d/react from source) so no network is needed.
await build({
  entryPoints: [path.join(root, "tests/e2e/react-app.tsx")],
  outfile: path.join(root, "tests/e2e/.out/react-app.js"),
  bundle: true, format: "esm", platform: "browser", target: "es2022", jsx: "automatic",
  define: { "process.env.NODE_ENV": '"development"' }, logLevel: "error", splitting: false,
});

// 2. Static server for the repo.
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".map": "application/json", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/favicon.ico") { res.writeHead(204).end(); return; } // browsers ask for it automatically
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!fs.existsSync(file)) { res.writeHead(404).end("not found"); return; }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const executablePath = process.env.CHROME_PATH ?? process.env.PUPPETEER_EXECUTABLE_PATH ?? "/usr/bin/google-chrome";
const browser = await puppeteer.launch({ executablePath, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader"] });

const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Distinct colours and non-background pixels in a PNG screenshot of an element. */
async function pixelStats(handle, name) {
  const buf = await handle.screenshot({ type: "png" });
  fs.writeFileSync(path.join(outDir, `${name}.png`), buf);
  const img = await decodePng(new Uint8Array(buf));
  const colors = new Set();
  const bg = (img.data[0] << 16) | (img.data[1] << 8) | img.data[2];
  let fg = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    const c = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
    colors.add(c);
    if (c !== bg) fg++;
  }
  return { colors: colors.size, fg, hash: Buffer.from(buf).toString("base64").slice(-40) };
}

async function scenario(name, url, fn) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1100, height: 760, deviceScaleFactor: 1 });
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("requestfailed", (r) => errors.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url().replace(base, "")}`); });
  const checks = [];
  const check = (ok, what) => { checks.push({ ok: !!ok, what }); };
  const t0 = Date.now();
  try {
    await page.goto(base + url, { waitUntil: "load" });
    await fn(page, check);
  } catch (e) {
    checks.push({ ok: false, what: `threw: ${e.message}` });
  }
  check(errors.length === 0, `no console errors${errors.length ? ` (${errors.join(" | ")})` : ""}`);
  results.push({ name, ms: Date.now() - t0, checks });
  await page.close();
}

async function drag(page, sel, dx, dy) {
  const box = await (await page.$(sel)).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  await page.mouse.up();
}

// --- vanilla example -------------------------------------------------------------------------
await scenario("vanilla example", "/examples/vanilla/index.html", async (page, check) => {
  await page.waitForSelector("canvas");
  await sleep(400);
  const c = await page.$("canvas");
  const a = await pixelStats(c, "vanilla-1");
  check(a.fg > 500 && a.colors > 8, `renders a sprite (${a.fg} px, ${a.colors} colours)`);
  await drag(page, "canvas", 120, 0);
  await sleep(150);
  const b = await pixelStats(c, "vanilla-2");
  check(b.hash !== a.hash, "drag changes the view");
});

// --- drift game (scene, fx, cached sprites) ---------------------------------------------------
await scenario("game-drift example", "/examples/game-drift/index.html", async (page, check) => {
  await page.waitForSelector("canvas");
  await sleep(600);
  const c = await page.$("canvas");
  const a = await pixelStats(c, "drift-1");
  check(a.fg > 2000 && a.colors > 12, `renders the scene (${a.fg} px, ${a.colors} colours)`);
  await page.keyboard.down("ArrowUp");
  await sleep(500);
  await page.keyboard.up("ArrowUp");
  const b = await pixelStats(c, "drift-2");
  check(b.hash !== a.hash, "game loop animates");
});

// --- worker renderer ------------------------------------------------------------------------
await scenario("worker renderer (OffscreenCanvas)", "/tests/e2e/worker.html", async (page, check) => {
  await page.waitForFunction(() => window.__e2e && window.__e2e.rendered > 5, { timeout: 8000 });
  const st = await page.evaluate(() => ({ inWorker: window.__e2e.inWorker, rendered: window.__e2e.rendered, ms: window.__e2e.ms.slice(-20) }));
  check(st.inWorker === true, "runs in a worker");
  const avg = st.ms.reduce((s, x) => s + x, 0) / st.ms.length;
  check(avg < 16, `worker frame time ${avg.toFixed(2)} ms`);
  const c = await page.$("canvas");
  const a = await pixelStats(c, "worker-1");
  check(a.fg > 300 && a.colors > 8, `worker draws into the transferred canvas (${a.fg} px, ${a.colors} colours)`);
  await page.evaluate(() => window.__stack.update({ autoSpin: 0 }));
  await sleep(200);
  const s1 = await pixelStats(c, "worker-still");
  await drag(page, "canvas", 140, 0);
  await sleep(250);
  const s2 = await pixelStats(c, "worker-dragged");
  check(s2.hash !== s1.hash, "drag on the main thread re-renders in the worker");
  // Backpressure: a deliberately slow frame (huge glow) must not build a queue of stale frames.
  await page.evaluate(() => window.__stack.update({ glow: { radius: 64, passes: 4 }, autoSpin: 2 }));
  await sleep(1500);
  await page.evaluate(() => window.__stack.update({ autoSpin: 0, glow: { radius: 4 } }));
  await sleep(150);
  const before = await page.evaluate(() => window.__e2e.rendered);
  await sleep(1000);
  const after = await page.evaluate(() => window.__e2e.rendered);
  check(after - before <= 3, `no stale frame backlog after stopping (${after - before} renders in the next second)`);
  await page.evaluate(() => window.__edit());
  await sleep(250);
  const s3 = await pixelStats(c, "worker-edited");
  check(s3.hash !== s2.hash, "edited volume is resent and redrawn");
  await page.evaluate(() => window.__stack.destroy());
});

// --- React adapter --------------------------------------------------------------------------
await scenario("React adapter (StrictMode, lazy shading/glow, useFlipbook)", "/tests/e2e/react.html", async (page, check) => {
  await page.waitForSelector("canvas");
  await sleep(800);
  const canvases = await page.$$("canvas");
  check(canvases.length === 2, "mounts two SpriteStacks");
  const a = await pixelStats(canvases[0], "react-warm");
  check(a.fg > 300, `warm + ao + glow stack renders (${a.colors} colours)`);
  await page.evaluate(() => window.__setShading("noir"));
  await sleep(400);
  const b = await pixelStats(canvases[0], "react-noir");
  check(b.hash !== a.hash, "switching the shading preset re-renders");
  const f = await pixelStats(canvases[1], "react-flipbook");
  check(f.fg > 100, "useFlipbook-driven stack renders");
});

// --- playground -----------------------------------------------------------------------------
await scenario("playground", "/playground-dist/index.html", async (page, check) => {
  await page.waitForFunction(() => window.ply2dPlayground && window.ply2dPlayground.frames.length > 0, { timeout: 8000 });
  await sleep(500);
  const c = await page.$("#stage");
  const a = await pixelStats(c, "playground-house");
  check(a.fg > 2000 && a.colors > 20, `default model renders (${a.colors} colours)`);
  for (const preset of ["dusk", "gameboy", "noir", "classic"]) {
    await page.select("#shading", preset);
    await sleep(120);
  }
  const g = await pixelStats(c, "playground-classic");
  check(g.hash !== a.hash, "shading preset select changes the image");
  await page.click("#shatter");
  await sleep(300);
  const sh = await page.evaluate(() => window.ply2dPlayground.debris.count);
  check(sh > 10, `shatter spawns debris (${sh})`);
  await pixelStats(c, "playground-shatter");
  await sleep(2800);
  check((await page.evaluate(() => window.ply2dPlayground.debris.count)) === 0, "debris expires");
  await page.click('[data-model="walker"]');
  await page.waitForFunction(() => window.ply2dPlayground.frames.length === 6, { timeout: 4000 });
  const f0 = await page.evaluate(() => window.ply2dPlayground.flip.frame);
  await sleep(500);
  const f1 = await page.evaluate(() => window.ply2dPlayground.flip.frame);
  check(f0 !== f1 || (await page.evaluate(() => window.ply2dPlayground.flip.playing)), "walker flipbook plays");
  check(!(await page.$eval("#animBox", (el) => el.hidden)), "animation panel shown");
  await page.select("#clip", "idle");
  await sleep(300);
  check((await page.evaluate(() => window.ply2dPlayground.flip.clip)) === "idle", "clip select switches clip");
  await pixelStats(c, "playground-walker");
  // "All frames" export: one PNG with every frame side by side; playback state is restored afterwards.
  const ex = await page.evaluate(async () => {
    const pg = window.ply2dPlayground;
    let href = "";
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { href = this.href; };
    const before = { clip: pg.flip.clip, playing: pg.flip.playing };
    document.getElementById("exFrames").click();
    await new Promise((r) => setTimeout(r, 50));
    HTMLAnchorElement.prototype.click = orig;
    const img = new Image();
    await new Promise((r, j) => { img.onload = r; img.onerror = j; img.src = href; });
    const cv = document.getElementById("stage");
    return { ok: img.width === cv.width * pg.flip.frames.length && img.height === cv.height, clip: pg.flip.clip === before.clip, playing: pg.flip.playing === before.playing };
  });
  check(ex.ok, "all-frames export is one PNG with every frame");
  check(ex.clip && ex.playing, "all-frames export restores playback state");
  await drag(page, "#stage", -160, 30);
  await sleep(200);
  await page.click('[data-model="lamp"]');
  await sleep(300);
  await pixelStats(c, "playground-lamp-glow");
  // File drop path: feed a generated .vox through the hidden file input.
  const voxPath = path.join(outDir, "drop-test.vox");
  fs.writeFileSync(voxPath, makeVox());
  const input = await page.$("#file");
  await input.uploadFile(voxPath);
  await page.waitForFunction(() => window.ply2dPlayground.frames[0]?.name !== "lamp", { timeout: 4000 });
  check((await page.$eval("#err", (el) => el.textContent)) === "", "dropped .vox loads without error");
  await pixelStats(c, "playground-vox");
});

function makeVox() {
  const cat = (...p) => Buffer.concat(p.map((x) => Buffer.from(x)));
  const i32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeInt32LE(x, i * 4)); return b; };
  const chunk = (id, content, kids = Buffer.alloc(0)) => cat(Buffer.from(id), i32(content.length, kids.length), content, kids);
  const vox = [];
  for (let x = 0; x < 10; x++) for (let y = 0; y < 10; y++) for (let z = 0; z < 6; z++) if (z < 2 || (x > 2 && x < 7 && y > 2 && y < 7)) vox.push([x, y, z, z < 2 ? 40 : 200]);
  return cat(Buffer.from("VOX "), i32(150), chunk("MAIN", Buffer.alloc(0), cat(chunk("SIZE", i32(10, 10, 6)), chunk("XYZI", cat(i32(vox.length), Buffer.from(vox.flat()))))));
}

await browser.close();
server.close();

let failed = 0;
for (const r of results) {
  console.log(`\n${r.name}  (${r.ms} ms)`);
  for (const c of r.checks) { console.log(`  ${c.ok ? "✓" : "✗"} ${c.what}`); if (!c.ok) failed++; }
}
console.log(`\n${failed ? `${failed} check(s) failed` : "all e2e checks passed"} — screenshots in ${path.relative(root, outDir)}/`);
process.exit(failed ? 1 : 0);
