import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parseAsepriteFrames, parseAseprite } from "../src/importers/aseprite.js";
import { parseVox, parseVoxFrames } from "../src/importers/vox.js";
import { loadFrames } from "../src/importers/load.js";
import { createFlipbook } from "../src/anim.js";
import { decodePng } from "../src/importers/png.js";
import { decodeStripVolume } from "../src/index.js";

const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((s, x) => s + x.length, 0)); let k = 0; for (const x of p) { o.set(x, k); k += x.length; } return o; };
const chunk = (type: number, body: Uint8Array) => { const c = new Uint8Array(6 + body.length); const dv = new DataView(c.buffer); dv.setUint32(0, c.length, true); dv.setUint16(4, type, true); c.set(body, 6); return c; };
const str = (s: string) => { const b = new TextEncoder().encode(s); const o = new Uint8Array(2 + b.length); new DataView(o.buffer).setUint16(0, b.length, true); o.set(b, 2); return o; };

/** 3x3 RGBA Aseprite: 2 layers, 4 frames with durations, tags, and a linked cel. */
function buildAnimatedAse(): Uint8Array {
  const layer = (name: string) => { const n = str(name); const d = new Uint8Array(16 + n.length); new DataView(d.buffer).setUint16(0, 1, true); d[12] = 255; d.set(n, 16); return chunk(0x2004, d); };
  const cel = (li: number, px: number[], x = 0, y = 0) => {
    const d = new Uint8Array(20 + 9 * 4); const dv = new DataView(d.buffer);
    dv.setUint16(0, li, true); dv.setInt16(2, x, true); dv.setInt16(4, y, true); d[6] = 255; dv.setUint16(7, 0, true);
    dv.setUint16(16, 3, true); dv.setUint16(18, 3, true);
    for (let i = 0; i < 9; i++) if (px[i]) { d[20 + i * 4] = px[i]; d[20 + i * 4 + 3] = 255; }
    return chunk(0x2005, d);
  };
  const linked = (li: number, frame: number) => { const d = new Uint8Array(18); const dv = new DataView(d.buffer); dv.setUint16(0, li, true); d[6] = 255; dv.setUint16(7, 1, true); dv.setUint16(16, frame, true); return chunk(0x2005, d); };
  const tags = () => {
    const tag = (from: number, to: number, dir: number, name: string) => { const fixed = new Uint8Array(17); const dv = new DataView(fixed.buffer); dv.setUint16(0, from, true); dv.setUint16(2, to, true); fixed[4] = dir; return cat(fixed, str(name)); };
    const head = new Uint8Array(10); new DataView(head.buffer).setUint16(0, 2, true);
    return chunk(0x2018, cat(head, tag(0, 1, 0, "idle"), tag(1, 3, 2, "walk")));
  };
  const frame = (dur: number, chunks: Uint8Array[]) => {
    const body = cat(...chunks); const h = new Uint8Array(16); const dv = new DataView(h.buffer);
    dv.setUint32(0, 16 + body.length, true); dv.setUint16(4, 0xf1fa, true); dv.setUint16(6, chunks.length, true); dv.setUint16(8, dur, true); dv.setUint32(12, chunks.length, true);
    return cat(h, body);
  };
  const ground = [200, 200, 200, 200, 200, 200, 200, 200, 200];
  const frames = [
    frame(80, [layer("ground"), layer("head"), tags(), cel(0, ground), cel(1, [0, 0, 0, 0, 250, 0, 0, 0, 0])]),
    frame(120, [linked(0, 0), cel(1, [0, 250, 0, 0, 0, 0, 0, 0, 0])]),
    frame(0, [linked(0, 0), cel(1, [0, 0, 0, 0, 0, 0, 0, 250, 0])]), // duration 0 -> header speed
    frame(60, [linked(0, 0), cel(1, [250, 0, 0, 0, 0, 0, 0, 0, 0])]),
  ];
  const hdr = new Uint8Array(128); const hdv = new DataView(hdr.buffer);
  const total = 128 + frames.reduce((s, f) => s + f.length, 0);
  hdv.setUint32(0, total, true); hdv.setUint16(4, 0xa5e0, true); hdv.setUint16(6, frames.length, true);
  hdv.setUint16(8, 3, true); hdv.setUint16(10, 3, true); hdv.setUint16(12, 32, true); hdv.setUint16(18, 90, true);
  return cat(hdr, ...frames);
}

