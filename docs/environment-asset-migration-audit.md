# Environment asset migration audit

Audit performed after fast-forwarding `main` to `d840afe` on 2026-12-29. No source files had been changed before this audit.

## Current ownership and paths

- `components/RallyViewport.tsx` is the stage entry point. It selects `buildCustomStageWorld`, `buildKatbergWorld`, or `buildRallyWorld` and owns an effect-scoped `ResourceTracker`; a stage or graphics-tier change rebuilds the selected world and disposes the effect's resources.
- The three builders are separate: `lib/rally/worldBuilder.ts`, `lib/rally/stages/katbergWorldBuilder.ts`, and `lib/rally/builder/stageAssetDresser.ts`. There is no environment asset singleton, `WorldBuildContext`, or shared asset assembler.
- Hogsback map features come from `public/data/hogsback-world-v2.json` through `lib/rally/hogsbackWorldBundle.ts`. The custom route UI and `rallyPathRouter.ts` use that bundle. `map_data/alice.osm` exists, but no OSM adapter currently feeds it to the builder.
- Stage vegetation and terrain dressing are still generated in the individual builders. The procedural geometry audit found flora/rock work in `worldBuilder.ts`, `katbergWorldBuilder.ts`, `builder/stageAssetDresser.ts`, and `rendering/FoliageScatter.ts`. Some cone geometry is traffic/route markers and is not flora.

## Environment pack inventory

The six files below exist under repository-root `environments/`. That directory is not Next.js's static asset directory, and `public/environments/` does not exist yet.

| Requested pack | Checkout state |
| --- | --- |
| `coniferous_forest_assets_pack.glb` | Present |
| `desert_shrubs.glb` | Missing |
| `dirt_with_8k_texture.glb` | Present |
| `free_desert_environment (1).glb` | Missing |
| `free_pack_-_stylized_grass.glb` | Present |
| `gravel_rally_tree_pack_27_trees_3_seasons.zip` | Present, not extracted |
| `low_poly_forest_tree.glb` | Missing |
| `low_poly_tree_pack.glb` | Missing |
| `low-poly_dirt_park_modular_kit.glb` | Present |
| `pine_tree_fbx_4k.glb` | Missing |
| `rocks_desert_lowpoly.glb` | Present |

The archive contains `scene.gltf`, `scene.bin`, and texture files, so it can be extracted and loaded as a glTF scene. No environment `GLTFLoader` integration exists yet. The current GLB inventory is therefore insufficient to verify the requested exact 11-pack matrix or produce all specified LOD roles.

## Integration constraints to preserve

- Existing vehicle GLBs are loaded independently by the vehicle loader and remain separate from environment ownership.
- The current stage effect owns both generated world resources and materials; moving prototypes into it would dispose them on every stage switch. The new cache must own prototypes and their source textures outside that effect, while stage instances and derived render targets stay stage-scoped.
- Builder route conditioning and stage geometry are currently coupled to their own builders. OSM normalization and shared world assembly need to preserve those existing outputs while changing the input contract.

## Safe next implementation steps

1. Move/serve the available packs from `public/environments/`, extract the seasonal tree glTF there, and make the missing exact inventory visible in the asset library's diagnostics.
2. Add a memoized environment-library loader with a separate lifetime from the stage `ResourceTracker`.
3. Adapt preset, Hogsback, Alice OSM, and custom-route inputs through one world contract, then use real prototypes in every dressing path.
4. Replace procedural flora and rock prototypes only after real prototypes are available; keep traffic cones and other semantic gameplay markers intact.
5. Verify stage-switch and quality-switch lifetimes, route-source parity, and the requested cross-mode matrix.
