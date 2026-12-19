<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/hero-light.png" />
    <img src="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/hero-dark.png" alt="ply2d: zero-WebGL 2.5D pixel-art engine rendered on a plain 2D canvas" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/ply2d"><img src="https://img.shields.io/npm/v/ply2d?style=flat-square&label=npm&color=6d28d9&labelColor=18181b" alt="npm version" /></a>
  <a href="https://github.com/benzo42069/ply2d/blob/main/LICENSE"><img src="https://img.shields.io/badge/licence-MIT-18181b?style=flat-square" alt="MIT licence" /></a>
  <a href="#subpath-exports"><img src="https://img.shields.io/badge/renderer-10.0%20KiB%20gzip-18181b?style=flat-square" alt="10.0 KiB gzip renderer" /></a>
  <img src="https://img.shields.io/badge/dependencies-0-18181b?style=flat-square" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/WebGL-none-18181b?style=flat-square" alt="No WebGL required" />
  <img src="https://img.shields.io/badge/TypeScript-strict-18181b?style=flat-square" alt="Strict TypeScript" />
  <img src="https://img.shields.io/badge/React-18%20%7C%2019%20optional-18181b?style=flat-square" alt="React 18 and 19 optional peer" />
  <a href="https://sprite-stacking.dev/gallery"><img src="https://img.shields.io/badge/gallery-sprite--stacking.dev-18181b?style=flat-square" alt="Community gallery" /></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#formats-and-cli">Formats</a> ·
  <a href="#engine-adapters">Adapters</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#coding-agent-skill">Agent skill</a>
</p>

