# Item 14: shallow ford redesign and dry-dust balance

Branch `hmazomba/rethink-water-rendering` from base
`143e20c139195f91e036f252560c90cdc47ef604`. This builds on the HLU-67 ford
(`docs/ford-water-validation.md`): same profile, water level, physics surface
and `WheelWaterEmitter`; the changes are rendering masks, bed readability and
dry-dust emission.

## What changed

### Water masks are independent

`RallyTrack.getLocalWater` now reports separate masks instead of one blended
footprint:

- `depth` — unchanged coverage-gated depth used by physics, surface labels
  and wheel spray (semantics preserved).
- `rawDepth` — depth before coverage gating, for rendering only.
- `coverage` — unchanged river/road footprint.
- `foam` — shoreline-locked foam (`waterFoamMask` in `lib/rally/water.ts`):
  high where the bed rises to the surface and along the coverage edge where
  the sheet meets the concrete ramps; zero in open channel and mid-ford.
- `damp` — superset of coverage extending onto the approaches and banks
  (`fordDampWeight`: full inside the ±11 stage-metre water footprint, fading
  over a further 16m). At the 158m approach and 198m exit captures coverage
  is 0 while damp is 0.41, so the road visibly darkens before the tyres get wet.

The water geometry ships `aWaterData` (depthNorm, coverage, foam) per vertex.
Final opacity is `coverage * lerp(0.34, 0.80, depthNorm)` (`waterAlphaFor`),
so the 0.12m ford shallows sit near 0.40 opacity — the bed and its seams stay
readable — while the deep channel reads as open water. The shader no longer
derives bank foam from the final alpha (`1 - smoothstep(0.15, 0.75, vColor.a)`
is gone); foam comes only from the foam mask. Flow is restrained: shader
flow time 0.30 → 0.10, texture scroll 0.06/0.08 → 0.025/0.035 per second,
bump scale 0.035 → 0.03, and the water texture base was brightened from
`#26423d` to `#3d6f66` so the sheet reads teal over the pale bed instead of
grey. No new render pass, reflection or render target is added.

### Readable bed, damp approaches, aligned shoreline

- The concrete wearing surface darkened (`0x8f9790`, roughness 0.82) and its
  vertex colour now darkens with the independent damp mask on dry approaches
  and with a submerged-concrete tint only where coverage > 0.
- Panel seams every 4 stage metres plus longitudinal edge lines
  (`ford-panel-seams`, 232 vertices) follow the exact road cross-section
  (centre offset easing to edge offset on the ramps) and sit 6mm above the
  wearing surface, so they stay visible through the shallow water and on the
  dry ramps.
- The riverbed terrain colour was lightened (`0x776c5e`, stronger submerged
  blend) so the carved channel reads through the deeper water.
- Shoreline alignment is regression-tested along the centreline: damp is a
  superset of coverage everywhere from 140–216m and is > 0.95 wherever
  coverage > 0.03.

### Dry dust: balanced, contact-valid, tuned down

The old emitter used one shared counter that restarted every frame
(`roll = emittedThisFrame % 3`). At sparse rates (about one puff per frame)
the roll always landed on 0 — the left rear wheel — so the right wheel
starved and the centre wake never appeared.

- `DryWheelDustEmitter` (in `skidAndParticles.ts`) gives the left wheel,
  right wheel and centre wake independent elapsed-time budgets. A source
  accumulates only while its own contact is valid and resets to zero when
  invalid, so nothing banks across airborne/wet/lifted/reset episodes.
  Shares: 50/50 per wheel, or 40/40/20 when the centre wake is active.
- A rear wheel is dry-valid only with whole-car grounded state **and**
  per-wheel ground contact: `|wheel.y - track.getGroundYAt(x, z)| <= 0.25m`,
  not in local water (`coverage > 0.03 && depth > 0.01` rejects), and not on
  the dry concrete ford deck. Gravel chips now spawn from the same valid
  wheel that threw the puff; skid marks are also emitted per valid wheel.
- Puff shape is tuned down (`dryDustPuffShape`): at maximum intensity the
  base puff is 0.72m → 2.09m at 0.38 peak alpha and 0.75s life, versus the
  old ≈1.5m → 4.8m at up to 0.84 alpha. Emission rate is 20 + 40·intensity
  per second (was 24 + 48·intensity), upward/backward velocities reduced,
  chip scale reduced. Water-contact spray is untouched.

## Evidence

