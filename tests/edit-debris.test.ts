import { describe, expect, it } from "vitest";
import { editVolume } from "../src/edit.js";
import { computeAO } from "../src/shading.js";
import { createDebris } from "../src/fx.js";
import { createFlipbook } from "../src/anim.js";
import { createScene } from "../src/scene.js";
import { createSpriteStack, createStage, createVolume, encodeStrip, MAT_CHROME, packRgba, rotZXY } from "../src/index.js";
import type { Volume } from "../src/index.js";
import { makeCar, makeHouse, renderVolume } from "./fixtures.js";

/** Rebuild an equivalent volume from scratch through the public builder (ground truth). */
function rebuild(v: Volume, ao: boolean): Volume {
  const ed = editVolume(v);
  const b = createVolume(v.w, v.l, v.h);
  for (let z = 0; z < v.h; z++) for (let y = 0; y < v.l; y++) for (let x = 0; x < v.w; x++) {
    const s = ed.get(x, y, z);
    if (s) b.set(x, y, z, s.color, s.material, s.emissive);
  }
  const out = b.build({ normals: true });
  return ao ? computeAO(out) : out;
}
const poses = [{ yaw: 0.4 }, { yaw: 2.2, pitch: 0.4 }, { yaw: 4.1, roll: 1.2 }, { yaw: 1.57, pitch: 1.3 }];

describe("editVolume (ply2d/edit)", () => {
  it("carve, fill, paint, set and remove render exactly like a volume rebuilt from scratch", () => {
    for (const withAO of [false, true]) {
      const house = withAO ? computeAO(makeHouse()) : makeHouse();
      const ed = editVolume(house);
      const removed = ed.carveSphere(10, 16, 6, 3.2);
      expect(removed.length).toBeGreaterThan(20);
      expect(removed[0].color.length).toBe(3);
      ed.fillSphere(18, 4, 12, 2.5, [40, 200, 90]);
      ed.paintSphere(6, 6, 10, 3, [250, 250, 40], MAT_CHROME);
      ed.set(0, 0, 17, [10, 20, 250], 0, true); // new colour, new extreme of the bounds, emissive
      for (let x = 0; x < 6; x++) ed.set(x, 19, 0, [x * 40, 255 - x * 30, 7]); // several new colours
      expect(ed.remove(0, 0, 0)).not.toBeNull();
      expect(ed.remove(0, 0, 0)).toBeNull();
      expect(ed.dirty).toBe(true);
      const v0 = house.version ?? 0;
      ed.commit();
      expect(house.version).toBe(v0 + 1);
      expect(ed.dirty).toBe(false);
      const truth = rebuild(house, withAO);
      for (const p of poses) {
        expect(Array.from(renderVolume(house, { ...p, size: 64 }).buf32), JSON.stringify({ withAO, p })).toEqual(Array.from(renderVolume(truth, { ...p, size: 64 }).buf32));
      }
    }
  });

  it("palette growth beyond 255 colours widens the index type and keeps rendering correct", () => {
    const v = createVolume(20, 20, 2).fillBox(0, 0, 0, 19, 19, 0, [100, 100, 100]).build({ normals: true });
    const ed = editVolume(v);
    for (let i = 0; i < 300; i++) ed.set(i % 20, Math.floor(i / 20) % 20, 1, [i % 256, (i * 7) % 256, (i * 13) % 256]);
    ed.commit();
    expect(v.palCount).toBeGreaterThan(255);
    expect(v.vPal instanceof Uint16Array).toBe(true);
    expect(Array.from(renderVolume(v, { size: 48 }).buf32)).toEqual(Array.from(renderVolume(rebuild(v, false), { size: 48 }).buf32));
  });

  it("free ids survive across editors, spec/emissive flags clear when those voxels go, manifest counts real voxels", () => {
    const v = createVolume(6, 6, 4).fillBox(0, 0, 0, 5, 5, 1, [90, 90, 90]).fillBox(2, 2, 2, 2, 2, 2, [250, 250, 250], MAT_CHROME, true).build({ normals: true });
    expect(v.hasSpec && v.hasEmi).toBe(true);
    const occ0 = v.occCount;
    const e1 = editVolume(v);
    e1.remove(2, 2, 2); e1.remove(0, 0, 0);
    e1.commit();
    expect(v.hasSpec).toBe(false);
    expect(v.hasEmi).toBe(false);
    const e2 = editVolume(v); // a new editor reuses the ids freed by the first
    e2.set(5, 5, 3, [10, 10, 10]); e2.set(4, 5, 3, [10, 10, 10]);
    e2.commit();
    expect(v.occCount).toBe(occ0);
    let real = 0;
    for (const id of v.voxId) if (id) real++;
    expect(encodeStrip(v).manifest.voxels).toBe(real);
  });

  it("scenes re-bake cached-entity shadows after an edit (volume.version)", () => {
    const car = makeCar();
    const scene = createScene(96, 80, { background: 0 });
    const cache = { steps: 8, quantize: (a: number) => Math.round(a / (Math.PI / 4)) * (Math.PI / 4), get: () => ({ runCount: 0, runs: new Int16Array(0), px: new Uint32Array(0), dz: new Float32Array(0), minDx: 0, minDy: 0, maxDx: -1, maxDy: -1 }), clear() {}, stats: () => ({ hits: 0, misses: 0, steps: 8 }) };
    scene.add({ id: "c", volume: car, cache });
    scene.render();
    const before = Array.from(scene.stage.shBuf).filter(Boolean).length;
    const ed = editVolume(car);
    ed.carveSphere(car.w / 2, car.l / 2, 4, 6);
    ed.commit();
    scene.render();
    expect(Array.from(scene.stage.shBuf).filter(Boolean).length).toBeLessThan(before);
  });
});

