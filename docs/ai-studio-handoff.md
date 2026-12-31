# Handoff for AI agent (Google AI Studio) — Rally graphics/performance changes

Paste this into the AI Studio agent before asking it to modify rendering code.

## What changed and why

- Graphics quality is now a single source of truth: `GraphicsQualityMode = 'STANDARD' | 'HIGH_DETAIL'`
  (`lib/rally/rendering/types.ts`), stored in `useGraphicsStore` (`lib/rally/rendering/graphicsStore.ts`,
  localStorage key `rally.graphicsQuality`).
- **`STANDARD` is the default on first load on every device** (`detectDefaultGraphicsQuality` always
  returns `'STANDARD'`). `HIGH_DETAIL` is opt-in from the Title Screen settings. Do not change the
  default back to auto-detect or `HIGH_DETAIL`.
- `getGraphicsTierConfig(mode, isSoftwareGl)` returns the per-tier knobs. Current values:
  - `STANDARD` (BALANCED): shadowMap `1024`, textures `512`, composer/sunbeams/planar reflections off,
    anisotropy `2` (`1` on software GL), foliage scale `0.45`/`0.5`, LOD0 `100m`, LOD1 `240m`,
    impostors from `240m`, DPR cap `1.0`, draw-call budget `85`.
  - `HIGH_DETAIL` (HIGH): shadowMap `2048`, textures `1024`, composer/sunbeams/planar reflections on,
    anisotropy `8`, foliage scale `1.0`, LOD0 `180m`, LOD1 `420m`, impostors from `420m`, DPR cap `1.75`,
    draw-call budget `160`.
- Terrain uses the procedural PBR `MeshStandardMaterial` (map/normal/roughness/ao/lightMap/vertexColors)
  on **both** tiers. Do NOT swap it for `MeshLambertMaterial` — that regression was caught and reverted.
- `RallyViewport.tsx` writes a QA probe once per stage build:
  `window.__rallyQa = { quality, stageId, biomeId, calls, triangles, textures, geometries, programs,
  pixelRatio, composer, fingerprint, metrics() }`. Keep it working when refactoring the render loop.

## Assets: STANDARD must do zero external GLB/8K fetches

- `lib/rally/rendering/EnvironmentAssetLibrary.ts` and `AssetWorldAssembler.ts` exist (GLTF/GLB loader for
  `/environments/*.glb`, `/environments/gravel_rally_tree_pack/scene.gltf`), but are **not imported by any
  world builder or `RallyViewport.tsx`**. The live pipeline is 100% procedural
  (`worldBuilder.ts`, `stages/katbergWorldBuilder.ts`, `builder/stageAssetDresser.ts`).
- `environments/` and `public/environments/` are now in `.gitignore` and are not in the repo. Any code
  that hard-codes those URLs must be gated behind an explicit opt-in and must tolerate 404s.
- Keep these out of default STANDARD: GLB/GLTF loads, 8K/4K textures, `EffectComposer` post passes,
  puddle `Reflector` secondary passes, per-prop `Mesh` scatter loops, per-frame `Raycaster`.

## Files you must read before editing rendering code

- `lib/rally/rendering/types.ts` — quality mode + tier config (edit here, not per-builder constants)
- `lib/rally/rendering/graphicsStore.ts` — persisted preset
- `lib/rally/worldBuilder.ts` — R345 / free-roam / custom-builder world (terrain, road, foliage,
  `createGrassTuftGeometry`, `createFernShrubGeometry`, `createMergedConiferCrownGeometry`,
  `createIndigenousCanopyGeometry` are exported)
- `lib/rally/stages/katbergWorldBuilder.ts` — Katberg variants
- `lib/rally/builder/stageAssetDresser.ts` — Race Builder stages
- `lib/rally/rendering/ImpostorAtlas.ts` — 256x64 billboard impostor atlas + `buildImpostorInstances`
  (not yet wired into a builder)
- `lib/rally/rendering/TrimSheetAtlas.ts`, `MeshQuantizer.ts`, `LightBaker.ts`, `CullingAndLODSystem.ts`,
  `ObjectPoolManager.ts`, `ResourceTracker.ts`, `FoliageScatter.ts`, `AtmosphereAndSky.ts`,
  `ProceduralPBRTextures.ts`, `RealisticWaterSystem.ts`
- `components/RallyViewport.tsx` — renderer, render loop, cleanup, QA probe
- `lib/rally/audio/ProceduralAudioEngine.ts` — synthesized audio only (no external MP3/WAV)

## Rules for changes

1. Default quality stays `STANDARD`; HIGH_DETAIL is Title-Screen opt-in and persisted.
2. Never break physics, handling, controls, checkpoints, replay/ghost, OSM/GPKG slicing, or Race Builder
   routing.
3. Never delete `environments/` assets or scripts from disk; just keep them unreferenced on STANDARD.
4. Everything is rebuilt per stage in `RallyViewport`'s effect keyed on
   `[touchInputsRef, glRestoreEpoch, stageId, customRecipe, graphicsQuality]`; dispose resources via the
   world `dispose()`/`ResourceTracker` so preset switches don't leak VRAM.
5. Run `npx tsc --noEmit` (must exit 0) after changes.
