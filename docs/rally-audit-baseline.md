# Corrected rally audit baseline

Captured on 2026-12-02 from clean implementation revision `fe326619a917aaa4bab97ae68c6ff51467a318a6` after fixing cornering inertia, roadside rock placement, the plateau crossing and chevron directions. [The full-precision JSON](rally-audit-baseline.json) records source/scenario/lockfile digests and environment. Candidate capture passed 37/37 semantic scenarios on each of three repeats with identical tick traces. This is a regression reference, not a vehicle-realism target or human approval.

Environment: Windows x64, Node 26.13.1, TypeScript 5.9.3, Three r187. CI uses Ubuntu and Node 24; cross-environment comparisons retain the existing small floating-point tolerance. No protocol, scenario coverage or acceptance tolerance was changed.

| Car | Opening final distance (m) | Opening peak (km/h) | Opening mean (km/h) | Maximum lateral error (m) |
| --- | ---: | ---: | ---: | ---: |
| BRZ | 1108.173385 | 98.930249 | 67.930424 | 1.562310 |
| Alfa 155 | 1128.640892 | 100.899629 | 69.093184 | 2.194044 |
| Hoonicorn | 1140.604518 | 101.026119 | 69.794536 | 2.320498 |

All 18 independent driving fixtures have zero off-road frames. The three standing-start Sawmill approach fixtures now have ten airborne ticks each (0.083333s); the other 15 have zero. Separate landing, recovery, controls, surface drag and collision semantics still pass. The rival finishes in 245.075s with its unchanged 28m/s cap.

The earlier baseline described defective on-road slip and an intersecting plateau. Migration changes 124 metrics: 77 driving, 24 controls, 12 surface coasting, six shoulder coasting, three landing bounce, one collision-integration impact and one rival finish time. [The migration review](objective-defects-validation.md) explains the differences, retains exact reports and documents remaining gaps. The prior baseline remains in Git history; no semantic assertion was weakened.

The 37-scenario audit still uses independent sector fixtures and synthetic collision probes. Ten additional gameplay checks cover drift/gymkhana, actual rock placement, plateau separation, signed chevrons and continuous player-stage completion with real solid colliders. Full-stage checks record remaining Sawmill contacts and do not certify a collision-free route or destructible barriers. See [the exact results and limits](objective-defects-validation.md) and [audit reproduction instructions](rally-audit.md).

Human rally-authenticity review: **NOT RUN**.
