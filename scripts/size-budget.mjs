// Bundle-size budget: esbuild (minify, browser, react external) + gzip -9 per entry.
// Usage: node scripts/size-budget.mjs [--write]   (--write records current sizes as the baseline)
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const budgetFile = path.join(root, "bench", "size-budget.json");

// name -> import statement measured (tree-shaken through dist/)
const ENTRIES = {
  // README "renderer only" row: stage, rasterizer, shadows, outlines, decals, stage compositing, volume decode/build.
  "core-renderer": `export { createStage, compositeStage, drawVolumeInverse, drawProjectedShadow, applyOutlines, drawDecal, makeLight, decodeStripVolume, createVolume } from "./dist/index.js";`,
  "core+cache": `export { createStage, compositeStage, drawVolumeInverse, drawProjectedShadow, applyOutlines, drawDecal, makeLight, decodeStripVolume, createVolume } from "./dist/index.js"; export { createTurntableCache, blitCachedSprite } from "./dist/cache.js";`,
  "controller": `export { createSpriteStack } from "./dist/index.js";`,
  "index-all": `export * from "./dist/index.js";`,
  "scene": `export * from "./dist/scene.js";`,
  "fx": `export * from "./dist/fx.js";`,
  "rig": `export * from "./dist/rig.js";`,
  "react": `export * from "./dist/react.js";`,
  "importers": `export * from "./dist/importers/index.js";`,
};
// Optional entries that appear in later phases.
const OPTIONAL = {
  "shading": `export * from "./dist/shading.js";`,
  "post": `export * from "./dist/post.js";`,
  "anim": `export * from "./dist/anim.js";`,
  "edit": `export * from "./dist/edit.js";`,
  "worker": `export * from "./dist/worker.js";`,
  "worker-runtime": `export * from "./dist/worker-runtime.js";`,
  "lights": `export * from "./dist/lights.js";`,
  "upscale": `export * from "./dist/upscale.js";`,
};

// Measures what a browser loads up front: the entry chunk plus everything it imports statically.
// Lazily imported chunks (dynamic import()) are excluded, matching the README's "initial" sizes.
async function measure(code) {
  const r = await build({
    stdin: { contents: code, resolveDir: root, loader: "js", sourcefile: "entry.js" },
    bundle: true, minify: true, format: "esm", platform: "browser", target: "es2022",
    write: false, external: ["react", "react-dom", "node:*"], logLevel: "silent",
    splitting: true, outdir: path.join(root, ".size-tmp"), metafile: true,
  });
  const outputs = r.metafile.outputs;
  const entry = Object.keys(outputs).find((k) => outputs[k].entryPoint);
  const seen = new Set();
  const visit = (k) => {
    if (seen.has(k)) return;
    seen.add(k);
    for (const imp of outputs[k].imports) if (imp.kind === "import-statement" && outputs[imp.path]) visit(imp.path);
  };
  visit(entry);
  let raw = 0, gzip = 0;
  for (const f of r.outputFiles) {
    const rel = path.relative(root, f.path).split(path.sep).join("/");
    if (!seen.has(rel)) continue;
    raw += f.contents.length;
    gzip += zlib.gzipSync(f.contents, { level: 9 }).length;
  }
  return { raw, gzip };
}

const write = process.argv.includes("--write");
const budget = fs.existsSync(budgetFile) ? JSON.parse(fs.readFileSync(budgetFile, "utf8")) : {};
const results = {};
let fail = false;
const all = { ...ENTRIES };
for (const [k, v] of Object.entries(OPTIONAL)) {
  if (fs.existsSync(path.join(root, "dist", `${k}.js`))) all[k] = v;
}
for (const [name, code] of Object.entries(all)) {
  if (name.startsWith("_")) continue;
  const m = await measure(code);
  results[name] = m.gzip;
  const b = budget[name];
  const limit = b ? b.limit : undefined;
  const status = limit === undefined ? "new" : m.gzip <= limit ? "ok" : "OVER";
  if (status === "OVER") fail = true;
  console.log(`${name.padEnd(16)} ${(m.gzip / 1024).toFixed(2).padStart(7)} KiB gzip` +
    (limit ? `  (limit ${(limit / 1024).toFixed(2)} KiB, baseline ${(b.baseline / 1024).toFixed(2)})  ${status}` : "  (no budget)"));
}
if (write) {
  const next = { ...budget };
  for (const [name, gz] of Object.entries(results)) {
    if (name.startsWith("_")) continue;
    if (!next[name]) {
      // The \`ply2d\` entry (core-*, controller, index-all) may grow 512 bytes total (plan rule 2);
      // feature subpaths get 15% headroom.
      const slack = name.startsWith("core") || name === "controller" || name === "index-all" ? 512 : Math.round(gz * 0.15);
      next[name] = { baseline: gz, limit: gz + slack };
    }
  }
  fs.mkdirSync(path.dirname(budgetFile), { recursive: true });
  fs.writeFileSync(budgetFile, JSON.stringify(next, null, 2) + "\n");
  console.log(`wrote ${path.relative(root, budgetFile)}`);
}
if (fail) {
  console.error("size budget exceeded");
  process.exit(1);
}
