import { describe, expect, it } from "vitest";
import {
  applyOutlines,
  compositeStage,
  computeNormals,
  createStage,
  createVolume,
  decodeStripVolume,
  drawDecal,
  drawVolumeInverse,
  encodeStrip,
  makeLight,
  MAT_CHROME,
  MAT_GLASS,
  packRgba,
  rotZXY,
  unpackRgba,
} from "../src/index.js";
import { renderSpriteSheet } from "../src/cache.js";
import {
  auditGait,
  centeredDiff,
  createGaitController,
  GAIT_LATERAL_QUADRUPED,
  gaussianSmooth,
  solveLimbIK2,
} from "../src/rig.js";

describe("core stage, volume, and rasterizer", () => {
  it("builds, mirrors, bevels, computes normals, and round-trips a Volume via encodeStrip/decodeStripVolume", () => {
    const vol = createVolume(10, 12, 8, { name: "crate" })
      .fillBox(1, 1, 0, 8, 10, 6, [200, 120, 60])
      .set(1, 2, 3, [100, 180, 240], MAT_GLASS)
      .set(2, 1, 5, [255, 230, 140], MAT_CHROME, true)
      .mirrorX()
      .bevel(1)
      .build({ normals: true });

    expect(vol.name).toBe("crate");
    expect(vol.hasSpec).toBe(true);
    expect(vol.hasEmi).toBe(true);
    expect(vol.vNorm).not.toBeNull();
    // 3-axis outer box corner (1,1,0) should be chamfered away by bevel(1)
    expect(vol.occ[0 * 120 + 1 * 10 + 1]).toBe(0);
    // Mirror copied (1,2,3) -> (8,2,3)
    expect(vol.mat[3 * 120 + 2 * 10 + 8]).toBe(MAT_GLASS);

    const enc = encodeStrip(vol);
    expect(enc.manifest.format).toBe("ply2d-stack/1");
    expect(enc.manifest.size).toEqual([10, 12, 8]);
    expect(enc.slices.width).toBe(80);
    expect(enc.slices.height).toBe(12);
    expect(enc.normals).toBeDefined();
    expect(enc.materials).toBeDefined();
    expect(enc.emissive).toBeDefined();

    const round = decodeStripVolume(enc.slices, { name: enc.manifest.name, w: 10, l: 12, h: 8 }, {
      normals: enc.normals,
      materials: enc.materials,
      emissive: enc.emissive,
    });
    expect(round.occCount).toBe(vol.occCount);
    expect(round.palCount).toBe(vol.palCount);
    expect(round.hasEmi).toBe(true);
    expect(round.hasSpec).toBe(true);
    expect(Array.from(round.occ)).toEqual(Array.from(vol.occ));
  });

  it("clearFull wipes stale depth even when area is <= 25%, and compositeStage guards self-ID write-back", () => {
    const dst = createStage(64, 64);
    dst.clearFull(0);
    // Simulate an unmarked stale depth write that clear()'s dirty-rect fast path would miss
    dst.zBuf[30 * 64 + 30] = 500;
    dst.idBuf[30 * 64 + 30] = 99;
    dst.clearFull(0);
    expect(dst.zBuf[30 * 64 + 30]).toBe(-1e9);
    expect(dst.idBuf[30 * 64 + 30]).toBe(0);

    // Build a tiny private actor stage and composite it into dst with selfId=99
    const src = createStage(16, 16);
    src.clearFull(0);
    for (let y = 4; y < 12; y++) {
      for (let x = 4; x < 12; x++) {
        src.setPixel(x, y, packRgba(80, 140, 90), 5 + x * 0.1, 128);
      }
    }
    // Closer world pixel at (26, 26) with depth 200 blocks that single pixel
    dst.setPixel(26, 26, packRgba(255, 0, 0), 200, 256);
    compositeStage(dst, src, 20, 20, 10, { selfId: 99, writeDepth: true, scale: 0.75 });
    expect(dst.buf32[26 * 64 + 26]).toBe(packRgba(255, 0, 0));
    // Adjacent actor pixel was written with selfId=99 and marked dirty so clear() cleans it next frame
    expect(dst.idBuf[24 * 64 + 24]).toBe(99);
    dst.clear(0);
    expect(dst.idBuf[24 * 64 + 24]).toBe(0);
    expect(dst.zBuf[24 * 64 + 24]).toBe(-1e9);
  });

  it("stage.pick returns partId, depth, and emissive for rendered voxels", () => {
    const vol = createVolume(6, 6, 6).fillBox(0, 0, 0, 5, 5, 5, [40, 200, 240], 0, true).build();
    const st = createStage(32, 32);
    st.clear(0);
    drawVolumeInverse(st, vol, { M: rotZXY(0, 0, 0), bx: -2.5, by: -2.5, bz: 0, partId: 7 }, {
      originX: 16, originY: 18, light: makeLight(),
    });
    const hit = st.pick(16, 16);
    expect(hit).not.toBeNull();
    expect(hit?.partId).toBe(7);
    expect(hit?.emissive).toBe(true);
    expect(st.pick(0, 0)).toBeNull();
  });

  it("drawDecal renders a crisp inverse-mapped quad obeying zBuf", () => {
    const st = createStage(32, 32);
    st.clearFull(0);
    const tex = new Uint32Array(4 * 4).fill(packRgba(255, 255, 0));
    st.setPixel(11, 11, packRgba(10, 10, 10), 50, 128);
    drawDecal(st, tex, 4, 4, [10, 10, 10], [1, 0, 0], [0, 1, 0], 3);
    expect(st.buf32[11 * 32 + 11]).toBe(packRgba(10, 10, 10));
    expect(st.buf32[10 * 32 + 10]).toBe(packRgba(255, 255, 0));
    expect(unpackRgba(st.buf32[10 * 32 + 10])).toEqual([255, 255, 0, 255]);
  });

  it("renderSpriteSheet generates an N-direction turntable sheet", () => {
    const vol = createVolume(6, 10, 6).fillBox(1, 1, 0, 4, 8, 5, [190, 70, 60]).build({ normals: true });
    computeNormals(vol);
    const sheet = renderSpriteSheet(vol, { directions: 8, frameSize: 24, outline: true, shadow: true });
    expect(sheet.width).toBe(24 * 8);
    expect(sheet.height).toBe(24);
    expect(sheet.data.some((v, i) => i % 4 === 3 && v === 255)).toBe(true);
  });

  it("solveLimbIK2 reports solved ankle for rendered-slide auditing and smooth gait stays C1", () => {
    const over = solveLimbIK2([0, 0, 20], [100, 0, 0], 20, 20);
    expect(over.reachRatio).toBeGreaterThan(1);
    expect(over.clamped).toBe(true);
    expect(Math.hypot(over.ankle[0], over.ankle[2] - 20)).toBeLessThanOrEqual(40);

    const audit = auditGait([
      { legs: [{ reachRatio: 0.8, yaw: 0, foot: [10, 0, 0], ankle: [10, 0, 0], active: false }] },
      { legs: [{ reachRatio: 1.2, yaw: 0, foot: [10, 0, 0], ankle: [10.4, 0, 0], active: false }] },
    ]);
    expect(audit.maxStanceSlide).toBe(0);
    expect(audit.maxRenderedSlide).toBeCloseTo(0.4, 5);

    const legs = [
      { stanceLocal: [-8, -10] as [number, number] },
      { stanceLocal: [8, -10] as [number, number] },
      { stanceLocal: [-8, 10] as [number, number] },
      { stanceLocal: [8, 10] as [number, number] },
    ];
    const gait = createGaitController(legs, { groups: GAIT_LATERAL_QUADRUPED, stepDur: 0.2, strideThresh: 4, swingCurve: "smooth" });
    gait.reset(0, 0, 0);
    let maxZ = 0;
    for (let i = 0; i <= 120; i++) {
      const gs = gait.step(i / 60, { bx: 0, by: -(i / 60) * 18, turn: 0, vy: -18 });
      for (let k = 0; k < 4; k++) if (gs.fz[k] > maxZ) maxZ = gs.fz[k];
    }
    expect(maxZ).toBeGreaterThan(5);
    expect(gait.stepEvents.length).toBeGreaterThan(0);

    // Zero-phase Gaussian smoothing reduces a sharp kink without shifting a symmetric peak
    const raw = [0, 0, 0, 0, 10, 0, 0, 0, 0];
    const sm = gaussianSmooth(raw, 1.2, 2);
    expect(sm[4]).toBeGreaterThan(sm[3]);
    expect(sm[3]).toBeCloseTo(sm[5], 8);
    const diff = centeredDiff([0, 2, 4, 6], 0.5);
    expect(Array.from(diff)).toEqual([4, 4, 4, 4]);
  });

  it("applyOutlines works with planeHysteresis enabled on banked thin wings", () => {
    const wing = createVolume(20, 6, 2).fillBox(0, 0, 0, 19, 5, 1, [210, 215, 220]).build();
    const st = createStage(64, 64);
    st.clear(0);
    drawVolumeInverse(st, wing, { M: rotZXY(0.2, 0.1, 0.8), bx: -9.5, by: -2.5, bz: -0.5, partId: 1 }, {
      originX: 32, originY: 32, light: makeLight(), planeHysteresis: 0.3,
    });
    applyOutlines(st);
    expect(st.dirtyX1).toBeGreaterThan(st.dirtyX0);
  });
});
