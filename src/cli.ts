import fs from "node:fs";
import path from "node:path";
import { renderSpriteSheet } from "./cache.js";
import { parseAseprite, parseAsepriteFrames } from "./importers/aseprite.js";
import { parseGlbToVolume } from "./importers/glb.js";
import { parseObjToVolume } from "./importers/obj.js";
import { decodePng, encodePng } from "./importers/png.js";
import { parseVox, parseVoxFrames } from "./importers/vox.js";
import { computeNormals, decodeStripVolume, encodeStrip } from "./volume.js";
import type { RgbaImage, SpriteStackManifest, Volume } from "./types.js";

const HELP = `ply2d — zero-WebGL 2.5D pixel-art converter & inspector

Usage:
  ply2d convert <input> -o <outDir> [options]
  ply2d inspect <input> [--slices <n>]

Supported inputs:
  .glb            glTF 2.0 binary 3D model (auto-voxelized)
  .obj            Wavefront OBJ 3D model (auto-loads companion .mtl if referenced)
  .vox            MagicaVoxel scene/model (preserves palette, scene graph, materials)
  .ase/.aseprite  Aseprite file (stacks visible layers bottom-to-top)
  .stack.json     ply2d-stack/1 manifest written by \`ply2d convert\`
  .png            Horizontal slice strip (pass --slices <n>)

Options:
  -o, --out <dir>       Output directory (default: current directory)
  --name <name>         Override asset base name
  --resolution <n>      Voxel resolution along longest axis for .glb/.obj (default: 32)
  --colors <n>          Palette quantization cap for .glb/.obj, 0 = exact (default: 32)
  --up <y|z>            Up axis for .glb/.obj (default: y)
  --fill                Solid-fill closed mesh interiors
  --slices <n>          Slice count when reading a raw .png strip
  --frame <n>           Frame index for .aseprite (default: 0)
  --frames              Also export every animation frame of a .aseprite/.vox (manifest \`frames\`)
  --no-normals          Skip generating/writing normal map strip
  --sheet <n>           Also export an N-direction turntable sprite sheet PNG (e.g. 16)
  -v, --version         Print package version
  -h, --help            Show this help message
`;

const BOOL_FLAGS = new Set(["fill", "help", "version", "frames"]);

function readVersion(): string {
  const pkgPath = new URL("../package.json", import.meta.url);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
  return pkg.version ?? "0.0.0";
}

function parseIntFlag(raw: string | boolean | undefined, name: string, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`--${name} expects an integer between ${min} and ${max}`);
  }
  return n;
}

function parseArgs(argv: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-o" || a === "--out") flags.out = argv[++i] ?? "";
    else if (a.startsWith("--no-")) flags[a.slice(5)] = false;
    else if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!BOOL_FLAGS.has(key) && next !== undefined && !next.startsWith("-")) { flags[key] = next; i++; }
      else flags[key] = true;
    } else if (a === "-h") flags.help = true;
    else if (a === "-v") flags.version = true;
    else positional.push(a);
  }
  return { positional, flags };
}

async function readPngFile(filePath: string): Promise<RgbaImage> {
  return decodePng(new Uint8Array(fs.readFileSync(filePath)));
}

