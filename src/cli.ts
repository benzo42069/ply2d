import fs from "node:fs";
import path from "node:path";
import { renderSpriteSheet } from "./cache.js";
import { parseAseprite } from "./importers/aseprite.js";
import { parseGlbToVolume } from "./importers/glb.js";
import { parseObjToVolume } from "./importers/obj.js";
import { decodePng, encodePng } from "./importers/png.js";
import { parseVox } from "./importers/vox.js";
import { computeNormals, decodeStripVolume, encodeStrip } from "./volume.js";
import type { Volume } from "./types.js";

const HELP = `ply2d — zero-WebGL 2.5D pixel-art converter & inspector

Usage:
  ply2d convert <input> -o <outDir> [options]
  ply2d inspect <input> [--slices <n>]

Supported inputs:
  .glb        glTF 2.0 binary 3D model (auto-voxelized)
  .obj        Wavefront OBJ 3D model (auto-loads companion .mtl if referenced)
  .vox        MagicaVoxel scene/model (preserves palette, scene graph, materials)
  .ase/.aseprite  Aseprite file (stacks visible layers bottom-to-top)
  .png        Horizontal slice strip (pass --slices <n>)

Options:
  -o, --out <dir>       Output directory (default: current directory)
  --name <name>         Override asset base name
  --resolution <n>      Voxel resolution along longest axis for .glb/.obj (default: 32)
  --colors <n>          Palette quantization cap for .glb/.obj, 0 = exact (default: 32)
  --up <y|z>            Up axis for .glb/.obj (default: y)
  --fill                Solid-fill closed mesh interiors
  --slices <n>          Slice count when reading a raw .png strip
  --frame <n>           Frame index for .aseprite (default: 0)
  --no-normals          Skip generating/writing normal map strip
  --sheet <n>           Also export an N-direction turntable sprite sheet PNG (e.g. 16)
`;

const BOOL_FLAGS = new Set(["fill", "help"]);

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
    else positional.push(a);
  }
  return { positional, flags };
}

async function readInputVolume(filePath: string, flags: Record<string, string | boolean>): Promise<Volume> {
  const ext = path.extname(filePath).toLowerCase();
  const baseName = typeof flags.name === "string" ? flags.name : path.basename(filePath, ext);
  const bytes = new Uint8Array(fs.readFileSync(filePath));
  const resolution = typeof flags.resolution === "string" ? Number(flags.resolution) : 32;
  const colors = typeof flags.colors === "string" ? Number(flags.colors) : 32;
  const axisUp = flags.up === "z" ? "z" : "y";
  const fill = flags.fill === true;
  const normals = flags.normals !== false;

  if (ext === ".vox") return parseVox(bytes, { name: baseName, normals });
  if (ext === ".ase" || ext === ".aseprite") {
    const frame = typeof flags.frame === "string" ? Number(flags.frame) : 0;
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
  if (ext === ".png") {
    const slices = typeof flags.slices === "string" ? Number(flags.slices) : 0;
    if (!Number.isInteger(slices) || slices < 1) {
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
  throw new Error(`Unsupported input extension '${ext}' (expected .glb, .obj, .vox, .ase, .aseprite, or .png)`);
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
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
    if (typeof flags.sheet === "string") {
      const dirs = Number(flags.sheet);
      const sheet = renderSpriteSheet(vol, { directions: dirs, outline: true });
      files.sheet = `${vol.name}_sheet_${dirs}.png`;
      fs.writeFileSync(path.join(outDir, files.sheet), await encodePng(sheet));
    }
    encoded.manifest.files = files;
    const manifestName = `${vol.name}.stack.json`;
    fs.writeFileSync(path.join(outDir, manifestName), JSON.stringify(encoded.manifest, null, 2) + "\n");
    process.stdout.write(`wrote ${manifestName} (${vol.w}x${vol.l}x${vol.h}, ${vol.occCount} voxels, ${vol.palCount} colors)\n`);
    return;
  }

  throw new Error(`Unknown command '${cmd}' (expected 'convert' or 'inspect')`);
}

main().catch((err: unknown) => {
  process.stderr.write(`ply2d error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
