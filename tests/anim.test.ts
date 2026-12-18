import { describe, expect, it, vi } from "vitest";
import { controllerTarget, createFlipbook, createTimeline, EASINGS, steps } from "../src/anim.js";
import { createVolume } from "../src/index.js";
import type { Volume } from "../src/index.js";

const vols = (n: number): Volume[] => Array.from({ length: n }, (_, i) => createVolume(2, 2, 2).set(0, 0, 0, [i * 20, 0, 0]).build({ name: `f${i}` }));

describe("createFlipbook", () => {
  it("advances by per-frame durations and loops", () => {
    const fb = createFlipbook({ frames: vols(3), durations: [100, 200, 100] });
    const seen: number[] = [];
    for (let t = 0; t < 10; t++) { fb.update(0.05); seen.push(fb.frame); }
    // 0,0 (100ms) -> 1 for 200ms -> 2 for 100ms -> 0 ...
    expect(seen).toEqual([0, 1, 1, 1, 1, 2, 2, 0, 0, 1]);
    expect(fb.volume).toBe(fb.frames[1]);
  });

  it("plays clips in every direction, honours repeat and fires onEnd once", () => {
    const onEnd = vi.fn();
    const fb = createFlipbook({
      frames: vols(6), durations: 10, onEnd,
      clips: [
        { name: "fwd", from: 1, to: 3 },
        { name: "rev", from: 1, to: 3, direction: "reverse" },
        { name: "pp", from: 2, to: 5, direction: "pingpong", repeat: 2 },
        { name: "ppr", from: 0, to: 2, direction: "pingpong_reverse" },
      ],
    });
    const run = (name: string, n: number) => { fb.play(name, { restart: true }); const out = [fb.frame]; for (let i = 0; i < n; i++) { fb.update(0.01); out.push(fb.frame); } return out; };
    expect(run("fwd", 5)).toEqual([1, 2, 3, 1, 2, 3]);
    expect(run("rev", 4)).toEqual([3, 2, 1, 3, 2]);
    expect(run("ppr", 5)).toEqual([2, 1, 0, 1, 2, 1]);
    const pp = run("pp", 14);
    // two ping-pong passes, then it comes to rest back on its first frame
    expect(pp.slice(0, 14)).toEqual([2, 3, 4, 5, 4, 3, 2, 3, 4, 5, 4, 3, 2, 2]);
    expect(fb.playing).toBe(false);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith("pp", fb);
    expect(() => fb.play("nope")).toThrow(RangeError);
  });

  it("speed, pause, seek, a huge dt, and autoplay:false behave", () => {
    const fb = createFlipbook({ frames: vols(4), durations: 100, autoplay: false });
    expect(fb.update(1)).toBe(false);
    fb.play();
    fb.speed = 2;
    fb.update(0.05);
    expect(fb.frame).toBe(1);
    fb.pause();
    fb.update(1);
    expect(fb.frame).toBe(1);
    fb.seek(3);
    expect(fb.frame).toBe(3);
    expect(fb.playing).toBe(false);
    fb.play();
    expect(() => fb.update(1e7)).not.toThrow();
    expect(() => createFlipbook({ frames: [] })).toThrow(RangeError);
    expect(() => createFlipbook({ frames: vols(2), speed: Number.NaN })).toThrow(RangeError);
    expect(() => { fb.speed = -1; }).toThrow(RangeError);
  });

  it("a huge dt catches up in bounded work, firing callbacks for at most one cycle; finite clips finish", () => {
    let calls = 0;
    const fb = createFlipbook({ frames: vols(4), durations: 100, onFrame: () => calls++ });
    fb.update(1e6);
    expect(calls).toBeLessThanOrEqual(4);
    calls = 0;
    for (let i = 0; i < 5; i++) fb.update(1 / 60);
    expect(calls).toBeLessThanOrEqual(1);
    // phase is preserved: 1e6 s is a whole number of 0.4 s cycles
    const ref = createFlipbook({ frames: vols(4), durations: 100 });
    ref.update(0.25);
    const big = createFlipbook({ frames: vols(4), durations: 100 });
    big.update(400 + 0.25);
    expect(big.frame).toBe(ref.frame);

    const onEnd = vi.fn();
    const once = createFlipbook({ frames: vols(4), durations: 100, clips: [{ name: "hit", from: 0, to: 3, repeat: 2 }], clip: "hit", onEnd });
    once.update(1e6);
    expect(once.playing).toBe(false);
    expect(once.frame).toBe(3);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("seek outside the clip continues from there; play(sameClip) while paused resumes; notifications fire", () => {
    const fb = createFlipbook({ frames: vols(6), durations: 100, clips: [{ name: "a", from: 0, to: 2 }], clip: "a", autoplay: false });
    const note = vi.fn();
    const off = fb.subscribe!(note);
    expect(fb.playing).toBe(false);
    fb.update(0.15);
    expect(fb.frame).toBe(0); // autoplay:false with a clip stays paused
    fb.play("a"); // resume, not restart
    expect(note).toHaveBeenCalledTimes(1);
    fb.update(0.15);
    expect(fb.frame).toBe(1);
    fb.pause();
    fb.play("a");
    expect(fb.frame).toBe(1);
    fb.seek(4);
    expect(fb.clip).toBeNull();
    fb.play();
    fb.update(0.1);
    expect(fb.frame).toBe(5);
    expect(note.mock.calls.length).toBeGreaterThanOrEqual(4);
    off();
    fb.pause();
    const n = note.mock.calls.length;
    fb.play();
    expect(note.mock.calls.length).toBe(n);
  });
});

describe("createTimeline", () => {
  it("tweens on a sequence with positions and easing, deterministically regardless of dt slicing", () => {
    const build = () => {
      const o = { x: 0, y: 10 };
      const tl = createTimeline()
        .to(o, { x: 100 }, { duration: 1, ease: "linear" })
        .to(o, { y: 0 }, { duration: 0.5, ease: "linear", at: "<" })
        .to(o, { x: 50 }, { duration: 0.5, ease: "linear", at: "+=0.5" });
      return { o, tl };
    };
    const a = build();
    a.tl.update(0.25);
    expect(a.o.x).toBeCloseTo(25);
    expect(a.o.y).toBeCloseTo(5);
    a.tl.update(0.75);
    expect(a.o.x).toBeCloseTo(100);
    expect(a.o.y).toBeCloseTo(0);
    a.tl.update(0.75); // 1.75: second x tween (1.5..2.0) halfway
    expect(a.o.x).toBeCloseTo(75);
    expect(a.tl.duration).toBeCloseTo(2);
    const b = build();
    for (let i = 0; i < 175; i++) b.tl.update(0.01);
    expect(b.o.x).toBeCloseTo(a.o.x, 6);
    expect(b.o.y).toBeCloseTo(a.o.y, 6);
  });

  it("fires events once per pass, loops a fixed count, yoyos, completes; seek fires nothing", () => {
    const o = { v: 0 };
    const events: string[] = [];
    const onComplete = vi.fn();
    const tl = createTimeline({ loop: 2, onComplete, onEvent: (n) => events.push(n) })
      .event("start", 0)
      .to(o, { v: 10 }, { duration: 1, ease: "linear" })
      .event("mid", 0.5)
      .event("end");
    for (let i = 0; i < 40; i++) tl.update(0.1);
    expect(events).toEqual(["start", "mid", "end", "start", "mid", "end", "start", "mid", "end"]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(tl.playing).toBe(false);
    expect(o.v).toBeCloseTo(10);
    events.length = 0;
    tl.seek(0.5);
    expect(o.v).toBeCloseTo(5);
    expect(events).toEqual([]);

    const y = { v: 0 };
    const yo = createTimeline({ loop: true, yoyo: true }).to(y, { v: 1 }, { duration: 1, ease: "linear" });
    yo.update(1.25);
    expect(y.v).toBeCloseTo(0.75);
    yo.update(1);
    expect(y.v).toBeCloseTo(0.25);
  });

  it("overlapping tweens are deterministic under any dt slicing (start values resolved up front)", () => {
    const run = (stepDt: number) => {
      const o = { x: 0 };
      const tl = createTimeline().to(o, { x: 10 }, { duration: 1, ease: "linear" }).to(o, { x: 20 }, { duration: 1, ease: "linear", at: "-=0.5" });
      for (let t = 0; t < 0.9 - 1e-9; t += stepDt) tl.update(stepDt);
      tl.seek(1.0);
      return o.x;
    };
    // second tween starts at 0.5 from 5 (the first tween's value then); at 1.0 it is halfway: 12.5
    for (const dt of [0.25, 0.3, 0.9, 0.01]) expect(run(dt), `dt=${dt}`).toBeCloseTo(12.5, 9);
  });

  it("a call() that pauses stops the timeline exactly at its time", () => {
    const o = { x: 0 };
    let tl!: ReturnType<typeof createTimeline>;
    tl = createTimeline().to(o, { x: 2 }, { duration: 2, ease: "linear" }).call(() => tl.pause(), 1);
    tl.update(1.5);
    expect(tl.time).toBeCloseTo(1, 9);
    expect(o.x).toBeCloseTo(1, 9);
  });

  it("looping resets later tweens' properties to their start values", () => {
    const o = { a: 0, b: 0 };
    const tl = createTimeline({ loop: true })
      .to(o, { a: 1 }, { duration: 1, ease: "linear" })
      .to(o, { b: 1 }, { duration: 1, ease: "linear" });
    tl.update(2.5); // second pass, 0.5s in: a halfway, b back at its start
    expect(o.a).toBeCloseTo(0.5);
    expect(o.b).toBeCloseTo(0);
  });

  it("call(), on() listeners, wait(), explicit from, easing helpers and controllerTarget", () => {
    const o = { v: 0 };
    const hit = vi.fn(), listener = vi.fn();
    const tl = createTimeline().wait(0.5).call(hit).to(o, { v: 2 }, { duration: 0.5, from: { v: 1 }, ease: steps(2) }).event("done");
    const off = tl.on("done", listener);
    tl.update(0.6);
    expect(hit).toHaveBeenCalledTimes(1);
    expect(o.v).toBe(1); // steps(2) holds the start for the first half
    tl.update(0.5);
    expect(o.v).toBe(2);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    for (const [name, fn] of Object.entries(EASINGS)) {
      expect(fn(0), name).toBeCloseTo(0, 6);
      expect(fn(1), name).toBeCloseTo(1, 6);
    }
    let pose = { yaw: 0, pitch: 0, roll: 0 };
    const ctrl = { getPose: () => pose, setPose: (p: Partial<typeof pose>) => { pose = { ...pose, ...p }; }, update: vi.fn() };
    const t2 = createTimeline().to(controllerTarget(ctrl), { yaw: 2, spread: 3 }, { duration: 1, ease: "linear" });
    t2.update(0.5);
    expect(pose.yaw).toBeCloseTo(1);
    expect(ctrl.update).toHaveBeenLastCalledWith({ spread: 2 });
  });
});