async function readInputVolume(filePath: string, flags: Record<string, string | boolean>): Promise<Volume> {
  const ext = path.extname(filePath).toLowerCase();
  const baseName = typeof flags.name === "string" ? flags.name : path.basename(filePath, ext).replace(/\.stack$/i, "");
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const resolution = parseIntFlag(flags.resolution, "resolution", 32, 2, 256);
  const colors = parseIntFlag(flags.colors, "colors", 32, 0, 255);
  const axisUp = flags.up === "z" ? "z" : "y";
  const fill = flags.fill === true;
  const normals = flags.normals !== false;

  if (ext === ".vox") return parseVox(bytes, { name: baseName, normals });
  if (ext === ".ase" || ext === ".aseprite") {
    const frame = parseIntFlag(flags.frame, "frame", 0, 0, 10000);
    return parseAseprite(bytes, { name: baseName, frame, normals });
  }
  if (ext === ".glb") {
    return parseGlbToVolume(bytes, { name: baseName, resolution, colors, axisUp, fill, normals });
  }
  if (ext === ".obj") {
    const text = new TextDecoder().decode(bytes);
    const mtlMatch = text.match(/^mtllib\s+(.+)$/m);
    let mtlText: string | undefined;
    if (mtlMatch) {
      const mtlPath = path.resolve(path.dirname(filePath), mtlMatch[1].trim());
      if (fs.existsSync(mtlPath)) mtlText = fs.readFileSync(mtlPath, "utf8");
    }
    return parseObjToVolume(text, { name: baseName, mtl: mtlText, resolution, colors, axisUp, fill, normals });
  }
  if (ext === ".json") {
    const manifest = JSON.parse(new TextDecoder().decode(bytes)) as SpriteStackManifest;
    if (!manifest.files?.slices) throw new Error("Manifest is missing `files.slices`");
    const dir = path.dirname(filePath);
    const sImg = await readPngFile(path.resolve(dir, manifest.files.slices));
    const nImg = manifest.files.normals ? await readPngFile(path.resolve(dir, manifest.files.normals)) : null;
    const mImg = manifest.files.materials ? await readPngFile(path.resolve(dir, manifest.files.materials)) : null;
    const eImg = manifest.files.emissive ? await readPngFile(path.resolve(dir, manifest.files.emissive)) : null;
    const h = manifest.slices ?? manifest.size?.[2] ?? 0;
    if (!Number.isInteger(h) || h < 1 || sImg.width % h !== 0) {
      throw new Error(`Manifest slice count ${h} does not divide strip width ${sImg.width}`);
    }
    const vol = decodeStripVolume(sImg, {
      name: typeof flags.name === "string" ? flags.name : manifest.name || baseName,
      w: manifest.size?.[0] ?? sImg.width / h,
      l: manifest.size?.[1] ?? sImg.height,
      h,
      pivot: manifest.pivot,
      offset: manifest.offset,
    }, { normals: nImg, materials: mImg, emissive: eImg });
    if (!nImg && normals) computeNormals(vol);
    return vol;
  }
  if (ext === ".png") {
    const slices = parseIntFlag(flags.slices, "slices", 0, 1, 1024);
    if (slices < 1) {
      throw new Error("Reading a raw .png strip requires --slices <n>");
    }
    const img = await decodePng(bytes);
    if (img.width % slices !== 0) {
      throw new Error(`PNG width ${img.width} is not divisible by --slices ${slices}`);
    }
    const vol = decodeStripVolume(img, { name: baseName, w: img.width / slices, l: img.height, h: slices });
    if (normals) computeNormals(vol);
    return vol;
  }
  throw new Error(`Unsupported input extension '${ext}' (expected .glb, .obj, .vox, .ase, .aseprite, .stack.json, or .png)`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  if (flags.version) {
    process.stdout.write(`${readVersion()}\n`);
    return;
  }
  const cmd = positional[0];
  if (!cmd || flags.help) {
    process.stdout.write(HELP);
    return;
  }
  const input = positional[1];
  if (!input) {
    process.stderr.write(`Missing input file.\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }
  const absIn = path.resolve(input);
  if (!fs.existsSync(absIn)) {
    throw new Error(`Input file not found: ${absIn}`);
  }
  const vol = await readInputVolume(absIn, flags);

  if (cmd === "inspect") {
    process.stdout.write(JSON.stringify({
      name: vol.name,
      size: [vol.w, vol.l, vol.h],
      slices: vol.h,
      voxels: vol.occCount,
      colors: vol.palCount,
      hasNormals: vol.vNorm !== null,
      hasSpecular: vol.hasSpec,
      hasEmissive: vol.hasEmi,
      pivot: vol.pivot,
    }, null, 2) + "\n");
    return;
  }

  if (cmd === "convert") {
    let anim: { frames: Volume[]; durations?: number[]; clips?: NonNullable<SpriteStackManifest["frames"]>["clips"] } | undefined;
    if (flags.frames) {
      // Validate and parse before writing anything.
      const ext = path.extname(absIn).toLowerCase();
      if (ext !== ".ase" && ext !== ".aseprite" && ext !== ".vox") throw new Error("--frames needs an animated .aseprite/.ase or .vox input");
      if (flags.frame !== undefined) throw new Error("--frames exports every frame; drop --frame");
      const inBytes = new Uint8Array(fs.readFileSync(absIn));
      const frameNormals = flags.normals !== false;
      if (ext === ".ase" || ext === ".aseprite") {
        const a = await parseAsepriteFrames(inBytes, { name: vol.name, normals: frameNormals });
        anim = { frames: a.frames, durations: a.durations, clips: a.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, direction: t.direction, repeat: t.repeat })) };
      } else {
        anim = { frames: parseVoxFrames(inBytes, { name: vol.name, normals: frameNormals }).frames };
      }
    }
    const outDir = path.resolve(typeof flags.out === "string" && flags.out ? flags.out : ".");
    fs.mkdirSync(outDir, { recursive: true });
    const wantNormals = flags.normals !== false;
    const encoded = encodeStrip(vol, { normals: wantNormals, materials: true, emissive: true });
    const files: NonNullable<typeof encoded.manifest.files> = { slices: `${vol.name}_slices.png` };
    fs.writeFileSync(path.join(outDir, files.slices), await encodePng(encoded.slices));
    if (encoded.normals) {
      files.normals = `${vol.name}_normals.png`;
      fs.writeFileSync(path.join(outDir, files.normals), await encodePng(encoded.normals));
    }
    if (encoded.materials) {
      files.materials = `${vol.name}_materials.png`;
      fs.writeFileSync(path.join(outDir, files.materials), await encodePng(encoded.materials));
    }
    if (encoded.emissive) {
      files.emissive = `${vol.name}_emissive.png`;
      fs.writeFileSync(path.join(outDir, files.emissive), await encodePng(encoded.emissive));
    }
    if (flags.sheet !== undefined) {
      const dirs = parseIntFlag(flags.sheet, "sheet", 16, 1, 360);
      const sheet = renderSpriteSheet(vol, { directions: dirs, outline: true });
      files.sheet = `${vol.name}_sheet_${dirs}.png`;
      fs.writeFileSync(path.join(outDir, files.sheet), await encodePng(sheet));
    }
    encoded.manifest.files = files;
    if (anim) {
      // Remove frame files left by an earlier export of the same model.
      const stale = new RegExp(`^${vol.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_f\\d+_(slices|normals|materials|emissive)\\.png$`);
      for (const f of fs.readdirSync(outDir)) if (stale.test(f)) fs.rmSync(path.join(outDir, f), { force: true });
      const frameFiles: NonNullable<SpriteStackManifest["frames"]>["files"] = [];
      // Frames that share a Volume (held keys, linked or empty frames) share one set of files.
      const written = new Map<Volume, (typeof frameFiles)[number]>();
      for (let i = 0; i < anim.frames.length; i++) {
        const prev = written.get(anim.frames[i]);
        if (prev) { frameFiles.push(prev); continue; }
        const fe = encodeStrip(anim.frames[i], { normals: wantNormals, materials: true, emissive: true });
        const base = `${vol.name}_f${i}`;
        const ff: (typeof frameFiles)[number] = { slices: `${base}_slices.png` };
        fs.writeFileSync(path.join(outDir, ff.slices), await encodePng(fe.slices));
        if (fe.normals) { ff.normals = `${base}_normals.png`; fs.writeFileSync(path.join(outDir, ff.normals), await encodePng(fe.normals)); }
        if (fe.materials) { ff.materials = `${base}_materials.png`; fs.writeFileSync(path.join(outDir, ff.materials), await encodePng(fe.materials)); }
        if (fe.emissive) { ff.emissive = `${base}_emissive.png`; fs.writeFileSync(path.join(outDir, ff.emissive), await encodePng(fe.emissive)); }
        written.set(anim.frames[i], ff);
        frameFiles.push(ff);
      }
      // Frame 0 is also the manifest's main strip so readers without animation support still work.
      const m0 = encodeStrip(anim.frames[0], { normals: false }).manifest;
      Object.assign(encoded.manifest, { size: m0.size, slices: m0.slices, pivot: m0.pivot, offset: m0.offset, voxels: m0.voxels, colors: m0.colors });
      // The single-frame strips written above are superseded by frame 0's files.
      for (const k of ["slices", "normals", "materials", "emissive"] as const) {
        const f = files[k];
        if (f) fs.rmSync(path.join(outDir, f), { force: true });
      }
      encoded.manifest.files = { ...frameFiles[0], ...(files.sheet ? { sheet: files.sheet } : {}) };
      encoded.manifest.frames = { files: frameFiles, ...(anim.durations ? { durations: anim.durations } : {}), ...(anim.clips?.length ? { clips: anim.clips } : {}) };
      process.stdout.write(`wrote ${frameFiles.length} animation frames (${written.size} distinct)\n`);
    }
    const manifestName = `${vol.name}.stack.json`;
    fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(encoded.manifest, null, 2) + "\n");
    const colorUnit = vol.palCount === 1 ? "color" : "colors";
    const [mw, ml, mh] = encoded.manifest.size;
    process.stdout.write(`wrote ${manifestName} (${mw}x${ml}x${mh}, ${encoded.manifest.voxels} voxels, ${vol.palCount} ${colorUnit})\n`);
    return;
  }

  throw new Error(`Unknown command '${cmd}' (expected 'convert' or 'inspect')`);
}

main().catch((err: unknown) => {
  process.stderr.write(`ply2d error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
