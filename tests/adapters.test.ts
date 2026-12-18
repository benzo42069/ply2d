import { describe, expect, it } from "vitest";
import { SpriteStack as PhaserSpriteStack } from "../adapters/phaser/SpriteStack.js";
import {
  resolveAutoSpin,
  resolveInteraction,
  resolveOutline,
  resolveShadow,
} from "../src/controller.js";
import { createSpriteStack, createVolume, packRgba, parseColor } from "../src/index.js";

function makeMockPhaserScene() {
  const makeImage = (texture: string, frame: number) => ({
    kind: "image" as const,
    texture,
    frame,
    rotation: 0,
    tint: null as number | null,
    tintFill: null as number | null,
    alpha: 1,
    setRotation(r = 0) { this.rotation = r; return this; },
    setTint(c = 0xffffff) { this.tint = c; return this; },
    setTintFill(c = 0xffffff) { this.tintFill = c; return this; },
    clearTint() { this.tint = null; this.tintFill = null; return this; },
    setAlpha(a = 1) { this.alpha = a; return this; },
    setTexture(t: string, f = 0) { this.texture = t; this.frame = f as number; return this; },
  });

  const makeContainer = (x = 0, y = 0) => {
    const c = {
      kind: "container" as const,
      x,
      y,
      scaleX: 1,
      scaleY: 1,
      depth: 0,
      visible: true,
      destroyed: false,
      children: [] as unknown[],
      setScale(sx = 1, sy = sx) { c.scaleX = sx; c.scaleY = sy; return c; },
      setPosition(nx = 0, ny = 0) { c.x = nx; c.y = ny; return c; },
      setDepth(d: number) { c.depth = d; return c; },
      setVisible(v: boolean) { c.visible = v; return c; },
      add(child: unknown) { c.children.push(child); return c; },
      addAt(child: unknown, index = 0) { c.children.splice(index, 0, child); return c; },
      destroy() { c.destroyed = true; c.children.length = 0; },
    };
    return c;
  };

  return {
    add: {
      container: makeContainer,
      image: (_x: number, _y: number, texture: string, frame = 0) => makeImage(texture, frame),
    },
  };
}

describe("parseColor", () => {
  it("accepts hex shorthand/full with alpha, transparent, tuples, and packed uint32", () => {
    expect(parseColor("#f0a")).toBe(packRgba(255, 0, 170, 255));
    expect(parseColor("#f0a8")).toBe(packRgba(255, 0, 170, 136));
    expect(parseColor("#123456")).toBe(packRgba(0x12, 0x34, 0x56, 255));
    expect(parseColor("#12345678")).toBe(packRgba(0x12, 0x34, 0x56, 0x78));
    expect(parseColor("transparent")).toBe(0);
    expect(parseColor("none")).toBe(0);
    expect(parseColor([10, 20, 30])).toBe(packRgba(10, 20, 30, 255));
    expect(parseColor([10, 20, 30, 40])).toBe(packRgba(10, 20, 30, 40));
    expect(parseColor(0x11223344)).toBe(0x11223344);
  });

  it("rejects malformed color strings", () => {
    expect(() => parseColor("#12g")).toThrow(RangeError);
    expect(() => parseColor("#12345")).toThrow(RangeError);
    expect(() => parseColor("not-a-color")).toThrow(RangeError);
  });
});