// --- MagicaVoxel helpers ---------------------------------------------------------------------
const i32 = (...v: number[]) => { const o = new Uint8Array(v.length * 4); const dv = new DataView(o.buffer); v.forEach((x, i) => dv.setInt32(i * 4, x, true)); return o; };
const vstr = (s: string) => { const b = new TextEncoder().encode(s); return cat(i32(b.length), b); };
const dict = (e: Array<[string, string]>) => cat(i32(e.length), ...e.map(([k, v]) => cat(vstr(k), vstr(v))));
const vchunk = (id: string, content: Uint8Array, children = new Uint8Array(0)) => cat(new TextEncoder().encode(id), i32(content.length, children.length), content, children);
const model = (size: [number, number, number], vox: Array<[number, number, number, number]>) =>
  cat(vchunk("SIZE", i32(...size)), vchunk("XYZI", cat(i32(vox.length), new Uint8Array(vox.flat()))));
const voxFile = (children: Uint8Array) => cat(new TextEncoder().encode("VOX "), i32(150), vchunk("MAIN", new Uint8Array(0), children));

/** Scene graph: root trn -> grp -> trn(animated translation, 3 keys) -> shp (2 model keys). */
function buildAnimatedVox(): Uint8Array {
  const m0 = model([2, 2, 2], [[0, 0, 0, 10], [1, 0, 0, 10]]);
  const m1 = model([2, 2, 2], [[0, 0, 0, 20], [0, 1, 1, 20]]);
  const trn = (id: number, child: number, frames: Array<Array<[string, string]>>) => vchunk("nTRN", cat(i32(id), dict([]), i32(child, -1, 0, frames.length), ...frames.map((f) => dict(f))));
  const graph = cat(
    trn(0, 1, [[]]),
    vchunk("nGRP", cat(i32(1), dict([]), i32(1, 2))),
    trn(2, 3, [[["_f", "0"], ["_t", "0 0 0"]], [["_f", "2"], ["_t", "4 0 0"]], [["_f", "3"], ["_t", "4 0 3"]]]),
    vchunk("nSHP", cat(i32(3), dict([]), i32(2), i32(0), dict([["_f", "0"]]), i32(1), dict([["_f", "1"]]))),
  );
  return voxFile(cat(m0, m1, graph));
}


/** One image layer, frame 0 holds it, every other frame is empty (hostile-input shape). */
function buildEmptyFramesAse(n: number, size: number): Uint8Array {
  const layerChunk = 6 + 18 + 1;
  const frame0 = 16 + layerChunk;
  const total = 128 + frame0 + (n - 1) * 16;
  const b = new Uint8Array(total); const dv = new DataView(b.buffer);
  dv.setUint32(0, total, true); dv.setUint16(4, 0xa5e0, true); dv.setUint16(6, n, true);
  dv.setUint16(8, size, true); dv.setUint16(10, size, true); dv.setUint16(12, 32, true);
  let off = 128;
  for (let f = 0; f < n; f++) {
    const sz = f === 0 ? frame0 : 16;
    dv.setUint32(off, sz, true); dv.setUint16(off + 4, 0xf1fa, true); dv.setUint16(off + 8, 100, true);
    dv.setUint32(off + 12, f === 0 ? 1 : 0, true);
    if (f === 0) {
      const c = off + 16; dv.setUint32(c, layerChunk, true); dv.setUint16(c + 4, 0x2004, true);
      const d = c + 6; dv.setUint16(d, 1, true); b[d + 12] = 255; dv.setUint16(d + 16, 1, true); b[d + 18] = 76;
    }
    off += sz;
  }
  return b;
}