Matched posed captures (same distances/speeds/camera as the baseline script)
on the isolated port 3014 dev server, software GL (SwiftShader). The
`after` set used `scripts/capture-ford-after.cjs`, which adds a discarded
warm-up capture so both GLB cars are loaded (the baseline `approach.png` was
taken before the player car loaded, `carLoaded: false`).

| View | Before | After |
| --- | --- | --- |
| Approach 158m, 6m/s | [before](evidence/ford-redesign/before/approach.png) | [after](evidence/ford-redesign/after/approach.png) |
| Entry 169m, 6m/s | [before](evidence/ford-redesign/before/entry.png) | [after](evidence/ford-redesign/after/entry.png) |
| Centre 178m, 24m/s | [before](evidence/ford-redesign/before/center.png) | [after](evidence/ford-redesign/after/center.png) |
| Exit 198m, 24m/s | [before](evidence/ford-redesign/before/exit.png) | [after](evidence/ford-redesign/after/exit.png) |
| Stationary 178m, 0m/s | [before](evidence/ford-redesign/before/stationary.png) | [after](evidence/ford-redesign/after/stationary.png) |
| Reverse 178m, −6m/s | [before](evidence/ford-redesign/before/reverse.png) | [after](evidence/ford-redesign/after/reverse.png) |
| Dry dust 70m, 24m/s | [before](evidence/ford-redesign/before/dust.png) | [after](evidence/ford-redesign/after/dust.png) |

Runtime data: [before](evidence/ford-redesign/before/runtime.json) /
[after](evidence/ford-redesign/after/runtime.json) (after captures report
`carLoaded: true` for every view and zero page errors).

Observed in the after set: the ford bed reads as dark teal-green water over
seamed concrete panels instead of the previous uniform pale-grey sheet; the
approach/exit ramps darken with the damp mask before the water edge; wheel
spray in the ford is unchanged in character; and at 70m the previous
opaque orange dust wall behind the car is gone, leaving a translucent trail
and small chips at the rear wheels. The long pale streak in the dust view is
present in both before and after captures (pre-existing speed-trail
artefact of the posed capture, unrelated to these changes).

## Checks

- `node --test tests/ford-water.test.mjs`: 15/15 — the 13 existing ford
  checks (geometry facing, slab alignment, all-car crossings at
  30/60/120Hz, rival, spray counts at every cadence including
  dry/lifted/airborne/stationary rejection, moving-contact sweep, water
  drag, dry-concrete dust rejection) plus 2 new tests covering independent
  masks/damp/seams and dry-dust balance, sparse-rate and cadence equality,
  no-banking, reset, single-wheel, lifted/airborne/stationary/wet
  rejection with spray preserved, and puff tuning bounds.
- `node --test tests/gameplay.test.mjs tests/objective-defects.test.mjs tests/ford-water.test.mjs`: 31/31.
- `node --test tests/rally-audit.test.mjs`: 6/6.
- `tsc --noEmit --incremental false`: pass.
- ESLint on changed files (`water.ts`, `trackSpline.ts`, `worldBuilder.ts`,
  `skidAndParticles.ts`, `materials.ts`, `ford-water.test.mjs`): pass.
- `git diff --check`: pass.
- Production build (`next build`): **failed in `next/font/google`**
  (`app/layout.tsx`, untouched by this change) with
  `TypeError: Cannot read properties of null (reading '1')` in the Google
  Fonts loader — the build-time font fetch cannot complete in this sandbox.
  The same code compiles and runs under `next dev` (all captures above),
  and TypeScript/ESLint pass; the build failure is pre-existing environment
  behaviour, not introduced here. It should be re-run in CI.

## Remaining limitations

- Captures are staged poses (real scene/cars/FX advanced 12 × 1/60s from a
  fixed camera), not recorded drives; the menu HUD overlay is present in
  both before and after sets. Software-GL render timings in `runtime.json`
  are not a frame-rate certification, and draw-call/triangle counts differ
  between sessions because car load state differs — there is no controlled
  performance baseline. Structurally the change adds one seam mesh, one
  vertex attribute and two ground probes per rear wheel per frame, and no
  render passes.
- Foam is subtle at the capture grazing angles; it is strongest at the
  banks/edges and may read better in motion than in stills.
- `getGroundYAt` is a physics-consistent ground probe, not a raycast; on
  very steep side slopes the 0.25m per-wheel tolerance can suppress dust
  from the uphill wheel, which is the intended valid-contact behaviour.
- Real human driving feel, mobile GPUs and 30/60/120Hz physical displays
  remain untested, as in the HLU-67 report. This change inherits the
  HLU-67 limits (rival is kinematic; whole-stage collision is not certified
  here). Port 3000 was never used; all captures used the isolated port 3014.
