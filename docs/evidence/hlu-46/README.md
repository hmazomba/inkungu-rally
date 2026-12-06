# HLU-46 NVIDIA obstacle impact check

Date: 2026-12-06

## Test setup

- Repository: `hmazomba/inkungu-rally`, tested from `origin/main` at `7a8796d`.
- Browser: Microsoft Edge 158, 1358 × 635 CSS-pixel viewport, device scale factor 1.
- WebGL renderer: NVIDIA GeForce GTX 1070 Ti through ANGLE / Direct3D 11.
- Car: Subaru BRZ; stage: Alice to Hogsback, 5,200 m.
- Local server: `http://localhost:3017`.
- One requestAnimationFrame sample measured 91 frames over 1,505 ms (59.8 FPS). This is a spot sample, not a performance benchmark.

## Findings

### Guardrail: visible impact response

The approach frame shows the BRZ on the clay road next to an intact guardrail section at about 320 m. After a brief right-steer and throttle input, the adjacent section is broken with its rail and cone displaced beside the car at about 335 m. The post-impact frame shows 8 km/h and no off-track warning. The before/after change is clear visual evidence of a direct guardrail response; the game exposes no impact-event counter in the HUD, so attribution is based on the controlled input and the changed barrier state.

![Guardrail before the approach](guardrail-before.png)

![Broken guardrail and displaced debris after the approach](guardrail-after.png)

### Building: approach inconclusive

From the start area, a right-steer and throttle approach reached the roadside house yard. The captured frame shows 2 km/h and `OFF TRACK — RESET IN 1.2s`; the car is beside yard props, and the image does not establish contact with the house collider. Recovery completed before a building impact could be confirmed.

![Roadside house approach; collision is not confirmed](building-approach-inconclusive.png)

### Rock: approach inconclusive

A separate roadside-rock approach ended at 4 km/h with the off-track countdown active and a rock cluster near the car. The image does not prove collider contact, so this is not counted as a verified rock impact.

![Rock-side approach; collision is not confirmed](rock-approach-inconclusive.png)

## Acceptance status

- Guardrail collision response: visually confirmed by intact/broken before-and-after frames, with no off-track warning in the after frame.
- Static rock and building collision response: unverified; the approaches were confounded by the off-track recovery countdown.
- Tree collision response: not tested in this pass.
- Browser rendering sample: 59.8 FPS on this NVIDIA setup; no sustained performance claim is made.

HLU-46 remains open for the required static tree, rock, and building checks and broader all-car/terrain coverage. No game source code was changed during this playtest.
