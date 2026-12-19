# Changelog

## 0.3.0

Lighting and image-quality upgrade. Everything is opt-in: with no G-buffer, upscaler, grade or
`detail` set, every render is byte-identical to 0.2.0 (all goldens unchanged) and the same-work
benchmarks are unchanged (within noise of 0.2.0).

### Added

- **Lighting** (`ply2d/lights`): `enableGBuffer(stage)` records each drawn voxel's world normal,
  unlit colour and pick id; `applyLighting(stage, view, opts)` adds coloured point and spot lights
  (radius, intensity, cone, soft edge, cel `bands`), screen-space shadows, volumetric beams,
  height fog, rim light and emissive spill. `writeSurface` registers custom ground pixels;
  `unprojectPixel` maps a stage pixel back to world space; `disableGBuffer`.
- **Colour grading** (`ply2d/post`): `applyGrade` (exposure, contrast, saturation, gain, split
  toning, vignette, palette snapping with ordered dither) and `GRADE_PRESETS` (`sunset`,
  `moonlight`, `bleach`, `nightVision`, `gameboy`, `noir`).
- **Upscaling** (`ply2d/upscale`): `upscale` and `createUpscaler` (Scale2x, Scale3x, Scale4x,
  nearest). Controller and React `upscale` option.
- **Detail rendering**: controller and React `detail` (1–4) renders at k times the art resolution
  with k times the slice density. `DrawInstance.sliceStep` for custom renderers.
- `postProcess(stage, view)` hooks (controller, scene, React) now receive the frame's
  `RenderView` (projection, with `scale` for detail rendering) as a second argument;
  `renderStackFrame` returns it. Type-level note: code that *calls* a scene's `postProcess` itself
  must now pass the view.
- `ShadowOptions.scale` (projected shadows at detail k); `GBuffer.rebind` (scene resize and
  controller stage rebuilds keep the G-buffer).

### Notes

- Lights act on voxels drawn live with the G-buffer enabled and on pixels registered with
  `writeSurface`, as long as the pixel still shows the colour it was recorded with (outlines,
  decals, particles and fx painted over it stay unlit). Cached sprites are not lit.
- Volumetric beams are clipped analytically to each light's sphere and cone and integrated per 2×2
  block by default (`volumetricScale`); `volumetricHeight` is an optional cap.
- `detail` and `upscale` are not available in the worker renderer. An upscaler whose `factor` is
  not 2, 3 or 4 throws.
- Size (initial load, gzip, same script as 0.2.0): `ply2d/lights` 5.0 KiB, `ply2d/upscale` 0.8 KiB;
  `ply2d/post` 2.75 → 3.74 KiB; renderer 10.03 → 10.25; controller 8.93 → 9.55; scene 9.15 → 9.42;
  React 24.96 → 25.62; worker 10.19 → 10.81 KiB.

## 0.2.0

Everything new is opt-in: with default options every render is byte-for-byte identical to 0.1.1
(locked by golden-image tests generated from the 0.1.1 source), except where a 0.1.1 bug is fixed
(listed under *Fixed*).

### Added

- **Shading** (`ply2d/shading`): `createShading({ thresholds, bands, hueShift, saturation, ramp })` and
  `SHADING_PRESETS` (`classic` default, `warm`, `dusk`, `pastel`, `noir`, `gameboy`); hue-shifted
  shadows and highlights cost nothing per pixel (graded once per palette entry). Core: `ShadingModel`,
  `DEFAULT_SHADING`, `makeLight(dir, squash, { shading })`.
- **Ambient occlusion**: `computeAO(volume, { radius, maxLevel, strength, ground })` bakes crevice and
  ground-contact occlusion; `DrawContext.ao` / controller / scene / React `ao` options.
- **Glow** (`ply2d/post`): `applyBloom(stage, { radius, intensity, passes, threshold, tint, levels,
  dither, haloOnly, mode })` around emissive voxels; controller and scene `postProcess` hooks; React
  `glow` prop.
- **Animation** (`ply2d/anim`): `createFlipbook` (clips, ping-pong, repeat, speed, events,
  `subscribe`), `createTimeline` (GSAP-style positions, 17 easings + `steps(n)`, events, loop, yoyo,
  seek), `controllerTarget(ctrl)`.
- **Frame import**: `parseAsepriteFrames` (frames, durations, tags; `maxFrames` / `maxCells` limits),
  `parseVoxFrames` (MagicaVoxel animation keys, shared bounds, `maxFrames` / `maxVoxels` / `maxCells`
  limits), `loadFrames(source)`; manifest `frames` block; CLI `convert --frames`. Identical frames
  (held keys, empty or linked frames) share one `Volume` and one set of exported files.
