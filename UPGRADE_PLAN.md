# ply2d engine upgrade plan (v0.1.1 → v0.2.0)

Branch: `upgrade/engine-v0.2`. One commit (or a few) per phase. Each phase ends with a review gate.

## Working model

- **Builder (Claude):** implements a phase, adds tests, runs the full gate locally.
- **Reviewer (separate agent, fresh context every round):** reads this plan, the phase's acceptance
  criteria and `git diff <phase-base>..HEAD`; runs the gate itself; reports findings ranked by
  severity. The reviewer never edits code.
- **Loop:** builder fixes every `important` finding, then the reviewer re-checks. Up to 3 rounds per
  phase; anything still disputed after that goes to the user.
- **Gate (must pass before every review and every commit):**
  `npm run check && npm run build && npm test && npm run test:py` plus the phase's own checks.

## Ground rules

1. **No silent visual changes.** With default options, every existing render must stay
   byte-identical. Enforced by golden-image tests added in Phase 0. New looks are opt-in.
2. **Keep the core small.** The `ply2d` entry (renderer, controller, full index) has per-entry limits over v0.1.1 (planned +0.5 KiB; actual allowances: core renderer +0.8, core+cache +0.9,
   controller +0.97, full index +1.11 KiB; reasons recorded in `bench/size-budget.json`). New features go in their own subpath exports (`ply2d/anim`, `ply2d/post`,
   `ply2d/worker`, …). Size budgets are enforced by a script.
3. **No performance regressions.** Every benchmark case that does the same work as v0.1.1 must
   stay within 5%, measured with the interleaved A/B mode (`npm run bench -- --ab <v0.1.1 checkout>`)
   on one machine at each phase gate. CI runs the benchmark for information only (shared runners
   are too noisy to gate on). Work that v0.1.1 skipped (e.g. cached-entity shadows) is reported
   separately with its absolute cost.
4. **Public API changes stay additive.** Anything that breaks compatibility is listed in CHANGELOG.md.
5. The generated runtime bundle (`skills/sprite-stacking/scripts/runtime.js`) is rebuilt and
   committed whenever `src/` changes.

---

## Phase 0: Groundwork

- Commit `package-lock.json`; add `.npmrc` with `legacy-peer-deps=true` (works around the npm
  `edgesOut` crash with the optional React peer).
- `"pretest": "npm run build"` so `npm test` works from a clean checkout.
- GitHub Actions workflow: Node 20 + 22, runs the gate plus size and perf scripts.
- `scripts/size-budget.mjs`: esbuild + gzip each entry, fail when over budget.
- `scripts/bench.mjs`: deterministic Node benchmark (live, cached, scene of 100) → `bench/baseline.json`.
- Golden-image tests: render a fixed set of volumes/poses/options to PNG and hash them
  (`tests/golden/`). These lock in today's look before anything changes.
- Fix `npm run dev` (it will point at the Phase 6 playground; until then, the vanilla example).

**Done when:** clean clone → `npm ci && npm test` passes; CI file in place; baseline and goldens committed.
Goldens are generated from the untouched v0.1.1 source (not from changed code), and the golden
suite fails on orphaned entries.

## Phase 1: Bug fixes

1. **Cached entities cast no shadow** (`scene.ts`). Add them to the shadow pass when `volume`
   is present (shadow from yaw-only pose).
2. **Cached entities aren't pickable, lose glow, and look like empty background to outlines**
   (`cache.ts`, `scene.ts`). `bakeSpanSprite` records per-pixel emissive; `blitCachedSprite` takes an
   `id` option and writes `idBuf`/`emiBuf`; the scene passes `entity.pickId << 7`.
3. **Pick IDs collide after 511 entities** (`scene.ts`). `allocPickId` throws a clear
   `RangeError` instead of reusing ID 1; documented limit. (Widening `idBuf` is deferred: it
   costs memory and changes the public `Stage` type.)
