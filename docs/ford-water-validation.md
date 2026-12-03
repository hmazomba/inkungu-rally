# HLU-67: shallow ford and contact-aware water

Started from fetched `origin/main` at `611ef7ebd93f02cad9d6b17ff840548c09947fda`. The ford now shares a profile centered at 178 stage metres: a flat 24m deck, 12m eased ramps on each side, a 0.112m road wearing surface and 0.12m of water over the center. Stage distances use the existing 5200m logical / 5397.058536m physical scale. The foundation follows that surface 3cm below it; the old raised box and uncollidable curbs are removed. Depth markers sit outside the road and have matching circle colliders. The original road height collision support remains the drivable surface, with the profile applied to its height and normal and to the rival's path.

`RallyTrack.getLocalWater` supplies the same bank/end fade and depth footprint to river vertex alpha, road wetness, handling and individual wheel emitters. Water stays at a fixed elevation; its triangles and normals face up with `FrontSide`. Shallow/deep colors, a visible bed, muted bank foam and current-aligned UV animation replace the disconnected dark ribbon. Terrain cells near the river are subdivided locally rather than increasing resolution over the whole stage. The concrete wearing surface adds one road material group/draw; the water still uses a single ordinary material with eight bounded ripple slots. No reflection pass or new render target is added.

Spray uses independent elapsed-time budgets per wheel, grounded state, an 8cm contact tolerance and local water depth. Dry, lifted, airborne and stationary wheels cannot accumulate spray. Entry response is one modest puff/droplet pair and a short ripple per wheel with a cooldown; sustained spray is capped at 30 pairs/second/wheel. Particle shape remains randomized, so frame-rate independence means comparable emission counts, not identical particle pixels. Dry concrete cannot throw clay dust or gravel.

## Targeted evidence

[Full metrics](evidence/ford-water/metrics.json) come from the real TypeScript simulation, world builder and emitter, compiled with project TypeScript and Three r187. The world tests stub only the decorative canvas; triangle winding, normals, raycasts, materials, heights and collision structures are real.

| Probe | Result |
| --- | --- |
| River | 2145 vertices, 4096 triangles; every triangle faces upward, every normal Y > 0.999; above-water raycast succeeds with FrontSide |
| Visual/local footprint | Vertex alpha agrees with independently resampled local depth/coverage within 0.00003 |
| Slab/road alignment | Foundation top plus its 3cm wearing layer agrees with sampled road within 4mm; no raised collision lip |
| Center water depth | 0.1200000000000001m |
| Eased height profile | Largest height change per 0.1 stage metre is 0.013352897m; this is a ramp, not a height discontinuity |
| All three cars, 6 and 24m/s, 30/60/120Hz render cadence | All 18 traversals reach the exit; zero airborne ticks between 150–210m; largest per-physics-tick Y change 0.020262664m |
| Rival | 141 wet ticks, matching the same contact height within 5mm, then exits beyond 210m |
| Moving contact sweep, 6m/s | 88 spray pairs and four entry responses at each of 30/60/120Hz |
| Moving contact sweep, 24m/s | 84 spray pairs and four entry responses at each cadence |
| Dry, lifted 10cm, airborne, stationary, mixed dry/wet wheels | No emission from invalid contacts; only the wet contact emits in the mixed case |
| Dry concrete | No clay puffs or gravel |
| Same road/speed, water present vs lowered below road | After 20 coast ticks: 33.365013 vs 34.893870km/h; surface label follows actual depth |

The existing 60s pace checks retain their original <5% progress and <1% peak-speed envelopes and zero off-road frames. Expected final progress is now 1115.515764 / 1132.210175 / 1143.496455m for BRZ / Alfa / Hoonicorn, versus 1108.173385 / 1128.640892 / 1140.604518m on main. Peak speeds are 99.064918 / 100.899629 / 101.026119km/h. The baseline was regenerated from clean implementation commit `88f93bbf3b660c242af497b776a40cea31bb5e58`, with exact simulation source hashes recorded. The independent audit has [14 baseline deltas](evidence/ford-water/audit-delta.json): ten opening progress/speed/lateral metrics, three water-coast values and rival finish time (245.075 → 245.158333s). No tolerances, scenarios or semantic assertions were removed. [Candidate](evidence/ford-water/audit-candidate.json) and [final comparison](evidence/ford-water/audit-final.json) preserve repeat and trace results; the simulation source roster now includes `water.ts`.