describe("adapter option resolvers and vanilla controller", () => {
  it("resolves shorthand flags consistently", () => {
    expect(resolveAutoSpin(undefined)).toBe(0);
    expect(resolveAutoSpin(false)).toBe(0);
    expect(resolveAutoSpin(true)).toBe(0.5);
    expect(resolveAutoSpin(-1.2)).toBe(-1.2);

    expect(resolveInteraction(undefined)).toEqual({ drag: false, tilt: false, light: false, shatter: false, keyboard: false });
    expect(resolveInteraction(true)).toEqual({ drag: true, tilt: true, light: false, shatter: false, keyboard: true });
    expect(resolveInteraction({ light: true, keyboard: false })).toEqual({ drag: true, tilt: true, light: true, shatter: false, keyboard: false });

    expect(resolveOutline(false, false)).toBeNull();
    expect(resolveOutline(true, true)).toEqual({ isSpread: true });
    expect(resolveOutline("#111", false)).toEqual({ outlineCol: parseColor("#111"), isSpread: false });
    expect(resolveOutline({ color: "#222", creaseDepth: 3 }, false)).toMatchObject({
      outlineCol: parseColor("#222"),
      creaseDepth: 3,
      isSpread: false,
    });

    expect(resolveShadow(false, 0, 10, 20, 0.68)).toBeNull();
    expect(resolveShadow({ near: "#000", offset: [0.6, 0.3], stride: 2 }, 0, 10, 20, 0.68)).toMatchObject({
      nearCol: parseColor("#000"),
      shiftX: 0.6,
      shiftY: 0.3,
      stride: 2,
    });
  });

  it("applies background, size, and keyboard reset (ignoring modifier shortcuts)", () => {
    const vol = createVolume(6, 6, 4).fillBox(0, 0, 0, 5, 5, 3, [200, 90, 50]).build();
    const canvas = document.createElement("canvas");
    const ctrl = createSpriteStack(canvas, {
      volume: vol,
      size: [40, 32],
      scale: 2,
      background: "#102030",
      yaw: 0.8,
      interactive: true,
    });

    expect(canvas.width).toBe(80);
    expect(canvas.height).toBe(64);
    expect(canvas.classList.contains("ply2d-canvas")).toBe(true);
    expect(canvas.getAttribute("tabindex")).toBe("0");
    expect(canvas.dataset.interactive).toBe("true");
    expect(ctrl.stage.buf32[0]).toBe(parseColor("#102030"));

    ctrl.setPose({ yaw: 2.0 });
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "r", metaKey: true }));
    expect(ctrl.getPose().yaw).toBeCloseTo(2.0, 5);

    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
    expect(ctrl.getPose().yaw).toBeCloseTo(0.8, 5);

    ctrl.update({ interactive: { keyboard: false } });
    expect(canvas.getAttribute("tabindex")).toBeNull();

    ctrl.destroy();
    expect(canvas.classList.contains("ply2d-canvas")).toBe(false);
    expect(canvas.dataset.interactive).toBeUndefined();
  });
});

