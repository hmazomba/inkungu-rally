# Rally speed feedback validation

Validated on 2026-12-02 against baseline `be9585a` (the latest 5.2 km Hogsback stage). No gameplay test or simulation was checked in; the latest saved Playwright snapshot, `.playwright-mcp/page-2026-12-01T21-07-57-758Z.yml`, showed a stationary car at 12 m. Before changing gameplay feedback, I compiled the existing physics with TypeScript and ran a deterministic 60-second, 120 Hz opening-sector simulation for every car. The driver follows the actual spline with curvature-based braking, without position corrections, recovery resets, or scenery colliders. This is an opening-sector handling check, not a full-stage or collision certification.

The baseline showed that speed feedback barely activated at the speeds the cars could sustain. FOV and peripheral blur began above 100 km/h and reached full intensity at 225 km/h; ribbons ramped from 95 to 195 km/h. The default BRZ never reached the FOV/blur threshold.

| Car | Baseline / final progress (m) | Baseline / final peak (km/h) | Mean speed (km/h) | Old nonzero speed target | New nonzero speed target | Off-road frames |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| BRZ | 1154.044592019 | 98.851951603 | 67.831005902 | 0% | 82.541666667% | 0 / 7200 |
| Alfa 155 | 1172.426065512 | 100.886833714 | 68.929568880 | 9.069444444% | 80.972222222% | 0 / 7200 |
| Hoonicorn | 1188.741195443 | 101.032016927 | 69.611250625 | 15.138888889% | 78.944444444% | 0 / 7200 |

The change shares one smooth 45–125 km/h intensity ramp between the existing FOV, peripheral blur, and ribbon effects. FOV is capped at 70°, blur at 0.024, and ribbon alpha at 0.35. Full braking reduces the target to 35%; the handbrake multiplies it by 25%. Existing camera/blur damping and the shader's sharp center remain in place. Restart clears blur, shock time, ribbons, and FOV immediately. Physics, steering, grip, rival pacing, stage geometry, and the visual palette are unchanged.

`npm run test:gameplay` passes **6 tests**: three baseline handling replays (progress and peak speed agree within 0.000001), smooth bounded intensity, braking/handbrake relief, and ribbon appearance/fade/reset. Peak new intensity in the opening sector is 0.749341808 / 0.782215235 / 0.784504074 respectively, retaining headroom for faster sectors. The test uses the project's TypeScript compiler and Node's built-in runner, without new dependencies. GitHub Actions runs the regression, lint, and production build using the existing frozen Bun lockfile.

Local checks: `npm run lint`, `tsc --noEmit --incremental false`, `npm run build`, and `git diff --check` all exit 0. Environment: Windows, Node 26.13.1, TypeScript 5.9.3, Three.js 0.187.0, Next.js 15.5.29. The test compiler's CommonJS output emits Three.js's existing deprecation warning.

Production browser checks used Playwright against `next start` and observed the actual WebGL `uStrength` and perspective projection uniforms:

| State | HUD speed | Rendered FOV | Rendered blur strength |
| --- | ---: | ---: | ---: |
| Rest / reset | 0 km/h | 58.000001° | 0 |
| Elevated acceleration | 80 km/h | 62.382090° | 0.009081758 |
| Braking | 33 km/h | 58.535894° | 0.000523894 |
| Chase acceleration | 75 km/h | 61.333784° | 0.007015453 |
| Chase handbrake | 67 km/h | 59.980476° | 0.003467270 |

Start, camera cycling, pause/resume, braking, handbrake, and stage reset worked. The screenshot below shows the following rendered frame at 82 km/h: the car, road center, pace note, and HUD remain legible, with existing warm peripheral ribbons visible. Browser diagnostics contained a missing `favicon.ico` and pre-existing Three.js geometry/shadow deprecation warnings; no gameplay exception or shader failure was observed. The existing software-WebGL path still bypasses the blur composer.

![Speed feedback at 82 km/h with a readable road and HUD](evidence/speed-feedback-80.png)