## Fresh visual inspection

Inspected these four freshly rendered captures on 2026-12-03 using the actual application scene, lighting, water shader, GLB cars and FX, with a 921×968 canvas on Windows / Chromium 154 / ANGLE Intel Iris Xe D3D11:

| Phase | Capture | Runtime data |
| --- | --- | --- |
| Approach, 158m, 6m/s | [approach](evidence/ford-water/approach.png) | [JSON](evidence/ford-water/approach-runtime.json) |
| Entry, 169m, 6m/s | [entry](evidence/ford-water/entry-slow.png) | [JSON](evidence/ford-water/entry-runtime.json) |
| Crossing, 178m, 24m/s | [crossing](evidence/ford-water/crossing-fast.png) | [JSON](evidence/ford-water/crossing-runtime.json) |
| Exit, 198m, 24m/s | [exit](evidence/ford-water/exit.png) | [JSON](evidence/ford-water/exit-runtime.json) |

Observed a visible water sheet from above, a continuous concrete road through it, shallower color over the deck, deeper adjacent channel, readable markers/banks, small wheel-local spray and a dry exit without water spray or clay dust. This inspection caught and corrected the original bank faceting, weak concrete cue and dust on dry concrete. Surrounding terrain and lighting retain the game's faceted golden-hour style.

Reproduce with `npm run dev`, open `/?fordAudit`, wait for both cars to load, then call `window.__fordAudit.capture(distanceM, speedMs)` in the browser console and capture the canvas. `window.__fordAudit.resume()` resumes the application. This hook exists only in development and with that explicit query parameter. Each capture poses the real cars, advances the real FX for 0.2 seconds and renders from a fixed inspection camera. These are staged visual samples, not recorded keyboard drives or refresh-rate-certified browser replays; handling/cadence claims above come from the separate fixed-step tests. The HUD/title overlay was hidden for canvas inspection. There is no `.game-dev` adapter in this repository, so these are raw browser evidence, not sealed harness captures or a pixel-regression comparison against a baseline.

[Synchronized render samples](evidence/ford-water/render-profile.json) measure `renderer.render` plus `gl.finish`, including scene shadows, with three warmups and twelve retained samples: median 19.70ms, maximum 23.90ms at the crossing. This development measurement excludes the composer, capture setup and browser frame pacing; it is not an FPS certification or isolated water GPU cost. Individual captures may include cold shader work and must not be compared to those warm timings. There is no controlled before/after performance baseline. No measured need for costly reflections is established. [Console evidence](evidence/ford-water/browser-console.txt) shows no application errors; development HMR repeatedly emitted CSS-preload warnings, and initial loads also emitted the existing Three non-indexed-geometry and removed-PCFSoftShadowMap warnings.

## Checks and remaining limits

- `bun install --frozen-lockfile`: 953 installs / 962 packages checked, no changes.
- `npm run test:gameplay`: 29/29, including 13 ford checks.
- `npm run test:audit`: 6/6 harness checks.
- Audit candidate and ordinary comparison: 37/37 semantic scenarios on each of three repeats, identical tick traces; final comparison has zero baseline deltas.
- ESLint, `tsc --noEmit --incremental false`, optimized production build and `git diff --check`: pass.
- [Production smoke](evidence/ford-water/production-smoke.json): canvas and both GLBs load, inspection hook is absent even with `?fordAudit`, and [console errors](evidence/ford-water/production-errors.txt) are zero.

The full-stage scene replays retain zero resets/off-road frames but still report the pre-existing Sawmill solid-contact ticks (6411 / 5251 / 4678 for BRZ / Alfa / Hoonicorn). They are sustained-contact callbacks, not distinct crashes, all in the 1200–1299m sector. This change does not certify a collision-free whole stage. The rival remains kinematic AI with a local-water speed cap rather than the player tire-force solver. Real human driving feel, mobile devices, 30/60/120Hz physical displays, deterministic particle images, accessibility and reflection quality remain untested. No merge is authorized by this report.