describe("Phaser 3 adapter", () => {
  it("plays manifest frames: swaps every slice's texture, honours durations, clips and repeat", () => {
    const scene = makeMockPhaserScene();
    const stack = new PhaserSpriteStack(scene, 0, 0, "f0", 3, { shadow: true });
    stack.setFrames(["f0", "f1", "f2", "f3"], {
      durations: [100, 100, 200, 100],
      clips: [{ name: "walk", from: 1, to: 3, direction: "pingpong" }, { name: "hit", from: 0, to: 1, repeat: 1 }],
      clip: "walk",
    });
    const textures = () => new Set([...stack.layers, ...stack.shadowLayers].map((l) => (l as unknown as { texture: string }).texture));
    expect(stack.frame).toBe(1);
    expect([...textures()]).toEqual(["f1"]);
    const seen: number[] = [];
    for (let i = 0; i < 9; i++) { stack.update(0.05); seen.push(stack.frame); }
    // f1 100ms, f2 200ms, f3 100ms, f2 200ms...
    expect(seen).toEqual([1, 2, 2, 2, 2, 3, 3, 2, 2]);
    expect([...textures()]).toEqual(["f2"]);
    expect((stack.layers[2] as unknown as { frame: number }).frame).toBe(2); // slice index kept
    stack.play("hit");
    for (let i = 0; i < 20; i++) stack.update(0.05);
    expect(stack.frame).toBe(1); // played once, stopped on its last frame
    expect(() => stack.play("nope")).toThrow(RangeError);
  });

  it("ends finite ping-pong clips on the same frame as createFlipbook", async () => {
    const { createFlipbook } = await import("../src/anim.js");
    const { createVolume } = await import("../src/volume.js");
    const clips = [{ name: "pp", from: 0, to: 2, direction: "pingpong" as const, repeat: 1 }];
    const stack = new PhaserSpriteStack(makeMockPhaserScene(), 0, 0, "f0", 2);
    expect(stack.clip).toBeNull();
    stack.setFrames(["f0", "f1", "f2"], { durations: 100, clips, clip: "pp" });
    const v = createVolume(1, 1, 1).build();
    const fb = createFlipbook({ frames: [v, v, v], durations: 100, clips, clip: "pp" });
    for (let i = 0; i < 20; i++) { stack.update(0.05); fb.update(0.05); }
    expect(fb.playing).toBe(false);
    expect(stack.frame).toBe(fb.frame);
    expect(stack.frame).toBe(0);
  });

  it("rotates child images before Y-squashing parent pivots and layers shadows behind slices", () => {
    const scene = makeMockPhaserScene();
    const stack = new PhaserSpriteStack(scene, 100.4, 200.2, "car", 4, {
      yaw: 0.75,
      squash: 0.6,
      spacing: 2,
      shadowColor: 0x050607,
      shadowAlpha: 0.35,
      heightShade: 0.2,
    });

    expect(stack.container.x).toBe(100);
    expect(stack.container.y).toBe(200);
    expect(stack.container.depth).toBeCloseTo(200.2, 5);
    expect(stack.container.children.slice(0, 4)).toEqual(stack.shadowPivots);
    expect(stack.container.children.slice(4, 8)).toEqual(stack.pivots);

    for (let z = 0; z < 4; z++) {
      expect(stack.pivots[z].scaleY).toBeCloseTo(0.6, 5);
      expect(stack.pivots[z].children[0]).toBe(stack.layers[z]);
      expect(stack.layers[z].rotation).toBeCloseTo(0.75, 5);
      expect(stack.pivots[z].y).toBe(-z * 2);
      expect(stack.shadowPivots[z].scaleY).toBeCloseTo(0.6, 5);
      expect(stack.shadowLayers[z].rotation).toBeCloseTo(0.75, 5);
      expect(stack.shadowLayers[z].tintFill).toBe(0x050607);
      expect(stack.shadowLayers[z].alpha).toBeCloseTo(0.35, 5);
    }

    // Bottom slice is shaded darker; top slice is full brightness (tint cleared).
    expect(stack.layers[0].tint).toBe(0xcccccc);
    expect(stack.layers[3].tint).toBeNull();

    stack.yaw = -0.5;
    expect(stack.layers[2].rotation).toBeCloseTo(-0.5, 5);
    expect(stack.shadowLayers[2].rotation).toBeCloseTo(-0.5, 5);

    stack.spread = 3;
    expect(stack.pivots[2].y).toBe(-12);

    stack.destroy();
    expect(stack.container.destroyed).toBe(true);
    expect(stack.layers.length).toBe(0);
    expect(stack.shadowLayers.length).toBe(0);
  });

  it("allocates shadows lazily when toggled on, runs autoSpin and explode spring, and resets pose", () => {
    const scene = makeMockPhaserScene();
    const stack = new PhaserSpriteStack(scene, 0, 0, "car", 3, {
      yaw: 0.2,
      spacing: 2,
      autoSpin: 1.0,
      shadow: false,
    });

    expect(stack.shadowLayers.length).toBe(0);
    stack.shadow = true;
    expect(stack.shadowLayers.length).toBe(3);
    expect(stack.container.children.slice(0, 3)).toEqual(stack.shadowPivots);

    stack.shadow = false;
    expect(stack.shadowPivots[0].visible).toBe(false);

    stack.explode(20);
    stack.update(0.02);
    expect(stack.yaw).toBeCloseTo(0.22, 5);
    expect(stack.pivots[2].y).toBeLessThan(-4);

    stack.resetPose();
    expect(stack.yaw).toBeCloseTo(0.2, 5);
    expect(stack.pivots[2].y).toBe(-4);
  });
});
