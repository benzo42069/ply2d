import { describe, expect, it } from "vitest";
import { createStage, createVolume, packRgba } from "../src/index.js";
import { compositeFxZ, createFxBuffer, hasTangentCrossed, splatFxDiscZ } from "../src/fx.js";
import { createCamera, createLoop, createScene, resolveOverlaps2D } from "../src/scene.js";

describe("fx and scene game utilities", () => {
  it("splatFxDiscZ and compositeFxZ hide back-side puffs and prevent outline bleed onto closer voxels", () => {
    const st = createStage(32, 32);
    st.clearFull(0);
    const fx = createFxBuffer(32, 32);
    // Closer solid voxel wall at x=16, y=16, depth=100
    st.setPixel(16, 16, packRgba(10, 20, 30), 100, 128);
    // Farther puff centered right next to it at depth=0
    splatFxDiscZ(fx, st, 15, 16, 3, 240, 1, 0);
    compositeFxZ(fx, st, { 1: [packRgba(150, 140, 120), packRgba(230, 220, 200)] }, { outlineCol: packRgba(0, 0, 0) });
    // Closer voxel must not be overwritten by the puff OR by its 1px outline
    expect(st.buf32[16 * 32 + 16]).toBe(packRgba(10, 20, 30));
    // Adjacent open pixel receives the puff
    expect(st.buf32[16 * 32 + 14]).not.toBe(0);
  });

  it("hasTangentCrossed detects CCW and CW cable-wrap crossings", () => {
    expect(hasTangentCrossed([0, 0], [10, 0], [20, 5], 1)).toBe(true);
    expect(hasTangentCrossed([0, 0], [10, 0], [20, -5], 1)).toBe(false);
    expect(hasTangentCrossed([0, 0], [10, 0], [20, -5], -1)).toBe(true);
  });

  it("createCamera computes quantized integer origin with sub-pixel remainder and exact unproject", () => {
    const cam = createCamera({ x: 10.25, y: 20, squash: 0.5, lift: 1 });
    const q = cam.quantizedOrigin(100, 80, 4);
    expect(q.originX).toBe(40);
    expect(q.offsetX).toBeCloseTo(-1, 6);
    const p = cam.project(22, 34, 6, 100, 80);
    const [ux, uy] = cam.unproject(p.x, p.y, 6, 100, 80);
    expect(ux).toBeCloseTo(22, 6);
    expect(uy).toBeCloseTo(34, 6);
  });

  it("createScene renders entities and picks the front-most entity by art pixel", () => {
    const box = createVolume(10, 10, 10).fillBox(0, 0, 0, 9, 9, 9, [200, 80, 70]).build();
    const scene = createScene(64, 64, { shadows: false });
    scene.add({ id: "back", volume: box, x: 0, y: -12, z: 0 });
    scene.add({ id: "front", volume: box, x: 0, y: 12, z: 0 });
    scene.render();
    const backHit = scene.pick(32, 22);
    const frontHit = scene.pick(32, 38);
    expect(backHit?.id).toBe("back");
    expect(frontHit?.id).toBe("front");
    expect(scene.remove("front")).toBe(true);
    expect(scene.get("front")).toBeUndefined();
  });

  it("resolveOverlaps2D pushes overlapping orthographic bodies apart while leaving fixed bodies pinned", () => {
    const a = { x: 0, y: 0, radius: 10, fixed: true };
    const b = { x: 4, y: 0, radius: 10 };
    const contacts = resolveOverlaps2D([a, b], { squash: 0.68, iterations: 3 });
    expect(contacts).toBeGreaterThan(0);
    expect(a.x).toBe(0);
    expect(b.x).toBeGreaterThanOrEqual(19.9);
  });

  it("createLoop clamps huge frame deltas and runs fixed-timestep ticks deterministically", () => {
    let ticks = 0, renders = 0;
    const loop = createLoop(() => { ticks++; }, () => { renders++; }, { fixedDt: 1 / 60, maxFrameDt: 0.05 });
    loop.step(10); // clamped to 0.05s -> 3 ticks at 1/60s
    expect(ticks).toBe(3);
    expect(renders).toBe(1);
  });
});