- **`FrameSource`** in the controller (`frames`), scene entities (`frames`) and React
  (`frames` prop, `useFlipbook(src, { clip })`).
- **Voxel editing** (`ply2d/edit`): `editVolume(vol)` with `get`, `set`, `remove`, `carveSphere`,
  `fillSphere`, `paintSphere`, `commit()` (updates bounds, normals and AO for the edited region only;
  `volume.version` bumps). `computeNormals(vol, region)` and `computeAO(vol, opts, region)`.
- **Voxel debris** (`ply2d/fx`): `createDebris` with `spawnVoxels(removed, pose, { impulse })`.
- **Worker rendering** (`ply2d/worker`): `createWorkerSpriteStack(canvas, opts)` on an
  `OffscreenCanvas`, with backpressure and volume lifetime management; `ply2d/worker-runtime`
  (`createWorkerRuntime`) for custom workers; `renderStackFrame` and the controller's headless
  `onFrame` mode. `renderStackFrame`, `StackFrameState` and `StackFrameReport` are exported from `ply2d`.
- **Relightable cache**: `createRelightableCache(volume, opts)` re-shades cached angles when the light
  or shading changes instead of re-baking.
- `bakeShadowPoints`, `MAX_SCENE_ENTITIES` and the `shadowColors` option (`ply2d/scene`); `ShadowOptions.baked`;
  `BlitCachedOptions.id` / `writeMeta`; `TurntableCache.quantize`; `SpanSprite.flags` / `hasEmissive`.
- Adapters: Godot `load_manifest` reads `frames` + `play(clip)`; Phaser `setFrames` / `play` /
  `pause`; Unity `frameStrips` / `Play` / `Pause`.
- Playground (`npm run dev`, `npm run build:playground`).

### Fixed

- Scene entities drawn from a turntable cache now cast ground shadows (baked once per cache step).
- Cached scene entities are pickable (`scene.pick`, resolved lazily at query time), keep their
  emissive flags, and never inherit stale emissive flags from sprites drawn before them.
- Adding more than 511 entities to a scene throws a clear `RangeError` instead of silently reusing
  pick IDs.
- Controller: `update({ pauseOffscreen })` now takes effect after creation; no observer is created
  after `destroy()`; the reset logic is shared between `R` and `reset()`.
- Ground shadows on dark opaque backgrounds are now darker than the background (they used to be light
  grey). Light and transparent backgrounds keep their exact 0.1.x colours. To keep the 0.1.x look on
  dark backgrounds, pass explicit colours: controller `shadow: { near: "#c4cad4", far: "#dee2ea" }`, scene
  `shadowColors: [packRgba(204, 210, 218), packRgba(228, 232, 238)]`.

### Changed

- Zero-copy present: the controller shows frames through an `ImageData` view of the stage buffer.
- The shadow colour pass visits only the pixels it touched (same output, less work).
- `Volume.occCount` is documented as the highest voxel id (equal to the voxel count unless the volume
  was edited); manifests count real voxels.

### Compatibility

- Public API changes are additive. New optional fields on `Volume`, `Light`, `DrawContext`,
  `ShadowOptions`, `SpanSprite`, `TurntableCache` and the manifest are ignored by older code.
- Size (initial load, gzip, same method both versions): renderer 9.4 → 10.0 KiB, renderer + cache
  10.5 → 11.3 KiB, controller 8.0 → 8.9 KiB, scene 7.0 → 9.2 KiB, React 20.6 → 25.0 KiB. New features
  live in their own subpaths.
- Performance: benchmarks doing the same work as 0.1.1 showed no consistent regression in interleaved
  A/B runs (run-to-run noise on a shared 2-core machine is about ±10%). Cached scene entities with a
  `volume` now draw shadows (about 2.5–5 µs each); `shadow: false` opts out.
- One flipbook shared by several controllers or `<SpriteStack>`s advances once per consumer per
  frame; give each its own flipbook (frames can be shared).

### Tooling

- `package-lock.json`, `.npmrc` (`legacy-peer-deps`), `pretest` build, GitHub Actions CI (Node 20/22).
- Golden-image tests (`tests/golden`), size budgets (`npm run size`), interleaved A/B benchmark
  (`npm run bench -- --ab <checkout>`), headless-Chrome end-to-end tests (`npm run test:e2e`).