Bring a `.glb`, `.obj`, `.vox`, `.aseprite`, or PNG slice strip and render shaded, outlined fake-3D sprites on a plain 2D canvas. No WebGL context, no shaders, and zero runtime dependencies. Includes drop-in adapters for React, Godot 4, Phaser 3, and Unity, plus the original coding-agent skill. By [Daniel White](https://github.com/danielwh2).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/turntable-dark.gif" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/turntable-light.gif" />
    <img src="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/turntable-dark.gif" alt="Five sprite-stacked models spinning: Monaco F1 car, alpine cottage, headland lighthouse, riviera villa, and superyacht" width="100%" />
  </picture>
  <br />
  <sub>Rendered directly with <code>ply2d</code> on a CPU 2D buffer (no WebGL): Monaco F1, Alpine Cottage, Headland Lighthouse, Riviera Villa, and Superyacht. <a href="https://sprite-stacking.dev/gallery">Browse the gallery</a>.</sub>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/anatomy-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/anatomy-light.png" />
    <img src="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/anatomy-dark.png" alt="From a 1.2 KiB 14-layer PNG slice strip to an exploded stack to a shaded and outlined sprite" width="100%" />
  </picture>
</p>

## Install

Library and CLI (Node 20+ or any modern browser):

```bash
npm i ply2d
```

React (`>= 18 < 20`) is an optional peer dependency. Vanilla JS, TypeScript, and the CLI have zero dependencies and do not require Python.

Coding-agent skill (Claude Code, Codex, Cursor, OpenCode, Gemini CLI, Pi):

```bash
npx skills add benzo42069/ply2d
```

## Quick start

### React

```tsx
import { SpriteStack } from "ply2d/react";
import "ply2d/style.css";

export function HeroCar() {
  return (
    <SpriteStack
      src="/sprites/car_slices.png"
      slices={14}
      scale={6}
      interactive={{ light: true, shatter: true }}
      autoSpin
      aria-label="Spinning pixel-art car"
    />
  );
}
```

Pass a `.stack.json` manifest, `.vox`, `.aseprite`, `.glb`, `.obj`, or pre-decoded `Volume` straight to `src`. Pre-decoded volumes render synchronously on the first frame, and non-PNG parsers load lazily only when needed.

### Vanilla JS and TypeScript

```ts
import { createSpriteStack, createVolume, MAT_GLASS } from "ply2d";
import "ply2d/style.css";

const car = createVolume(16, 26, 12)
  .fillBox(2, 2, 2, 13, 23, 5, [214, 62, 52])
  .fillBox(3, 8, 6, 12, 17, 9, [232, 78, 66])
  .fillBox(4, 7, 6, 11, 8, 8, [118, 178, 214], MAT_GLASS)
  .mirrorX()
  .bevel(1)
  .build({ normals: true });

const stack = createSpriteStack(canvas, {
  volume: car,
  scale: 6,
  interactive: true,
  autoSpin: true,
});
```

### Looks: shading presets, ambient occlusion, glow (0.2)

```ts
import { createSpriteStack } from "ply2d";
import { SHADING_PRESETS, createShading, computeAO } from "ply2d/shading";
import { applyBloom } from "ply2d/post";

computeAO(volume); // bake crevice and ground-contact occlusion once
createSpriteStack(canvas, {
  volume,
  shading: SHADING_PRESETS.warm, // classic (default), warm, dusk, pastel, noir, gameboy
  postProcess: (stage) => applyBloom(stage, { radius: 4 }), // glow around emissive voxels
});

// Or build your own pixel-art hue shift: cool shadows, warm highlights, 4-band cel ramp.
const look = createShading({ hueShift: { shadow: [70, 60, 160], highlight: [255, 214, 140], strength: 0.4 } });
```

In React: `<SpriteStack src="/car.vox" shading="dusk" ao glow />` (`ply2d/shading` and `ply2d/post` load on demand). The default `classic` look renders byte-for-byte like 0.1.x.

### Animation, timelines and destruction (0.2)

```ts
import { createSpriteStack, rotZXY } from "ply2d";
import { loadFrames } from "ply2d/importers";
import { createFlipbook, createTimeline, controllerTarget } from "ply2d/anim";
import { editVolume } from "ply2d/edit";
import { createDebris } from "ply2d/fx";

// Every frame of an .aseprite (durations + tags) or animated .vox, played as a flipbook.
const { frames, durations, clips } = await loadFrames("/sprites/hero.aseprite");
const hero = createFlipbook({ frames, durations, clips, clip: "walk" });
const stack = createSpriteStack(canvas, { frames: hero, interactive: true });
hero.play("idle");

// Keyframed tweens with GSAP-style positions, 17 easings and events.
createTimeline({ loop: true })
  .to(controllerTarget(stack), { yaw: Math.PI }, { duration: 1.2, ease: "inOutCubic" })
  .event("land")
  .to(controllerTarget(stack), { spread: 1.6 }, { duration: 0.3, ease: "outBack", at: "-=0.1" });

// Carve voxels out at runtime and throw them as physical debris.
const editor = editVolume(volume);
const chunks = editor.carveSphere(8, 12, 6, 3.5);
editor.commit(); // updates bounds, normals and AO for the edited region only
const debris = createDebris();
const [px, py] = volume.pivot;
const M = rotZXY(yaw, 0, 0); // the entity's pose, as the renderer uses it
debris.spawnVoxels(chunks, { M, bx: -(M[0] * px + M[1] * py), by: -(M[3] * px + M[4] * py), bz: 0 }, { impulse: 30 });
// each frame: debris.update(dt), then debris.draw(stage, { originX, originY }) after outlines
```

React: `const { flipbook } = useFlipbook("/hero.aseprite", { clip: "run" }); <SpriteStack frames={flipbook} />`.

### Lighting and image quality (0.3)

Dynamic lights work on the finished frame. Turn on the per-pixel surface buffer once, then light each frame from a `postProcess` hook, which receives the frame's projection:

```ts
import { packRgba } from "ply2d";
import { createScene } from "ply2d/scene";
import { enableGBuffer, applyLighting } from "ply2d/lights";
import { applyBloom, applyGrade, GRADE_PRESETS } from "ply2d/post";

const scene = createScene(288, 180, { background: packRgba(11, 16, 32) });
enableGBuffer(scene.stage); // voxels drawn from now on record their normal and colour
scene.postProcess = (stage, view) => {
  applyLighting(stage, view, {
    ambient: 0.45, // darken the sunlit frame for night
    lights: [
      { x: 0, y: 0, z: 18, color: "#ffb347", radius: 70, shadows: true }, // lantern with shadows
      { x: -40, y: 10, z: 60, color: "#dfeaff", radius: 260, dir: [1, 0.2, -0.3], cone: 9, volumetric: 1.2 }, // searchlight beam
    ],
    fog: { color: "#1b2438", density: 0.5, height: 30 },
    rim: { color: "#9fc4ff", intensity: 0.35, dir: [1, -1] },
    spill: { radius: 12 }, // emissive voxels light their surroundings
  });
  applyBloom(stage);
  applyGrade(stage, GRADE_PRESETS.moonlight);
};
```

- **Point and spot lights**: colour, radius, intensity, cone and soft edge, optional screen-space shadows (surfaces between the light and a pixel block it) and `bands` for cel-style steps.
- **Volumetric beams**: `volumetric` integrates each light along every pixel's view ray, so spot lights draw visible, dithered beams through the air.
- **Fog, rim light and emissive spill**: height fog that thins with altitude, a bright edge on the side of each model facing the rim light, and light from glowing voxels falling on nearby surfaces.
- **Colour grading**: `applyGrade` with exposure, contrast, saturation, gain, split toning, vignette and palette snapping (with ordered dither); presets `sunset`, `moonlight`, `bleach`, `nightVision`, `gameboy`, `noir`.
- **Custom ground**: your own ground pass can register its pixels with `writeSurface(gb, i, albedo, nx, ny, nz, drawnColor)` so lights fall on it too. A pixel is lit only while it still shows the colour it was recorded with, so outlines, decals, particles and anything else painted over it stay unlit. Cached sprites are not lit (draw props live if lamps should reach them); `ambient` still darkens them.
- **Upscaling**: `upscale(buf32, w, h, factor)` and `createUpscaler({ factor })` from `ply2d/upscale` run Scale2x, Scale3x or Scale4x, which round stair-stepped edges without blur or new colours. Controller: `createSpriteStack(canvas, { scale: 8, upscale: createUpscaler({ factor: 2 }) })`.
- **Detail**: `createSpriteStack(canvas, { scale: 8, detail: 2 })` renders the turntable at twice the art resolution with twice the slice density, so rotated edges get finer steps while voxels keep their size. Lights keep working in world units (`RenderView.scale`); bloom radii stay in stage pixels. Use a `scale` that is a multiple of `detail × upscale factor`. React: `<SpriteStack detail={2} upscale={up} />`.
- **Cost** (288×180, a slow 2-core VM): the README example lights a frame in about 4 ms; eight shadowed point lights about 3.5 ms. Volumetric beams are the expensive part: each beam is clipped to its own cone and integrated once per 2×2 block by default, so turn `volumetricScale` up or `volumetricSteps` down on phones.

Everything here is opt-in. With no G-buffer enabled the rasterizer does exactly what it did in 0.2 (same pixels, same speed).

### Performance options (0.2)

- `createWorkerSpriteStack(canvas, opts)` from `ply2d/worker` renders on an `OffscreenCanvas` in a Web Worker (input stays on the main thread; one frame in flight, so input never lags behind a slow frame). Falls back to the main thread where workers aren't available.
- `createRelightableCache(volume)` from `ply2d/cache` is a turntable cache that keeps normals, so the light can move without re-baking (72 angles relight about 6x faster than re-baking, lazily per visible angle).

### 2.5D game loop and depth-sorted FX

```ts
import { packRgba } from "ply2d";
import { createScene, createLoop, resolveOverlaps2D } from "ply2d/scene";
import { createFxBuffer, splatFxDiscZ, compositeFxZ } from "ply2d/fx";

const scene = createScene(320, 200);
const fx = createFxBuffer(320, 200);
const dustRamp = [packRgba(178, 170, 154), packRgba(204, 198, 184), packRgba(232, 228, 218)];
const player = scene.add({ id: "player", volume: car, radius: 9 });

createLoop(
  (dt) => {
    player.x += 60 * dt;
    resolveOverlaps2D([player]);
    scene.camera.follow(player.x, player.y, dt);
  },
  () => {
    fx.clear();
    scene.render({
      onAfterOutlines: (stage, ox, oy) => {
        splatFxDiscZ(fx, stage, ox + player.x, oy + player.y * 0.68, 4, 200, 1, scene.camera.depthOf(player.y, 0));
        compositeFxZ(fx, stage, { 1: dustRamp });
      },
    });
  },
).start();
```

Call `scene.pick(artX, artY)` for pixel-exact hit-testing, `createTurntableCache` from `ply2d/cache` for hundreds of spinning sprites, and `solveLimbIK2`, `solveLimbIK3`, `createGaitController`, or `composeHierarchy` from `ply2d/rig` for articulated walkers and vehicles.

## Formats and CLI

Convert any supported asset into a horizontal slice strip, optional normal, material, and emissive maps, a `ply2d-stack/1` manifest, and an optional N-direction turntable sprite sheet:

```bash
npx ply2d convert model.glb -o out --resolution 36 --colors 32 --fill --sheet 16
npx ply2d convert tank.vox -o out
npx ply2d convert hero.aseprite -o out
npx ply2d convert hero.aseprite -o out --frames   # every frame + durations + tags in the manifest
npx ply2d convert crate.obj -o out --resolution 24
npx ply2d inspect out/model.stack.json
npx ply2d inspect out/model_slices.png --slices 36
```

| Format | Importer | Preserved data |
| --- | --- | --- |
| `.glb` (glTF 2.0 binary) | `ply2d/importers/glb` | Node TRS and matrix hierarchy, triangles, `COLOR_0`, `TEXCOORD_0`, metallic, glass, emissive, embedded PNG textures |
| `.obj` (with `.mtl`) | `ply2d/importers/obj` | Quads and n-gons, negative indices, vertex colors, companion `Kd`, `Ke`, `Ns`, `d` materials |
| `.vox` (MagicaVoxel) | `ply2d/importers/vox` | `SIZE`, `XYZI`, custom or default 256-color palette, `MATL` (metal, glass, emissive), `nTRN`, `nGRP`, `nSHP` scene graph; animation keys via `parseVoxFrames` |
| `.ase` / `.aseprite` | `ply2d/importers/aseprite` | Visible layers stacked bottom to top, 32-bit RGBA, 16-bit grayscale, 8-bit indexed, raw and zlib cels, linked cels; every frame, durations and tags via `parseAsepriteFrames` |
| 4 orthographic views | `ply2d/importers/carve` | Visual-hull carving with `round` ellipse lathe (keeps gapped rows like legs square) and `bevel` |
| `.png` slice strip | `ply2d/importers/png` | Zero-dependency 8-bit PNG decode and encode (RGBA, RGB, indexed, grayscale) with `loadVolume` auto-detection |

The frame parsers refuse oversized files instead of allocating without limit (`maxFrames`, default 4096; `maxCells`, default about 67M voxel cells across distinct frames; `.vox` also `maxVoxels`), and identical frames share one `Volume`.

## Engine adapters

`ply2d convert` writes an open `ply2d-stack/1` JSON manifest alongside each strip (`format`, `name`, `size`, `slices`, `pivot`, `offset`, `voxels`, `colors`, `files`, and with `--frames` an optional `frames` block of per-frame strips, durations and clips; readers that ignore it still get frame 0). All three adapters can play those frames: Godot `load_manifest` + `play(clip)`, Phaser `setFrames(keys, { durations, clips })`, Unity `frameStrips` + `Play(clip)`. Every adapter uses the same core model (`yaw`, `squash`, `spacing`, `spread`, `autoSpin`, `shadow`, `explode`) and rotates each slice before squashing Y so turns never shear sideways.

| Target | Entry | Manifest loader | Shadow and shading | Spin and explode |
| --- | --- | --- | --- | --- |
| Vanilla DOM | `ply2d` (`createSpriteStack`) | via `loadVolume` | Projected shadow, cel lighting, outlines | `autoSpin`, `explode()` |
| React 18 / 19 | `ply2d/react` (`SpriteStack`, `SpriteRig`, `SpriteScene`) | `src` prop | Projected shadow, cel lighting, outlines | `autoSpin`, `ref.explode()` |
| Godot 4 | [`adapters/godot/SpriteStack2D.gd`](https://github.com/benzo42069/ply2d/blob/main/adapters/godot/SpriteStack2D.gd) | `load_manifest(path)` | `shadow`, `shadow_color`, `height_shade` | `auto_spin`, `explode()` |
| Phaser 3 | [`adapters/phaser/SpriteStack.js`](https://github.com/benzo42069/ply2d/blob/main/adapters/phaser/SpriteStack.js) + `.d.ts` | manual `slices` | `shadow`, `shadowColor`, `heightShade` | `autoSpin`, `explode()` |
| Unity | [`adapters/unity/SpriteStack.cs`](https://github.com/benzo42069/ply2d/blob/main/adapters/unity/SpriteStack.cs) | `TextAsset manifest` | `shadow`, `shadowColor`, `heightShade` | `autoSpinDegrees`, `Explode()` |

<details>
<summary>Godot 4, Phaser 3, and Unity snippets</summary>

**Godot 4 (GDScript)**

```gdscript
var car := SpriteStack2D.new()
car.load_manifest("res://sprites/car.stack.json")
car.auto_spin = 0.5
add_child(car)
car.explode()
```

**Phaser 3 (JS or TypeScript)**

```ts
// Copy adapters/phaser/SpriteStack.js (and SpriteStack.d.ts) into your project.
import { SpriteStack } from "./SpriteStack.js";

// In create(), after loading the strip as a spritesheet with pixelArt: true:
this.car = new SpriteStack(this, 240, 160, "car", 14, { autoSpin: 0.4 });
// In update(time, delta):
this.car.update(delta / 1000);
```

**Unity (C#)**

```csharp
using Ply2D;

stack.manifest = carManifest;
stack.sliceStrip = carSlices;
stack.autoSpinDegrees = 30f;
stack.RebuildIfNeeded();
stack.Explode();
```

</details>

## Subpath exports

Every entrypoint is strict TypeScript (`.d.ts` included), pure ESM, and tree-shakeable (`sideEffects: ["./style.css"]`). Sizes are what a browser loads up front (entry chunk plus static imports; lazy chunks excluded), measured by `npm run size` with esbuild (`--minify`, browser) and `gzip -9`. Both columns use that same method; the older README figures (measured with bun, narrower renderer definition) aren't comparable.

| Entrypoint | Contents | 0.1.1 | 0.2.0 |
| --- | --- | ---: | ---: |
| `ply2d` (renderer) | Stage, depth-buffered multi-axis rasterizer, shadows, outlines, decals, stage compositing, volume builder and strip decoder, shading-model hook | 9.4 KiB | 10.0 KiB |
| `ply2d` + `ply2d/cache` | Adds the span-packed turntable cache, sprite-sheet renderer, relightable cache | 10.5 KiB | 11.3 KiB |
| `ply2d` (`createSpriteStack`) | Interactive canvas controller (drag inertia, hover tilt, cursor light, shatter, reduced motion, off-screen pause, frames, headless mode) | 8.0 KiB | 8.9 KiB |
| `ply2d/scene` | Camera, entity registry, pixel picking (incl. cached sprites), cached-entity shadows, 2D overlap separation, fixed-timestep loop | 7.0 KiB | 9.1 KiB |
| `ply2d/shading` | `createShading`, six presets, `computeAO` | — | 1.7 KiB |
| `ply2d/post` | `applyBloom` glow (sparse/dense, rings, dithering), `applyGrade` colour grading and presets | — | 3.7 KiB |
| `ply2d/lights` | `enableGBuffer`, `applyLighting` (point/spot lights, screen-space shadows, volumetric beams, fog, rim, emissive spill), `writeSurface`, `unprojectPixel` | — | 5.0 KiB |
| `ply2d/upscale` | `upscale`, `createUpscaler` (Scale2x/3x/4x, nearest) | — | 0.8 KiB |
| `ply2d/anim` | `createFlipbook`, `createTimeline`, easings, `controllerTarget` | — | 3.0 KiB |
| `ply2d/edit` | `editVolume` (carve/fill/paint with partial normal and AO updates) | — | 3.7 KiB |
| `ply2d/fx` | Depth-sorted puffs, VFX strips, wires, voxel debris | 2.0 KiB | 3.0 KiB |
| `ply2d/rig` | Hierarchy, 2- and 3-bone IK, gait controller, smoothing, rotorcraft and sway physics | 4.9 KiB | 4.9 KiB |
| `ply2d/worker` | `createWorkerSpriteStack` (main thread; `worker-entry.js` runs in the worker, 10.3 KiB) | — | 10.2 KiB |
| `ply2d/react` | `SpriteStack`, `SpriteRig`, `SpriteScene`, `useSpriteVolume`, `useFlipbook` (importers, shading, glow and anim load lazily; `react` external) | 20.6 KiB | 24.8 KiB |
| `ply2d/importers` | All importers, frame loading (`loadFrames`) | 19.8 KiB | 21.5 KiB |
| `ply2d/style.css` | `image-rendering: pixelated`, `touch-action: none`, grab cursor, focus ring | 0.2 KiB | 0.2 KiB |

## Benchmarks

Sprite stacking is not a 3D engine. There is no WebGL context, no shader compile, and no GPU requirement. Chromium caps active WebGL2 contexts at 16 per page (a 17th evicts the oldest), while 24 separate 2D canvases all stayed alive.

`ply2d` 0.1.1's tree-shaken renderer + cache (`7.4 KiB` gzip, measured with bun) is 17.6x smaller than minimal `three` 0.187.0 (`130.6 KiB`), 1.8x smaller than `ogl` (`13.2 KiB`), and 47x smaller than `@babylonjs/core` (`353.4 KiB`).

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/benchmarks-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/benchmarks-light.png" />
    <img src="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/benchmarks-dark.png" alt="Bundle size comparison and 1,000-car frame time chart vs Three.js" width="100%" />
  </picture>
</p>

### Frame time vs Three.js

Spinning `26x48x14` Monaco F1 car (3,576 voxels, 6,712 culled tris) at `640x360` in Chromium 159 using the standalone runtime bundle. `ply2d` includes outlines and `putImageData`; Three.js uses `InstancedMesh` with plain `MeshLambertMaterial` (no outlines or shadows) and shows GPU-completed time.

| Cars | Live (CPU) | Cached, depth (CPU) | Cached, sorted (CPU) | Three.js (Metal GPU) | Three.js (no GPU) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0.078 ms | 0.051 ms | 0.049 ms | 0.015 ms | 0.685 ms |
| 20 | 0.987 ms | 0.133 ms | 0.049 ms | 0.072 ms | - |
| 100 | 3.522 ms | 0.278 ms | 0.092 ms | 0.292 ms | 50.916 ms |
| 1,000 | 23.859 ms | 1.914 ms | 0.582 ms | 2.777 ms | - |

- **Live uncached.** A real GPU wins at every count, and 1,000 uncached cars exceed a 16.6 ms 60 fps frame on CPU.
- **72-angle cache.** Copying only visible opaque spans beats Metal end to end at 100 and 1,000 cars. The tradeoff is fixed lighting and 5-degree steps.
- **No GPU (SwiftShader).** Uncached CPU is 14.7x faster at 100 cars. Cached is 179x to 579x faster.

### Memory

| Asset | PNG | `ply2d` RAM | Culled mesh RAM |
| --- | ---: | ---: | ---: |
| F1 car (`26x48x14`, 3,576 voxels) | 1.2 KiB | 38.3 KiB | 511.3 KiB (6,712 tris) |
| 12 ship parts (3 rigs, 97,718 voxels) | 47.4 KiB slices | 1.22 MiB | 10.73 MiB (144,236 tris) |

### Use a 3D engine instead when

- You need perspective cameras or full free-look.
- You need fullscreen 1080p or 4K fill rate, or thousands of unique uncached objects.
- You need PBR reflections, dynamic shadow maps, or skeletal skinning.
- You already load Three.js, Babylon.js, or PlayCanvas on the page.

<details>
<summary>Benchmark notes and methodology</summary>

Measured on Apple M4 Pro, macOS 27.2.1, Node `v24.14.0`, Bun `1.4.3`, and Chromium `159.0.8154.6` (`ANGLE Metal` via `--use-gl=angle --use-angle=metal --ignore-gpu-blocklist`, plus default `SwiftShader`) against the standalone runtime bundle (`skills/sprite-stacking/scripts/runtime.js`, rebuilt from `src/`). Pages used `COOP`/`COEP` headers and a `1x1` `gl.readPixels` barrier on Three.js batches because `gl.finish()` does not block Chromium's headless GPU process. First frame after script load and PNG decode was `5.6 ms` GPU and `5.7 ms` no-GPU vs `21.1 ms` and `69.5 ms` for minimal Three.js. Synthetic 100-instance `26x48x14` live Node parity check after the TypeScript split measured `4.36 ms` median vs `4.22 ms` baseline.

</details>

## How it works

A sprite-stacked asset is a compact 3D grid of voxels flattened into a horizontal PNG strip, ground layer first. At runtime, `ply2d` decodes occupied voxels into a palette-indexed table with `Int8` normals and tight per-axis bounds. On each draw, it picks the best-facing slice plane (`XY`, `XZ`, or `YZ`) and walks front to back with early-Z rejection, exact rotated-quad scanline clipping, 16.16 fixed-point DDA stepping, and a cached cel-shading LUT, all on a plain 2D canvas.

<p align="center">
  <img src="https://raw.githubusercontent.com/benzo42069/ply2d/main/media/pipeline.png" alt="Four orthographic pixel-art views carved into 42 horizontal slices and stacked at four rotation angles" width="100%" />
</p>

## Coding-agent skill

The original standalone skill stays intact under [`skills/sprite-stacking/`](https://github.com/benzo42069/ply2d/tree/main/skills/sprite-stacking), including the Python 4-view slicer, interactive turntable and rig viewers, and the self-contained runtime bundle rebuilt on every `npm run build`. Install with `npx skills add benzo42069/ply2d` or copy the folder into `~/.claude/skills/` or `~/.agents/skills/`. The Python 4-view slicer requires Python 3 with Pillow and NumPy (`pip install pillow numpy`).

## Examples

- **Playground** (`npm run dev`, or `npm run build:playground` for a static build): drop any supported file, try every shading preset, AO, glow, light, spread, flipbook clips, voxel shatter, and export strips, manifests and sprite sheets.
- [Vanilla turntable](https://github.com/benzo42069/ply2d/blob/main/examples/vanilla/index.html) using procedural `createVolume`.
- [React component](https://github.com/benzo42069/ply2d/blob/main/examples/react.tsx) with `maps`, `interactive`, and imperative `explode()`.
- [Top-down 2.5D drift demo](https://github.com/benzo42069/ply2d/blob/main/examples/game-drift/index.html) with depth-sorted dust puffs and collision separation.
- [Storm Keeper](https://github.com/benzo42069/ply2d/blob/main/examples/storm-keeper/index.html): the 0.3 showcase. A lighthouse island at night with rotating volumetric beams, lanterns with screen-space shadows, window spill, sea fog, rain, lightning, grading, a before/after slider and Scale2x/3x upscaling.
- [Rotor wash](https://github.com/benzo42069/ply2d/blob/main/examples/helicopter/index.html): a flyable helicopter whose downwash flattens procedural grass, scours snow and kicks up sand, with an exploded view of the stacked slices.
- [Model importer script](https://github.com/benzo42069/ply2d/blob/main/examples/import-models.ts) loading `.glb`, `.obj`, `.vox`, and `.aseprite` into volumes and PNG strips.
- Browse or submit spinning sprites at [sprite-stacking.dev/gallery](https://sprite-stacking.dev/gallery).

## Contributing

```bash
npm ci              # .npmrc sets legacy-peer-deps (works around an npm crash with the optional React peer)
npm run gate        # typecheck, build, unit + golden-image tests, Python skill check, size budgets
npm run test:e2e    # headless Chrome: examples, worker renderer, React adapter, playground
npm run bench -- --ab <path to another checkout>   # interleaved A/B benchmark against another build
npm run test:golden:update                         # only when a render change is intended
```

Golden-image tests lock every render: default options must stay byte-identical across changes. See `CHANGELOG.md` and `UPGRADE_PLAN.md` for the 0.2 upgrade.

## Prior art

Sprite stacking is a long-standing indie game technique, not invented here. `ply2d` builds a zero-WebGL TypeScript runtime, asset importers, React components, engine adapters, and the agent skill workflow around it.

## Licence

MIT
