import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodePng } from "../src/importers/png.js";

const cliPath = path.resolve(import.meta.dirname, "../dist/cli.js");

describe("ply2d CLI", () => {
  it("converts OBJ+MTL (with boolean --fill before input) to strip, normals, sheet, and manifest, then inspects it", async () => {
    expect(fs.existsSync(cliPath), "run `npm run build` before `npm test`").toBe(true);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ply2d-cli-"));
    try {
      const mtl = "newmtl Red\nKd 0.9 0.2 0.1\n";
      const obj = [
        "mtllib box.mtl",
        "o box",
        "usemtl Red",
        "v 0 0 0", "v 1 0 0", "v 1 1 0", "v 0 1 0",
        "v 0 0 1", "v 1 0 1", "v 1 1 1", "v 0 1 1",
        "f 1 2 3 4", "f 5 6 7 8", "f 1 2 6 5", "f 2 3 7 6", "f 3 4 8 7", "f 4 8 5 1",
      ].join("\n");
      fs.writeFileSync(path.join(dir, "box.mtl"), mtl);
      const objPath = path.join(dir, "box.obj");
      fs.writeFileSync(objPath, obj);
      const outDir = path.join(dir, "out");

      const out = execFileSync(process.execPath, [
        cliPath, "convert", "--fill", objPath, "-o", outDir, "--resolution", "8", "--sheet", "4",
      ], { encoding: "utf8" });
      expect(out).toMatch(/wrote box\.stack\.json/);

      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "box.stack.json"), "utf8"));
      expect(manifest.format).toBe("ply2d-stack/1");
      expect(manifest.files.slices).toBe("box_slices.png");
      expect(manifest.files.normals).toBe("box_normals.png");
      expect(manifest.files.sheet).toBe("box_sheet_4.png");

      const stripImg = await decodePng(new Uint8Array(fs.readFileSync(path.join(outDir, "box_slices.png"))));
      expect(stripImg.width).toBe(manifest.size[0] * manifest.slices);
      expect(stripImg.height).toBe(manifest.size[1]);

      const inspected = JSON.parse(execFileSync(process.execPath, [
        cliPath, "inspect", path.join(outDir, "box_slices.png"), "--slices", String(manifest.slices),
      ], { encoding: "utf8" }));
      expect(inspected.voxels).toBe(manifest.voxels);

      const inspectedManifest = JSON.parse(execFileSync(process.execPath, [
        cliPath, "inspect", path.join(outDir, "box.stack.json"),
      ], { encoding: "utf8" }));
      expect(inspectedManifest.voxels).toBe(manifest.voxels);
      expect(inspectedManifest.hasNormals).toBe(true);

      const ver = execFileSync(process.execPath, [cliPath, "--version"], { encoding: "utf8" }).trim();
      expect(ver).toMatch(/^\d+\.\d+\.\d+/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