describe("createDebris (ply2d/fx)", () => {
  it("throws carved voxels outward, falls under gravity, settles, expires; deterministic per seed", () => {
    const run = (seed: number) => {
      const v = makeHouse();
      const removed = editVolume(v).carveSphere(10, 10, 9, 4);
      const d = createDebris({ seed, life: 3 });
      const M = rotZXY(0.3, 0, 0);
      d.spawnVoxels(removed, { M, bx: -10, by: -10, bz: 0 }, { impulse: 60 });
      const n0 = d.count;
      const trace: number[] = [];
      for (let i = 0; i < 60; i++) { d.update(1 / 30); if (i % 10 === 0) trace.push(d.count); }
      return { n0, d, trace, removed: removed.length };
    };
    const a = run(7), b = run(7);
    expect(a.n0).toBe(a.removed);
    expect(a.trace).toEqual(b.trace);
    // after 2s everything has landed (z clamps to >= 0) and nothing has expired yet (life 3s ±25%)
    const st = createStage(96, 96);
    st.clear(0);
    a.d.draw(st, { originX: 48, originY: 60 });
    let drawn = 0;
    for (let i = 0; i < st.buf32.length; i++) if (st.buf32[i]) drawn++;
    expect(drawn).toBeGreaterThan(5);
    for (let i = 0; i < 40; i++) a.d.update(0.1);
    expect(a.d.count).toBe(0);
  });

  it("motion is frame-rate independent (30 vs 240 fps land within a voxel or two)", () => {
    const end = (fps: number) => {
      const d = createDebris({ life: 10, seed: 1 });
      d.spawn(0, 0, 10, 40, 10, 20, packRgba(255, 255, 255));
      for (let i = 0; i < fps * 3; i++) d.update(1 / fps);
      const st = createStage(400, 200); st.clear(0);
      d.draw(st, { originX: 100, originY: 100 });
      for (let k = 0; k < st.buf32.length; k++) if (st.buf32[k]) return [k % 400, (k / 400) | 0];
      return [-1, -1];
    };
    const [x30, y30] = end(30), [x240, y240] = end(240);
    expect(Math.abs(x30 - x240)).toBeLessThanOrEqual(3);
    expect(Math.abs(y30 - y240)).toBeLessThanOrEqual(2);
  });

  it("draws depth-tested: particles behind a nearer surface are hidden", () => {
    const d = createDebris({ life: 10 });
    d.spawn(0, -20, 0, 0, 0, 0, packRgba(255, 0, 0));
    const st = createStage(32, 32);
    st.clear(0);
    st.setPixel(16, Math.round(16 + (-20) * 0.68), packRgba(0, 0, 255), 1e6, 128);
    d.draw(st, { originX: 16, originY: 16 });
    expect(st.buf32[Math.round(16 - 20 * 0.68) * 32 + 16]).toBe(packRgba(0, 0, 255));
    const open = createStage(32, 32); open.clear(0);
    d.draw(open, { originX: 16, originY: 16 });
    expect(open.buf32[Math.round(16 - 20 * 0.68) * 32 + 16]).toBe(packRgba(255, 0, 0));
  });
});