4. Controller: `R` key duplicated `reset()` logic (now shared; R reports `onPoseChange`,
   programmatic `reset()` stays silent); `update({ pauseOffscreen })` was ignored after
   creation (observer now attaches/detaches live, never after `destroy()`).
5. Turntable caches expose `quantize(yaw)` and sprites carry per-pixel `flags` (solid/emissive),
   both additive.
6. Review follow-up: cached shadows reuse per-step baked points (`bakeShadowPoints` in
   `ply2d/scene` + core `ShadowOptions.baked`), and the shadow colour pass visits only touched pixels instead of the whole
   bounding box (byte-identical output). Benchmark gains `scene_300_cached[_vol]` cases.
7. Review round 2: cached entities are picked lazily in `scene.pick()` (span lookup at query time)
   instead of writing ids every frame, so cached scenes without shadows cost the same as v0.1.1.
   Cached shadows cost about 2.4 µs per entity (`shadow: false` opts out). The legacy blit loops are
   restored verbatim for sprites without metadata. The `scene` size limit was raised for these fixes
   (now baseline + 2.1 KiB including Phase 2; reason recorded in `bench/size-budget.json`). Size limits
   may only be raised that way.
8. Review round 3: lazy picking returns null outside the stage, verifies the cached winner against
   `zBuf` (float32 comparison, so depth written by hooks/fx occludes correctly), resets on `resize()`,
   and no longer assumes span runs are sorted (custom/deserialized sprites pick correctly).

**Tests:** one regression test per bug (all fail on v0.1.1, pass after).

## Phase 2: Shading system — core hook + `ply2d/shading`

- **One shading model.** `ShadingModel { thresholds, bands, grade? }` replaces the three hard-coded
  copies of the 0.52 / 0.12 / -0.34 thresholds and 0.73…1.14 multipliers. It travels on `Light`
  (`makeLight(dir, squash, { shading })`). The core only knows thresholds, bands and an optional
  `grade(r, g, b, band)` callback; the volume's cel LUT is keyed by model identity, so grading runs once
  per palette entry and band. `DEFAULT_SHADING` (core) renders byte-identical to 0.1.x.
- **`ply2d/shading` subpath:** `createShading({ thresholds, bands, hueShift, saturation, ramp })` builds
  `grade` (hue shift keeps luminance, takes tint chroma; ramps snap luminance to a fixed palette);
  `SHADING_PRESETS` = classic (default), warm, dusk, pastel, noir, gameboy; `resolveShading(name|model)`.
  Specular glints are added before grading so ramps/tints apply to highlights.
- **Baked ambient occlusion.** `computeAO(vol, { radius, maxLevel, strength, ground })` in
  `ply2d/shading` writes `vol.vAO` (separate per-voxel array, 0–3 bands of darkening; open flat faces stay
  0, each extra blocked neighbour adds a level at strength 1). The raster drops the band by the AO level in
  dedicated loops so the AO-free matte paths keep their exact shape and speed. `DrawContext.ao = false`
  ignores baked AO. AO applies to default shading (custom `shadeFn`s are untouched).
- Options: controller `shading` (model) + `ao` (bool); scene `shading` + `ao`; React `shading`
  (preset name or model) + `ao` (bool or AO options; bakes AO into the loaded volume once).

**Done when:** all v0.1.1 goldens unchanged; new goldens for each preset (car, house, tower) and AO;
fast path and general path agree for graded models; perf within budget.

## Phase 3: Glow (bloom) — `ply2d/post`

