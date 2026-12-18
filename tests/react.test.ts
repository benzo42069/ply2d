import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { createVolume, parseColor } from "../src/index.js";
import {
  SpriteRig,
  SpriteScene,
  SpriteStack,
  useSpriteVolume,
  type SpriteSceneHandle,
  type SpriteStackHandle,
} from "../src/react.js";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("React adapter", () => {
  it("SpriteStack shading presets and ao prop change the render; ao bakes once and ao=false ignores it", () => {
    const mk = () => createVolume(12, 12, 8).fillBox(0, 0, 0, 11, 11, 1, [180, 180, 180]).fillBox(0, 0, 2, 3, 11, 7, [200, 120, 90]).build({ normals: true });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const ref = createRef<SpriteStackHandle>();
    const snap = () => Array.from(ref.current!.controller!.stage.buf32);
    const vol = mk();
    act(() => { root.render(createElement(SpriteStack, { ref, src: vol, pauseOffscreen: false })); });
    const plain = snap();
    act(() => { root.render(createElement(SpriteStack, { ref, src: vol, pauseOffscreen: false, shading: "warm" })); });
    const warm = snap();
    expect(warm).not.toEqual(plain);
    act(() => { root.render(createElement(SpriteStack, { ref, src: vol, pauseOffscreen: false, ao: true })); });
    expect(vol.vAO).toBeTruthy();
    const withAO = snap();
    expect(withAO).not.toEqual(plain);
    act(() => { root.render(createElement(SpriteStack, { ref, src: vol, pauseOffscreen: false, ao: false })); });
    expect(snap()).toEqual(plain);
    const onError = vi.fn();
    act(() => { root.render(createElement(SpriteStack, { ref, src: vol, pauseOffscreen: false, shading: "nope" as never, onError })); });
    expect(onError).toHaveBeenCalledWith(expect.any(RangeError));
    act(() => root.unmount());
    container.remove();
  });

  it("mounts SpriteStack with a Volume passed to src, forwards imperative ref, and sets a11y attributes", () => {
    const vol = createVolume(6, 6, 4).fillBox(0, 0, 0, 5, 5, 3, [200, 90, 50]).build();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const ref = createRef<SpriteStackHandle>();
    const onLoad = vi.fn();

    act(() => {
      root.render(
        createElement(SpriteStack, {
          ref,
          src: vol,
          scale: 3,
          interactive: true,
          autoSpin: true,
          spread: 1.2,
          outline: "#111",
          shadow: { offset: [0.5, 0.25] },
          background: "#f4f2ec",
          defaultYaw: 1.2,
          onLoad,
          "aria-label": "Test cube",
          className: "custom",
        }),
      );
    });

    const canvas = container.querySelector("canvas");
    expect(canvas).not.toBeNull();
    expect(canvas?.className).toContain("ply2d-canvas");
    expect(canvas?.className).toContain("custom");
    expect(canvas?.getAttribute("aria-label")).toBe("Test cube");
    expect(canvas?.getAttribute("tabindex")).toBe("0");
    expect(canvas?.dataset.status).toBe("ready");
    expect(onLoad).not.toHaveBeenCalled();
    expect(ref.current?.getPose().yaw).toBeCloseTo(1.2, 5);

    act(() => {
      ref.current?.setPose({ yaw: 0.25, pitch: 0.1 });
      ref.current?.explode(10);
    });
    expect(ref.current?.getPose().yaw).toBeCloseTo(0.25, 5);

    act(() => {
      ref.current?.reset();
    });
    expect(ref.current?.getPose().yaw).toBeCloseTo(1.2, 5);

    act(() => {
      root.render(createElement(SpriteStack, { src: vol, interactive: { keyboard: false } }));
    });
    expect(canvas?.getAttribute("tabindex")).toBeNull();

    act(() => root.unmount());
    container.remove();
  });

  it("mounts SpriteRig and SpriteScene with unified props and updates scene reactively without teardown", () => {
    const vol = createVolume(4, 4, 4).fillBox(0, 0, 0, 3, 3, 3, [60, 180, 220]).build();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const sceneRef = createRef<SpriteSceneHandle>();
    let readyCount = 0;

    const renderPair = (bg: string, shadow: boolean) =>
      createElement("div", null,
        createElement(SpriteRig, {
          parts: [{ name: "body", w: 4, l: 4, h: 4, offset: [0, 0, 0], pivot: [2, 2, 2] }],
          volumes: { body: vol },
          paused: true,
          size: 32,
          spacing: 1,
          scale: 2,
          background: bg,
          outline: "#111",
          shadow,
        }),
        createElement(SpriteScene, {
          ref: sceneRef,
          size: [64, 48],
          spacing: 1.5,
          scale: 2,
          background: bg,
          outline: "#222",
          shadow,
          paused: true,
          onReady: (scene) => {
            readyCount++;
            scene.add({ id: "hero", volume: vol });
          },
        }),
      );

    act(() => root.render(renderPair("#f4f2ec", false)));
    expect(readyCount).toBe(1);
    const scene = sceneRef.current?.scene;
    expect(scene?.get("hero")).toBeDefined();
    expect(scene?.shadows).toBe(false);
    expect(scene?.background).toBe(parseColor("#f4f2ec"));
    expect(scene?.camera.lift).toBe(1.5);
    expect(container.querySelectorAll("canvas").length).toBe(2);

    // Inline `size: [64, 48]` and prop tweaks must update the existing scene rather than recreating it.
    act(() => root.render(renderPair("#ece9e0", true)));
    expect(readyCount).toBe(1);
    expect(sceneRef.current?.scene).toBe(scene);
    expect(scene?.shadows).toBe(true);
    expect(scene?.background).toBe(parseColor("#ece9e0"));
    expect(scene?.stage.buf32[0]).toBe(parseColor("#ece9e0"));

    act(() => root.unmount());
    container.remove();
  });

  it("useSpriteVolume resolves a Volume synchronously on first render and reports invalid input errors", async () => {
    const vol = createVolume(4, 4, 2).fillBox(0, 0, 0, 3, 3, 1, [10, 200, 120]).build();
    const container = document.createElement("div");
    const root = createRoot(container);
    const states: string[] = [];

    function Probe({ src }: { src: typeof vol | Uint8Array | null }) {
      const res = useSpriteVolume(src);
      states.push(res.status);
      return createElement("span", null, res.status);
    }

    act(() => root.render(createElement(Probe, { src: vol })));
    expect(states).toEqual(["ready"]);
    expect(container.textContent).toBe("ready");

    act(() => root.render(createElement(Probe, { src: null })));
    expect(states[states.length - 1]).toBe("idle");

    await act(async () => {
      root.render(createElement(Probe, { src: new Uint8Array([9, 9, 9, 9]) }));
    });
    await vi.waitFor(() => {
      expect(states).toContain("error");
    });

    act(() => root.unmount());
  });
});