describe("animation import", () => {
  it("parseAsepriteFrames returns every frame with durations, tags and linked cels resolved", async () => {
    const bytes = buildAnimatedAse();
    const { frames, durations, tags } = await parseAsepriteFrames(bytes, { normals: false });
    expect(frames.length).toBe(4);
    expect(durations).toEqual([80, 120, 90, 60]);
    expect(tags).toEqual([
      { name: "idle", from: 0, to: 1, direction: "forward", repeat: 0 },
      { name: "walk", from: 1, to: 3, direction: "pingpong", repeat: 0 },
    ]);
    for (const f of frames) { expect([f.w, f.l, f.h]).toEqual([3, 3, 2]); expect(f.sliceNonEmpty[0]).toBe(1); }
    const headCell = (f: (typeof frames)[number]) => { for (let i = 0; i < 9; i++) if (f.voxId[f.strideZ + i]) return i; return -1; };
    expect(frames.map(headCell)).toEqual([4, 1, 7, 0]);
    // single-frame API still matches frame 0/2
    const f2 = await parseAseprite(bytes, { frame: 2, normals: false });
    expect(Array.from(f2.voxId)).toEqual(Array.from(frames[2].voxId));
    const fb = createFlipbook({ frames, durations, clips: tags, clip: "walk" });
    expect(fb.frame).toBe(1);
  });

  it("parseVoxFrames follows nSHP model keys and nTRN transform keys in one aligned bounding box", () => {
    const bytes = buildAnimatedVox();
    const { frames } = parseVoxFrames(bytes, { normals: false });
    expect(frames.length).toBe(4);
    const sizes = new Set(frames.map((f) => `${f.w}x${f.l}x${f.h}`));
    expect(sizes.size).toBe(1);
    const count = (f: (typeof frames)[number]) => { let n = 0; for (const v of f.voxId) if (v) n++; return n; };
    expect(frames.map(count)).toEqual([2, 2, 2, 2]);
    const firstX = (f: (typeof frames)[number]) => { for (let x = 0; x < f.w; x++) for (let z = 0; z < f.h; z++) for (let y = 0; y < f.l; y++) if (f.voxId[z * f.strideZ + y * f.w + x]) return x; return -1; };
    const firstZ = (f: (typeof frames)[number]) => { for (let z = 0; z < f.h; z++) if (f.sliceNonEmpty[z]) return z; return -1; };
    expect(firstX(frames[2]) - firstX(frames[1])).toBe(4); // translated at key 2
    expect(firstZ(frames[3]) - firstZ(frames[2])).toBe(3); // lifted at key 3
    // parseVox (single frame) is still frame 0 in its own tight bounds
    const single = parseVox(bytes, { normals: false });
    expect(count(single)).toBe(2);
  });

  it("parseVoxFrames shares one Volume across held frames and bounds hostile key times", () => {
    const m0 = model([2, 2, 2], [[0, 0, 0, 10]]);
    const trn = (id: number, child: number, frames: Array<Array<[string, string]>>) => vchunk("nTRN", cat(i32(id), dict([]), i32(child, -1, 0, frames.length), ...frames.map((f) => dict(f))));
    const graph = (far: number) => cat(trn(0, 1, [[]]), vchunk("nGRP", cat(i32(1), dict([]), i32(1, 2))),
      trn(2, 3, [[["_f", "0"], ["_t", "0 0 0"]], [["_f", String(far)], ["_t", "3 0 0"]]]),
      vchunk("nSHP", cat(i32(3), dict([]), i32(1), i32(0), dict([]))));
    const t0 = performance.now();
    const { frames } = parseVoxFrames(voxFile(cat(m0, graph(2000))), { normals: false });
    expect(frames.length).toBe(2001);
    expect(new Set(frames).size).toBe(2);
    expect(frames[1999]).toBe(frames[0]);
    expect(frames[2000]).not.toBe(frames[0]);
    const huge = parseVoxFrames(voxFile(cat(m0, graph(1_000_000))), { normals: false });
    expect(huge.frames.length).toBe(4096);
    expect(new Set(huge.frames).size).toBe(1);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(() => parseVoxFrames(voxFile(cat(m0, graph(5))), { normals: false, maxVoxels: 1 })).toThrow(RangeError);
    // CLI --frames writes held frames once; loadFrames shares their Volume again.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ply2d-held-"));
    try {
      fs.writeFileSync(path.join(dir, "held.vox"), voxFile(cat(m0, graph(10))));
      const cliPath = path.resolve(import.meta.dirname, "..", "dist", "cli.js");
      execFileSync(process.execPath, [cliPath, "convert", path.join(dir, "held.vox"), "-o", path.join(dir, "out"), "--frames"]);
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "out", "held.stack.json"), "utf8"));
      expect(manifest.frames.files.length).toBe(11);
      expect(new Set(manifest.frames.files.map((f: { slices: string }) => f.slices)).size).toBe(2);
      expect(fs.readdirSync(path.join(dir, "out")).filter((f) => f.endsWith("_slices.png")).length).toBe(2);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parseAsepriteFrames shares volumes between identical frames and bounds hostile files", async () => {
    const t0 = performance.now();
    const { frames } = await parseAsepriteFrames(buildEmptyFramesAse(2000, 512), { normals: false });
    expect(frames.length).toBe(2000);
    expect(new Set(frames).size).toBe(1);
    expect(performance.now() - t0).toBeLessThan(2000);
    await expect(parseAsepriteFrames(buildEmptyFramesAse(5000, 8), { normals: false })).rejects.toThrow(RangeError);
    await expect(parseAsepriteFrames(buildEmptyFramesAse(10, 8), { normals: false, maxFrames: 9 })).rejects.toThrow(RangeError);
    // Distinct frames count towards maxCells (4 distinct 3x3x2 frames = 72 cells).
    await expect(parseAsepriteFrames(buildAnimatedAse(), { normals: false, maxCells: 71 })).rejects.toThrow(RangeError);
    expect((await parseAsepriteFrames(buildAnimatedAse(), { normals: false, maxCells: 72 })).frames.length).toBe(4);
  });

  it("parseVoxFrames bounds grid cells on both the model-list and scene-graph paths", () => {
    const t0 = performance.now();
    // No scene graph: one 200^3 SIZE followed by tiny models would allocate 12 full grids.
    const models = [model([200, 200, 200], [[0, 0, 0, 1]])];
    for (let i = 1; i < 12; i++) models.push(model([1, 1, 1], [[0, 0, 0, 1]]));
    expect(() => parseVoxFrames(voxFile(cat(...models)), { normals: false })).toThrow(RangeError);
    expect(parseVoxFrames(voxFile(cat(...models.slice(1, 4))), { normals: false, maxFrames: 2 }).frames.length).toBe(2);
    // Scene graph: two voxels very far apart make a huge shared bounding box.
    const m0 = model([1, 1, 1], [[0, 0, 0, 10]]);
    const trn = (id: number, child: number, fr: Array<Array<[string, string]>>) => vchunk("nTRN", cat(i32(id), dict([]), i32(child, -1, 0, fr.length), ...fr.map((f) => dict(f))));
    const far = cat(trn(0, 1, [[]]), vchunk("nGRP", cat(i32(1), dict([]), i32(1, 2))),
      trn(2, 3, [[["_f", "0"], ["_t", "0 0 0"]], [["_f", "1"], ["_t", "9000 9000 0"]]]),
      vchunk("nSHP", cat(i32(3), dict([]), i32(1), i32(0), dict([]))));
    expect(() => parseVoxFrames(voxFile(cat(m0, far)), { normals: false })).toThrow(RangeError);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it("parseVoxFrames treats multiple models without a scene graph as frames", () => {
    const bytes = voxFile(cat(model([2, 2, 1], [[0, 0, 0, 5]]), model([3, 2, 2], [[2, 1, 1, 6]]), model([1, 1, 1], [[0, 0, 0, 7]])));
    const { frames } = parseVoxFrames(bytes, { normals: false });
    expect(frames.map((f) => [f.w, f.l, f.h])).toEqual([[3, 2, 2], [3, 2, 2], [3, 2, 2]]);
  });

  it("loadFrames handles aseprite and vox bytes; CLI --frames writes a manifest that loadFrames reads back", async () => {
    const ase = buildAnimatedAse();
    const a = await loadFrames(ase, { normals: false });
    expect(a.frames.length).toBe(4);
    expect(a.clips.map((c) => c.name)).toEqual(["idle", "walk"]);
    const v = await loadFrames(buildAnimatedVox(), { normals: false });
    expect(v.frames.length).toBe(4);
    expect(v.durations).toEqual([100, 100, 100, 100]);

    const cliPath = path.resolve(import.meta.dirname, "..", "dist", "cli.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ply2d-frames-"));
    try {
      fs.writeFileSync(path.join(dir, "hero.aseprite"), ase);
      execFileSync(process.execPath, [cliPath, "convert", path.join(dir, "hero.aseprite"), "-o", path.join(dir, "out"), "--frames"]);
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "out", "hero.stack.json"), "utf8"));
      expect(manifest.frames.files.length).toBe(4);
      expect(manifest.frames.durations).toEqual([80, 120, 90, 60]);
      expect(manifest.frames.clips[1]).toMatchObject({ name: "walk", direction: "pingpong" });
      expect(manifest.files.slices).toBe(manifest.frames.files[0].slices);
      expect(fs.existsSync(path.join(dir, "out", "hero_slices.png"))).toBe(false);
      // a stale frame file from an earlier, longer export is removed on re-export
      fs.writeFileSync(path.join(dir, "out", "hero_f9_slices.png"), "stale");
      execFileSync(process.execPath, [cliPath, "convert", path.join(dir, "hero.aseprite"), "-o", path.join(dir, "out"), "--frames"]);
      expect(fs.existsSync(path.join(dir, "out", "hero_f9_slices.png"))).toBe(false);
      expect(() => execFileSync(process.execPath, [cliPath, "convert", path.join(dir, "hero.aseprite"), "-o", path.join(dir, "o2"), "--frames", "--frame", "1"], { stdio: "pipe" })).toThrow();
      expect(fs.existsSync(path.join(dir, "o2"))).toBe(false);
      // Every written frame strip decodes back to the same voxels as the parsed frames.
      const [w, l, h] = manifest.size;
      for (let i = 0; i < 4; i++) {
        const img = await decodePng(new Uint8Array(fs.readFileSync(path.join(dir, "out", manifest.frames.files[i].slices))));
        const vol = decodeStripVolume(img, { w, l, h });
        const occ = (v: typeof vol) => Array.from(v.voxId, (x) => (x ? 1 : 0));
        expect(occ(vol), `frame ${i}`).toEqual(occ(a.frames[i]));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