- `applyBloom(stage, { radius, intensity, passes, threshold, tint, levels, dither, haloOnly, mode })`:
  gathers glowing pixels (`emiBuf`, optionally luminance above `threshold`) from the stage's dirty
  rectangle into half-res cells, blurs, and composites additively at full res (nearest upsample keeps
  the pixel grid). Two equivalent blur strategies: **sparse** splats a precomputed kernel (the exact
  convolution of `passes` box filters) per glowing cell, cost ∝ glowing area; **dense** runs a separable
  running-sum box blur over the bounding rectangle for large glowing regions. `auto` picks one.
  A soft knee caps halo brightness so big neon areas don't clip to white. `levels` posterizes into
  crisp pixel-art rings (`dither` optional). Transparent backgrounds get glow as coverage.
  Scratch buffers are reused per stage: no allocation per frame; returns immediately when nothing glows.
- Hooks: controller `postProcess(stage)`, scene `postProcess`, React `glow` (bool | options) and
  `postProcess` props. React loads `ply2d/post` (and `ply2d/shading` for preset names / `ao`) lazily
  on first use, so its initial bundle only carries the glue.
- Cost (640×360, this machine; the reviewer measured the same): with nothing glowing, 0.002 ms on an
  empty stage but ~0.2 ms on a fully drawn one (the dirty-rectangle scan); 1 light 0.04–0.17 ms;
  20 lights ~0.5 ms; 200 lights ~1.8–2.1 ms.
- Review follow-up: the dense path blurs in a padded grid past the stage edges (sparse and dense now agree
  everywhere, tested at edges and corners); translucent backgrounds composite in premultiplied space
  (continuous with the opaque path); radius clamped to 1–64; scenes clear stale emissive flags under later
  cached sprites (`BlitCachedOptions.writeMeta`); React lazy loads retry after a failed chunk and never
  report errors after unmount.
- Size script now measures the initial load (entry chunk + static imports, lazy chunks excluded) and
  baselines were re-measured on v0.1.1 with that method.

**Done when:** glow works in scene and controller; no cost when there are no emissive pixels; sparse and
dense agree within 1/255; unit + golden tests.

## Phase 4: Animation — `ply2d/anim`, `ply2d/edit`, debris, frame import

1. **Frame animation import.** `parseAsepriteFrames` → `{ frames, durations (ms; 0 → header speed),
   tags (name/from/to/direction/repeat) }` with linked cels; `parseVoxFrames` → frames from `nSHP` model
   keys and `nTRN` transform keys (held until the next key), or one frame per model for files without a
   scene graph; all frames share one bounding box. `parseVox`/`parseAseprite` single-frame output is
   unchanged. `loadFrames(source)` in `ply2d/importers` (aseprite, vox, manifest with `frames`, else one
   frame). Manifest `frames: { files[], durations?, clips? }` (frame 0 is also `files`, so older readers
   still work). CLI `convert --frames`.
2. **Flipbook** (`createFlipbook`): per-frame durations, clips with forward/reverse/pingpong/
   pingpong_reverse and repeat counts, speed, pause/seek, `onFrame`/`onEnd`, bounded catch-up on huge dt.
3. **Timeline** (`createTimeline`): chained `.to()` tweens on any numeric property, GSAP-style positions
   (`<`, `>`, `+=`, `-=`, absolute), 17 easings + `steps(n)`, events/calls/listeners, `wait`, loop count,
   yoyo, `seek` (evaluates full state, no events), deterministic under any dt slicing;
   `controllerTarget(ctrl)` exposes yaw/pitch/roll/spread as tween properties.
4. **`FrameSource`** (core type): controller `frames` option (advanced each frame, paused when
   off-screen / `paused` / reduced motion), scene entity `frames` (drawn live; the game loop advances it),
   React `frames` prop and `useFlipbook(src, { clip })` (loaders + `ply2d/anim` lazy).
5. **Runtime voxel edits — `ply2d/edit`** (`editVolume(vol)`): `get/set/remove/carveSphere/fillSphere/
   paintSphere`, `commit()` updates bounds, normals (`computeNormals(vol, region)`) and AO
   (`computeAO(vol, opts, region)`) only for the edited region, grows/widens palette and id arrays, resets
   lazy views and the colour LUT, bumps `volume.version` (scene shadow bakes key on it). Verified by
   rendering edited volumes byte-identically to volumes rebuilt from scratch.
