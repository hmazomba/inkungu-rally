# First repeatable audit baseline

Captured on 2026-12-02 from gameplay revision `161180a70ba59d976488487e1930d6b17b2fb045` on `audit/repeatable-rally`. The tree was dirty because the audit files were being added; no gameplay source was edited. [The full-precision JSON](rally-audit-baseline.json) records simulation/scenario/lockfile SHA-256 digests, protocol and environment. Capture passed 37/37 scenarios on each of two repeats; comparison then passed 37/37 on each of three repeats, with identical per-tick driving traces and no baseline differences. This is a measured regression reference, not a vehicle-realism target.

Environment: Windows x64, Node v26.13.1, TypeScript 5.9.3, Three.js r187. CI additionally runs the frozen-lockfile workflow on Ubuntu with Node 24. These environments may differ in trace hashes, so only same-invocation repeats require exact hashes; cross-environment metrics use the documented small floating-point tolerance.

| Car | Opening final stage distance (m) | Opening peak (km/h) | Opening mean (km/h) | 2s acceleration from rest (km/h) | After 0.8s braking from 72 km/h |
| --- | ---: | ---: | ---: | ---: | ---: |
| BRZ | 1154.044592 | 98.851952 | 67.831006 | 63.762562 | 3.576443 |
| Alfa 155 | 1172.426066 | 100.886834 | 68.929569 | 71.620236 | 0.880313 |
| Hoonicorn | 1188.741195 | 101.032017 | 69.611251 | 83.264348 | 1.113709 |

Opening progress and peak speed agree with the preserved gameplay regressions. The JSON's `progressM` is displacement from the 12m start; the table above adds those 12m to show final stage distance. Braking and acceleration are separate short fixtures, not parts of the opening replay. Continued brake input can engage reverse; the braking probe is a fixed pulse, not a stopping-distance certification.

All 18 driving replays (six per car) had zero off-road and zero airborne frames. The separate landing fixtures were airborne for 56 ticks before grounding and settled within the suspension bounds. Forest, plateau, upper-stone and summit fixtures provide samples of later-sector behavior; none constitutes a continuous player stage finish or sawmill route-order validation.

All three cars coasted from 43.2 km/h to 39.589892 on clay, 33.974928 at the water drift, 37.731817 on pine and 38.272210 on stone after 0.5s. These positions have different slopes, so these figures do not isolate surface grip. The shoulder fixture ended at approximately 23.823 km/h versus 39.590 on road. The coast-speed results are identical across cars because this input regime does not exercise their different engine or steering parameters.

| Recovery update cadence | Off-road reset (s) | Prolonged-airtime reset (s) |
| --- | ---: | ---: |
| 30Hz | 4.033333 | 1.800000 |
| 60Hz | 4.016667 | 1.816667 |
| 120Hz | 4.008333 | 1.808333 |

Recovery differs by one update around the thresholds because the existing timers use floating-point accumulation and strict comparisons. Each stayed within the protocol's one-update allowance. Re-entry, manual reset, cliff drop, zero respawn velocity, tangent-aligned yaw and the arena exemption passed. These are recovery-system probes; viewport reset state and irregular render scheduling remain untested.

Synthetic circle and rotated-box probes dissipated contact energy and left no detected penetration on a second resolve. A circle supplied to the actual car-physics function fired the impact callback. The rival reached the end at 236.558333s with a 28m/s peak, identical whether player distance was supplied as 0 or 5200m, and stopped at the finish. This tests the rival's spline algorithm, not a player lap or scene collisions.

The runtime emits the same existing Three.js CommonJS deprecation warning as the gameplay tests. Human rally-authenticity review is **NOT RUN**. Camera, audio, pace-note usefulness, rendered surface readability, scene collider placement, continuous route completion and real-world references require the [human rubric](rally-audit-review.md); no scores or subjective approval are claimed here. See [the workflow and limits](rally-audit.md) for reproduction and baseline replacement policy.
