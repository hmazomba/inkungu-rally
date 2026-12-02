# Repeatable Inkungu Rally audit

Run objective simulation checks and record human rally-authenticity judgments separately. A green objective audit means the measured behavior agrees with this baseline and the stated invariants. It does not rate driving feel, validate real vehicle dynamics, or establish that the stage is authentic.

## Run

Use Node 24 (the CI version) and the existing frozen Bun lockfile. No new dependency or browser is required.

```sh
bun install --frozen-lockfile
npm run test:gameplay
npm run test:audit
npm run audit:rally
npm run lint
node node_modules/typescript/bin/tsc --noEmit --incremental false
npm run build
```

`audit:rally` compiles the real TypeScript simulation into a temporary directory under `node_modules/.cache`, runs all 37 scenarios twice from fresh state, and compares against [the checked-in baseline](rally-audit-baseline.json). Temporary compiled files are removed. JSON and Markdown reports appear in `artifacts/rally-audit/` (ignored by Git); the CI workflow uploads them even when the audit step fails. The runner exits 1 on a scenario failure, nondeterminism, missing/invalid baseline, changed coverage, missing/extra metric, or out-of-tolerance measurement. Compilation failures also produce a failed report.

```sh
# More repeats, or a separate report destination / reference baseline:
npm run audit:rally -- --repeats 3 --output artifacts/rally-audit-review
npm run audit:rally -- --baseline docs/rally-audit-baseline.json
```

At least two repeats are mandatory. All inputs are determined by tick or fixture state; no randomness, wall-clock time, browser globals, network services, position corrections, or recovery resets enter the driving replays. Every driving tick contributes inputs and the entire physics state to a SHA-256 trace. Repeats in one invocation must agree exactly, including traces; separate invocations/runtimes compare numeric metrics within tolerance, not golden trace hashes.

## What is measured

| Check | Procedure | Failure condition / evidence |
| --- | --- | --- |
| Opening handling, all three cars | Existing spline controller, 60s at 120Hz, start 12m | Finite state, bounded speed, no >2m tick jumps, valid gears/slip, forward progress, zero off-road frames; progress, peak/mean speed, lateral error, airborne/off-road counts |
| Later stage, all three cars | Independent standing-start sawmill (1100m/8s), forest (1420m/15s), plateau (2350m/15s), upper stone (4490m/10s), summit approach (4860m/10s) fixtures | Same state invariants; expected zone visited; numeric baseline comparison; report actual surfaces and zones |
| Controls, all three cars | From 50m: 2s throttle, 0.8s brake vs coast at 20m/s, 1s reverse; from 500m: 0.75s steering/handbrake at 12m/s | Throttle >8m/s; brake <65% coast speed; reverse >2m/s and initially travels backward; steering signs/magnitude; handbrake loses speed and increases slip |
| Surface response, all three cars | Coast 0.5s from 12m/s at 75/175/1450/1810m | Fixture surface labels must match clay/water/pine/stone; each decelerates; retain end-speed baselines (road gradient also affects result, so this does not isolate tire coefficients) |
| Off-road drag, all three cars | 0.5s road vs 8m lateral shoulder at 75m, initially 12m/s | Shoulder classified off-road and ends below 90% of road speed |
| Landing, all three cars | Physics root 2m above the road at 75m, simulate 2s | Must become airborne, land with zero vertical velocity, and settle suspension within bounds |
| Recovery at 30/60/120Hz | Hold fixed outside position; re-enter after 2s; manual reset; 7m drop; prolonged airtime; arena exemption | Countdown resets at 4s within one update; re-entry clears timer; respawn position/yaw and zero velocity; immediate cliff recovery; airtime recovery at 1.8s within one update |
| Collision | Synthetic circle and 45-degree box straddling a spatial-grid cell edge, remote non-contact, plus circle passed through the actual physics step | Contact reduces energy, removes penetration, misses remote objects; physics callback and impact shake fire |
| Rival pacing | Run two real rival simulations with opposite player-distance inputs, up to 600s | Identical rivals (no distance-based rubber band), monotonic progress, acceleration bounded at 11m/s², speed <=28m/s, finish and stop |

The controller is copied unchanged from `tests/gameplay.test.mjs`: speed target `min(28, sqrt(4/max(0.005, curvature)))`, lookahead `max(10, speed*0.8)` world meters, steering gain 1.7, and brake 0.35 above target+1m/s. Later fixtures are initialized once with the sampled tangent, height +0.112m, and a local projection hint. These are test setup operations, never corrections during a replay. Wheel radius is the physics default 0.31m; loaded browser vehicle rigs may use another radius.

## Baseline policy

[Baseline observations](rally-audit-baseline.md) summarize the first run. The JSON stores full precision, protocol, source revision, dirty status, OS/architecture, Node/TypeScript/Three versions, and SHA-256 digests of the simulation inputs and lockfile. A dirty capture is explicitly identified; digests identify the measured sources. No runtime gameplay files are changed by this harness.

Numeric comparisons allow `max(0.000001, abs(reference)*0.0000001)`. Frame and impact counts must match exactly. These small tolerances are floating-point allowances, not driving-quality targets; both performance increases and decreases are flagged for review. Semantic assertions remain active even during baseline capture. Coverage changes and missing scenarios/metrics fail closed. Changing the scenario protocol requires a reviewed baseline migration.

The ordinary command never overwrites the baseline. To propose a replacement, capture to a separate file, inspect the changes, and explain each accepted difference in the PR:

```sh
npm run audit:rally -- --write-baseline --baseline artifacts/rally-audit-candidate/baseline.json --output artifacts/rally-audit-candidate
```

Only copy a candidate to `docs/rally-audit-baseline.json` after reviewing objective differences and any relevant human evidence. Capture requires two identical successful repeats and refuses scenario failures. Do not refresh a baseline merely to make CI green. [Harness tests](../tests/rally-audit.test.mjs) exercise drift, lost coverage, malformed/non-finite data, failed or missing scenarios, intra-run trace divergence, and the CLI's missing-baseline exit/report behavior.

## Human review and limits

Copy [the review rubric](rally-audit-review.md) for a named reviewer to complete on a production browser build. Keep scores and evidence alongside the objective report for the same revision. Generated reports always say **Human rally-authenticity review: NOT RUN**; automation must not fill human scores or imply approval.

This suite does not complete the player stage continuously, prove sawmill figure-eight route order, validate scene collider placement or destructible barriers, run viewport input/recovery integration, measure render cadence/input latency, or assess camera, audio, HUD, physical realism, or local geography. The rival finish probe uses the rival's spline-following algorithm, not player physics. Fixed-cadence recovery probes do not prove behavior under irregular frame times. Current landing probes do not test every crest. Human review and targeted browser evidence are still needed for those claims.

The separate gameplay suite also runs ten [objective defect checks](objective-defects-validation.md): isolated cornering slip, real-scene Sawmill scoring orbits, actual roadside-rock clearance, plateau crossings/separation, signed chevron orientation and continuous player-stage completion with solid scenery. Those probes record remaining Sawmill contacts and do not certify a collision-free route, destructible barriers or human driving feel.