6. **Voxel debris — `ply2d/fx` `createDebris`**: pooled particles with gravity, ground bounce, friction,
   lifetime (blink-out), seeded jitter; `spawnVoxels(removed, pose, { origin, impulse })` turns carved
   voxels into debris; depth-tested 1px/2px draw. *Deviation:* no built-in controller
   `shatter: "voxels"` mode (it would pull edit + debris into the controller bundle); the playground shows
   the recipe instead.

Review follow-up: `FrameSource.subscribe` (flipbooks notify play/pause/seek, so controllers restart an
idle loop; React clip changes after one-shot clips work); timeline start values resolved up front in start
order (deterministic with overlapping tweens under any dt slicing) and time advances event by event (a
pausing call stops exactly there); flipbook catch-up after huge dt is O(frames) with callbacks for at most
one cycle, finite ping-pong clips rest on their first frame, `play(sameClip)` while paused resumes, seek
outside the clip continues from there, invalid speeds throw; `parseVoxFrames` builds one volume per
distinct key (held frames share it), computes bounds without keeping voxels, and enforces `maxFrames` /
`maxVoxels` (a hostile 55 KB file went from 43 s / 4 GB to 25 ms / 54 MB); `useFlipbook` honours
`autoplay: false`; Aseprite header speed read from offset 18; free voxel ids persist across editors and
spec/emissive flags clear when the last such voxel goes; manifests count real voxels after edits;
CLI `--frames` validates first, removes stale frame files and reports the animation size; debris
recycles the particle closest to expiring and uses impact friction plus time-based drag.

**Done when:** multi-frame `.aseprite` and `.vox` fixtures import and play back; timeline deterministic;
edits render identically to rebuilt volumes; debris deterministic and depth-tested.

## Phase 5: Performance

- **Zero-copy present.** The controller wraps the stage's own pixel buffer as its `ImageData` once per
  stage (falls back to a copy where the `ImageData` constructor is missing).
- **Worker renderer — `ply2d/worker`.** `createWorkerSpriteStack(canvas, opts)`: a headless controller on
  the main thread (new `onFrame` option) keeps input/spin/explode/flipbooks and posts a small state message
  per frame; the worker (`worker-runtime.js`, started via `new URL(..., import.meta.url)` or a
  user-supplied `worker`) renders with the shared `renderStackFrame` into a transferred `OffscreenCanvas`.
  Volumes cross once (cached by identity + `version`, so edits resend). Worker-side options: shading
  preset names, `glow`. Falls back to `createSpriteStack` without Worker/OffscreenCanvas. Verified
  byte-identical to the main-thread controller through a structured-clone message boundary.
- **Relightable cache.** `createRelightableCache(vol, opts)` (a `TurntableCache`): bakes per-pixel world
  normals + palette indices via two passes of the normal rasterizer; a light/shading change re-shades
  angles lazily with `defaultShadeVoxel`. Matches live renders on >99.9% of pixels (tested over three
  lights incl. a graded preset); 72 angles relight in 2.9 ms vs 16.7 ms to re-bake (5.9×), ~40 µs per
  visible angle. No baked AO in relit sprites (documented).

Review follow-up: one frame in flight with only the newest state kept while the worker is busy (a slow
glow frame can no longer queue seconds of stale frames; checked in Chrome); worker volumes dropped when the
main-thread volume is garbage-collected (`FinalizationRegistry`) plus an LRU cap of 256; the worker
self-wiring moved to `worker-entry.js` so `ply2d/worker-runtime` has no side effects (custom workers no
longer get two runtimes); worker `error`/`messageerror` reported via `onError`; supplied workers still
require OffscreenCanvas; `toDataURL` throws a clear error; relightable cache: declared `fixed` field,
2^21-id guard, memory note.

**Done when:** bench within budget; worker verified (unit through message boundary here, real Chrome in
Phase 7).

