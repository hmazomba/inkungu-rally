# Objective rally defect fixes

Tire forces now preserve world momentum instead of rotating it with yaw; the power-slide force assists the resulting outward slip. Rocks use one perpendicular offset and must clear every road segment, their collision radius, a 1m shoulder margin and the whole Sawmill arena. The plateau connector passes north and then east of the preceding ridge. Chevron groups face approaching traffic and mirror the right-arrow texture on signed left bends.

Car specifications, steering response constants, bindings, scoring threshold, stage endpoints, Sawmill figure-eight and the order of both plateau ridge sectors are retained.

## Before and after

Initial main was `982e76f`; main advanced to `a94f476` during this work. Those revisions have identical simulation/world sources. The branch was rebased onto `a94f476`. The accepted audit candidate was captured from clean implementation commit `fe326619a917aaa4bab97ae68c6ff51467a318a6`. Local environment: Windows x64, Node 26.13.1, TypeScript 5.9.3, Three r187, Bun 1.4.2.

[Full-precision metrics](evidence/objective-defects/metrics.json) contain every car, sign and route result. The fixed-input slip probe accelerates for 4s, steers at half travel for 1s and continues for 1.5s with or without handbrake on an isolated flat, wide road. The real Sawmill probe follows a 12m orbit for 30s with speed-based handbrake release/reapplication and the actual solid grid; it never corrects position or resets.

| Measurement | Before | After |
| --- | ---: | ---: |
| Normal clay peak slip, BRZ / Alfa / Hoonicorn | <0.000001° each | 15.339838° / 10.161857° / 13.345643° |
| Handbrake peak slip, BRZ / Alfa / Hoonicorn | <0.000001° each | 85.170296° / 57.575885° / 85.925399° |
| Sawmill scored angle, BRZ / Alfa / Hoonicorn | 0.048425 / 0.327903 / 1.149609 rad | 12.183733 / 18.698057 / 23.814509 rad |
| Sawmill score, BRZ / Alfa / Hoonicorn | 6.779559 / 45.906427 / 160.945269 | 1705.722681 / 2617.727972 / 3334.031196 |
| Sawmill orbit solid impacts, BRZ / Alfa / Hoonicorn | 1 / 6 / 7 | 0 / 0 / 0 |
| Rendered roadside rocks | 208 | 200 |
| Rock overlaps: road ribbon / arena / unique union | 7 / 7 / 11 | 0 / 0 / 0 |
| Minimum rock collider clearance beyond road edge | -9.922441m | +1.501307m |
| Plateau nonlocal centerline crossings | 1, at 3374.470795m / 3997.481184m | 0 |
| Plateau separation, branches >=80 stage metres apart | 0.228028m | 34.174632m |
| Physical spline length | 5221.231766m | 5397.058536m (+3.37%) |
| Chevron faces aligned with incoming traffic | 6/6 | 6/6 |
| Chevron arrows aligned with signed bends | 3/6 | 6/6 |

The independent report estimated 12 road-blocking rocks. Actual scene instances, collision radii and segment-distance checks reproduce 11 unique rocks intersecting the ribbon or drivable arena; all are now excluded. This measurement discrepancy is retained. The reported world-space `lookAt` defect is also absent in the original construction order: the board is oriented before parenting. The reproduced chevron defect is the unmirrored right-arrow texture on left bends (420m, 460m and 740m in the original route).

The logical stage remains 5200m, with physical endpoints `(0, 1.8, 0)` and `(-150, 134, -2500)`. Moving seven plateau points adds physical distance, shifting normalized stage positions even before the edit. The 60s opening final distances change from 1154.044592 / 1172.426066 / 1188.741195m to 1108.173385 / 1128.640892 / 1140.604518m. Peaks remain within 0.08 km/h: 98.930249 / 100.899629 / 101.026119 after, versus 98.851952 / 100.886834 / 101.032017 before. The existing checks retain a new exact snapshot and the original <5% progress / <1% peak-speed envelope, with zero off-road frames. This bounds ordinary pace changes; it does not certify subjective driving feel.

## Exact check results