describe("frames in controller and scene", () => {
  it("the controller advances a flipbook and draws its frames; paused stops it", () => {
    let queue: FrameRequestCallback[] = [];
    const g = globalThis as unknown as { requestAnimationFrame: unknown; cancelAnimationFrame: unknown };
    const saved = [g.requestAnimationFrame, g.cancelAnimationFrame];
    g.requestAnimationFrame = (cb: FrameRequestCallback) => { queue.push(cb); return queue.length; };
    g.cancelAnimationFrame = () => {};
    try {
      const f0 = makeCar(), f1 = makeHouse();
      const fb = createFlipbook({ frames: [f0, f1], durations: 50 });
      const ctrl = createSpriteStack(document.createElement("canvas"), { frames: fb, pauseOffscreen: false, size: 72 });
      const snap = () => Array.from(ctrl.stage.buf32);
      const a = snap();
      let t = 0;
      // first tick counts as 1/60 s, then 20 ms each: ~76 ms after 4 ticks = one 50 ms frame advanced
      for (let k = 0; k < 4; k++) { const q = queue; queue = []; q.forEach((cb) => cb((t += 20))); }
      expect(fb.frame).toBe(1);
      expect(snap()).not.toEqual(a);
      ctrl.update({ paused: true });
      const frozen = fb.frame;
      for (let k = 0; k < 6; k++) { const q = queue; queue = []; q.forEach((cb) => cb((t += 20))); }
      expect(fb.frame).toBe(frozen);
      ctrl.destroy();
    } finally {
      [g.requestAnimationFrame, g.cancelAnimationFrame] = saved;
    }
  });

  it("the controller wakes up again when an idle flipbook is played from outside", () => {
    let queue: FrameRequestCallback[] = [];
    const g = globalThis as unknown as { requestAnimationFrame: unknown; cancelAnimationFrame: unknown };
    const saved = [g.requestAnimationFrame, g.cancelAnimationFrame];
    g.requestAnimationFrame = (cb: FrameRequestCallback) => { queue.push(cb); return queue.length; };
    g.cancelAnimationFrame = () => {};
    try {
      const fb = createFlipbook({ frames: [makeCar(), makeHouse(), makeCar()], durations: 30, clips: [{ name: "once", from: 0, to: 1, repeat: 1 }, { name: "loop", from: 1, to: 2 }], clip: "once" });
      const ctrl = createSpriteStack(document.createElement("canvas"), { frames: fb, pauseOffscreen: false });
      let t = 0;
      for (let k = 0; k < 20 && queue.length; k++) { const q = queue; queue = []; q.forEach((cb) => cb((t += 20))); }
      expect(fb.playing).toBe(false);
      expect(queue.length).toBe(0); // loop went idle
      fb.play("loop");
      expect(queue.length).toBeGreaterThan(0); // subscription rescheduled the loop
      for (let k = 0; k < 3; k++) { const q = queue; queue = []; q.forEach((cb) => cb((t += 20))); }
      expect(fb.frame).toBe(2);
      ctrl.destroy();
      queue = []; // drop frames requested before destroy (the stubbed cancelAnimationFrame is a no-op)
      fb.play("once", { restart: true });
      expect(queue.length).toBe(0); // unsubscribed on destroy
    } finally {
      [g.requestAnimationFrame, g.cancelAnimationFrame] = saved;
    }
  });

  it("scene entities draw their FrameSource's current volume", () => {
    const fb = createFlipbook({ frames: [makeCar(), makeHouse()], durations: 100 });
    const s = createScene(96, 80);
    s.add({ id: "anim", frames: fb });
    s.render();
    const a = Array.from(s.stage.buf32);
    fb.update(0.15);
    s.render();
    expect(Array.from(s.stage.buf32)).not.toEqual(a);
  });
});