## Phase 6: Playground + docs

- `docs/` Vite playground (also `npm run dev`): drop `.vox`/`.glb`/`.obj`/`.aseprite`/PNG strip,
  live controls for every option (shading presets, AO, glow, spread, squash, light), frame/clip
  player, shatter button, export slice strip + manifest + sprite sheet + GIF-ready frames.
- README: new features, updated size table, fork links (point at `benzo42069/ply2d` where the
  fork is meant to be published), CHANGELOG.md, migration notes.
- Adapters (Godot/Phaser/Unity) read the new manifest `frames` field; the rest of the new features
  are documented as web-runtime-only for now.

## Phase 7: End-to-end verification

- Full gate + `npm pack --dry-run` content check + size budgets + benchmark.
- Headless Chrome E2E (Puppeteer-core against the installed Chrome): vanilla example, React
  example, drift demo, playground. Each loads, renders non-empty frames, responds to drag/click,
  zero console errors.
- Visual goldens for every feature; screenshots attached to the final report.
- Final whole-branch review by a fresh reviewer agent against this entire plan.
- Version bump to 0.2.0.

**Final review follow-up (fresh reviewer, whole branch).** Confirmed and fixed:
`parseAsepriteFrames` had no limits (`maxFrames`, `maxCells`; identical frames now share one Volume);
`parseVoxFrames` was unbounded on the model-list path and for far-apart scene-graph voxels
(`maxCells` on both paths, `maxFrames` on the model-list path); `renderStackFrame` and its types were
not exported from `ply2d`; adapters ended finite ping-pong clips on a different frame than
`createFlipbook`; README/package links now point at the fork; playground revokes download URLs,
ignores superseded loads and gained the "All frames" export. Suspicions fixed too: worker resends a
volume after `computeAO` re-bakes it, worker volume cap raised to 1024 (flipbooks don't thrash), CLI
parses frames before writing and writes held frames once (loaders share their Volume), `useFlipbook`
reloads on any load-option change.

**Dark-background shadows (added in Phase 6, not in the original plan).** e2e screenshots showed
ground shadows lighter than dark opaque backgrounds (luminance < 110), so default renders on those
backgrounds changed. This deviates from rule 1 and is listed under *Fixed* in the CHANGELOG; light
and transparent backgrounds are unchanged. The 0.1.x look stays available: controller `shadow`
colours and the new scene `shadowColors` option (verified byte-identical to 0.1.1).

## Out of scope (decide later)

- Widening pick IDs beyond 511 (needs a 32-bit `idBuf`).
- WASM/SIMD rasterizer.
- Porting shading/AO/glow into the Godot/Unity/Phaser adapters.
- Compiling and running the Godot and Unity adapters (syntax-checked only in this environment).
- e2e drag on the React stacks and a run of `examples/react.tsx` itself.


---

# 0.3: lighting and image quality

Same ground rules as 0.2 (byte-identical defaults, size budgets, same-work speed within 5%,
additive API, independent review before release).

| Part | Done when |
| --- | --- |
| G-buffer hook | Rasterizer calls `stage.gbuf.span` once per drawn span when enabled; colours, depth and ids identical with and without it; no cost when off (A/B bench). |
| `ply2d/lights` | Point/spot lights with cone, soft edge, bands and screen-space shadows; volumetric beams; height fog; rim; emissive spill; `writeSurface`; deterministic goldens. |
| Grading | `applyGrade` + presets in `ply2d/post`; identity with no options; palette snap uses only palette colours. |
| Upscaling | `ply2d/upscale` Scale2x/3x/4x + nearest; Scale4x = Scale2x twice; controller/React `upscale`. |
| Detail | Controller/React `detail` 1–4; silhouette matches detail 1; canvas size unchanged. |
| Demo | A new showcase scene using every feature, playable on phones; video clip. |
| Review | Fresh reviewer over the whole 0.3 diff; findings discussed and resolved. |