| Check | Result |
| --- | --- |
| Original main `npm run test:gameplay` | PASS, 6/6 |
| New defect checks against original main sources | FAIL, 0/10 pass; each check reproduced its target failure |
| Final `npm run test:gameplay` | PASS, 16/16 |
| Repeat of objective metrics | Identical parsed JSON across repeated runs |
| `npm run test:audit` | PASS, 6/6 harness integrity tests |
| Unchanged audit on old sources | PASS, 37/37 on both repeats; zero baseline differences |
| Corrected simulation versus old baseline | FAIL comparison, 124 metric changes; 37/37 semantic scenarios PASS, identical repeat traces |
| Candidate audit capture | PASS, 37/37 on each of three repeats, identical tick traces |
| Ordinary audit comparison after reviewed migration | PASS, 37/37 on each of three repeats, zero baseline differences |
| `bun install --frozen-lockfile` | PASS, 953 installs / 962 packages checked, no changes |
| `npm run lint` | PASS |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false` | PASS |
| `npm run build` | PASS, optimized production build and four static pages |
| `git diff --check` | PASS |

[Before audit](evidence/objective-defects/audit-before.json), [candidate audit](evidence/objective-defects/audit-after.json) and [all baseline deltas](evidence/objective-defects/audit-migration.json) retain exact results. The 37 scenario IDs are each car's `drive/opening`, `drive/sawmill`, `drive/forest`, `drive/plateau`, `drive/upper-stone`, `drive/summit`, `controls`, `surfaces`, `offroad-drag`, `landing`; plus `recovery/30hz`, `recovery/60hz`, `recovery/120hz`, `collision/circle`, `collision/obb`, `collision/physics-integration` and `rival/stage`.

The reviewed migration has 77 driving changes (momentum and remapped physical positions), 24 control changes (slip/yaw response), 12 surface-coast and six shoulder comparisons (sampled grades), three landing-bounce values (road position/roughness), one integration-impact value (grade), and the rival finish time (236.558333s -> 245.075s on the longer spline). No scenario, semantic assertion, tolerance or coverage requirement was removed. All 18 independent driving fixtures remain on road. The three 1100m Sawmill fixtures now spend ten ticks (0.083333s) airborne at the approach instead of zero; suspension bounds and landing tests pass. This transient is recorded rather than claimed as uninterrupted grounding.

Reproduce with the normal commands:

```sh
bun install --frozen-lockfile
npm run test:gameplay
npm run test:audit
npm run audit:rally -- --repeats 3
npm run lint
node node_modules/typescript/bin/tsc --noEmit --incremental false
npm run build
```

Set `RALLY_METRICS_PATH` to an existing-directory JSON path when running `test:gameplay` to retain the objective measurements. CI runs both suites and the ordinary audit comparison against the migrated baseline.

## Remaining gaps

- Continuous player replays with real solids reach at least 5198m in 305.258333 / 288.433333 / 278.650000s (BRZ / Alfa / Hoonicorn), versus 370.966667 / 344.791667 / 321.941667s before. All have zero resets and off-road frames. Maximum per-tick progress jumps fall from 8.213069 / 8.009529 / 8.322162m to 3.127302 / 3.195400 / 3.295026m. They still register 6199 / 5516 / 4973 solid-contact callbacks, all at 1200–1299m in the Sawmill. These count sustained contact ticks, not distinct crashes. The spline-following figure-eight/exit still conflicts with Sawmill scenery; the separate scoring orbit is clear. A collision-free entire stage is not certified.
- Guardrails still cover the switchbacks only (250–1040m generation range), and there are six early-stage chevrons. The 1380–5200m forest/plateau stretch (3820m, 73.46% of the logical stage) has no guardrails, chevrons, cones or cliff-wall installations; the finish arch remains its final landmark. Thirteen pace notes still span the stage, with gaps up to 700m; density, directions and retiming after the route edit need a dedicated pass. No coverage expansion is claimed.
- The Sawmill figure-eight crosses south of the logs; following it alone does not complete an orbit around the stack. Optional free driving now earns completion, while north-gate/HUD gating remains unchanged.
- Destructible barrier updates, player/rival collision, missing prop colliders, camera occlusion, recovery penalties, launch countdown, audio/gearbox fidelity and replayability remain outside this change.
- The production build loaded in Playwright with rendered vehicle/terrain/HUD ([smoke screenshot](evidence/objective-defects/browser-smoke.png)). Console output contained three existing Three.js warnings and two repeated `favicon.ico` 404s, with no application exceptions or failed game assets. Chrome DevTools was unavailable. This is a loading smoke check; human driving feel, visual regression, accessibility, Core Web Vitals and all-device inputs remain INCONCLUSIVE / NOT RUN.

Human rally-authenticity review: **NOT RUN**.
