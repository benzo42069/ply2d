import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");

const cliPath = path.join(root, "dist", "cli.js");
if (fs.existsSync(cliPath)) {
  const src = fs.readFileSync(cliPath, "utf8");
  if (!src.startsWith("#!")) {
    fs.writeFileSync(cliPath, `#!/usr/bin/env node\n${src}`);
  }
  fs.chmodSync(cliPath, 0o755);
}

const reactPath = path.join(root, "dist", "react.js");
if (fs.existsSync(reactPath)) {
  const src = fs.readFileSync(reactPath, "utf8");
  if (!src.startsWith('"use client"') && !src.startsWith("'use client'")) {
    fs.writeFileSync(reactPath, `"use client";\n${src}`);
  }
}

await build({
  entryPoints: [path.join(root, "src", "runtime-bundle.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  mainFields: ["module", "main"],
  outfile: path.join(root, "skills", "sprite-stacking", "scripts", "runtime.js"),
  banner: {
    js: [
      "// Zero-dependency deterministic 2.5D slice-stacking runtime (generated from src/ via `npm run build`).",
      "// Works identically in Browser Canvas 2D, OffscreenCanvas, Node.js, Bun, and headless Skia workers.",
    ].join("\n"),
  },
});
