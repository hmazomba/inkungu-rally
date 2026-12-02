# Inkungu Rally human review rubric

Status: **NOT RUN**. This file is a reusable blank review form, not a scored assessment of the current build. Objective baseline agreement and human acceptance are separate results.

## Session record

- Reviewer and date:
- Commit / dirty status / PR:
- Objective report artifact and result:
- Production build command / URL:
- OS, browser/version, GPU and hardware/software WebGL:
- Display resolution/refresh, measured frame rate and input device:
- Audio device/volume and co-driver mute setting:
- Experience with rally games/driving; any reference title or real footage used (link, time range, and exact behavior compared):
- Runs completed, cars/cameras, times, reset/respawn count, route coverage and evidence links:

Use the same build, equipment, camera, route, and input method for baseline/candidate comparisons. Record different conditions instead of treating them as equivalent. If software WebGL skips an effect, record it as unreviewed on that path. Do not infer real-world vehicle or geographic accuracy from a model name, place name, screenshot, or passing numeric replay.

## Driving protocol

1. Run `npm run build` and `npm start`; load the stage fresh. Record the commit, objective report, browser conditions, and any console/shader errors. Select the BRZ and start the stage.
2. Use W/S or arrows for throttle/brake/reverse, A/D or arrows to steer, Space for handbrake, C for cameras, Esc/P for pause, and R for track recovery. The HUD reset button and “Restart From Alice” restart the stage; log these separately from track recovery.
3. On the valley opening, test gradual turn-in, release-to-center, braking from a recorded HUD speed, brake release, lift-off, and a handbrake entry. Repeat the same maneuvers for Alfa 155 and Hoonicorn; note meaningful differences without requiring a predetermined winner. Avoid using reset to hide loss of control.
4. Complete at least one continuous player stage attempt per car, recording failures as well as finishes. Record the river drift, uphill switchbacks, sawmill loops and exit, forest transition, mossy-stone sectors, plateau ridges, and finish. Record progress-meter/time markers and visible route ambiguity. The headless suite does not establish continuous completion.
5. Deliberately leave the road on a safe shoulder, return before the countdown expires, remain outside until recovery, use R, and observe a cliff/airtime recovery where reachable. After each, check heading, momentum, camera, trails, timer and HUD. Check the sawmill exemption without assuming that shortcuts constitute route completion.
6. At low and high reachable speeds, cycle elevated/chase/auto cameras; observe pace-note timing and direction, road-edge visibility, dust, blur, ribbons, engine/tire/impact cues, and co-driver intelligibility. Pause/resume and restart with controls released and held; check for stuck input or carried-over effects.
7. Test a road-edge contact and sawmill scenery contact at recorded speeds. Repeat suspect cases once. Record whether the result is reproducible and whether collision geometry matches the visible object. Record frame-time/input-response issues in normal play and under a stated lower frame-rate condition if available.

Attach clips with timestamps for dynamic claims (steering, drift recovery, pace-note lead time, impacts, camera transitions). Screenshots can support static readability/art observations. State which scenes, cars and devices were not reviewed.

## Scoring anchors

Use **NR** for unreviewed or insufficient evidence, **0** for broken/contradictory behavior, **1** for a major recurring weakness, **2** for usable but inconsistent behavior, **3** for coherent and predictable behavior across the stated runs, and **4** for convincing behavior supported by repeated evidence and an explicit comparison/reference where appropriate. A high score describes the observed game experience; a real-world accuracy claim also needs reference evidence. Every score needs a timestamp or reproducible observation.

| Dimension | What the reviewer must observe | Score (NR/0–4) | Car / sector / time / evidence and rationale |
| --- | --- | --- | --- |
| Steering and weight response | Predictable turn-in, countersteer, centering and response to braking/lift-off; no inexplicable snaps; chassis cues agree with motion | NR | |
| Grip, drift and surface reading | Slides begin and recover legibly; clay/water/pine/stone transitions affect decisions; slide assist does not conceal loss of grip | NR | |
| Braking and acceleration | Recorded-speed braking is controllable; uphill acceleration and gearing feel coherent; reverse/handbrake behavior is understandable | NR | |
| Vehicle character | Repeatable differences among RWD/AWD selections across the same maneuvers; visual model, sounds and handling cues support the intended character | NR | |
| Rally rhythm and route | Linked corners, crests, narrow edges and elevation produce a readable stage; sawmill challenge and route order are clear; progression/finish are earned | NR | |
| Pace notes and navigation | Call direction/severity/lead time help on the actual corner; audio and HUD agree; calls remain useful at each car's reachable pace | NR | |
| Risk, impacts and recovery | Visible edges/objects match contact; leaving the road has clear consequences; recovery is fair and resets momentum/camera/effects consistently | NR | |
| Speed, camera and visibility | Reachable pace reads clearly; blur/dust/fog/ribbons preserve road/apex/HUD visibility; camera stays stable through crests, slides and recovery | NR | |
| Sound and feedback | Engine, tire, surface, co-driver and impact cues communicate state with workable balance and mute controls | NR | |
| Stage identity and authenticity | Valley, switchbacks, sawmill, forest and plateau have coherent material/vegetation/weather/road cues; distinguish authored atmosphere from reference-verified local accuracy | NR | |
| Rival and competition | Rival movement, corner pacing and gap changes look coherent, avoid distracting snaps, and do not undermine the stage challenge | NR | |
| Input and continuity | No stuck controls across pause/restart/focus changes; response remains usable at recorded frame rates; continuous attempts and finish flow work | NR | |

## Decision

- Human result: **NOT RUN** / ACCEPT / REVISE / BLOCKED BY MISSING EVIDENCE
- Objective result and revision match:
- Blocking observations (each with reproduction and evidence):
- Improvements to consider separately from blockers:
- Unreviewed dimensions / devices / sectors:
- Comparison with previous reviewed revision (better / unchanged / worse, with evidence):
- Reviewer/date and acceptance rationale:

Accept only when every dimension has evidence and scores at least 3 on the declared target setup, with continuous attempts and route coverage recorded for all cars and no blocker. Any crash, stuck control, unfinishable route, wrong-route finish, invalid reset, misleading collision, or persistent loss of road readability is a blocker regardless of other scores. Do not average away failures; **NR** cannot count as a pass. Record a limited review as missing evidence and identify what remains. Proposed gameplay changes belong in separate work.
