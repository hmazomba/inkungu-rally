import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const PROTOCOL = 'inkungu-rally-audit-v1';
export const LIMITS = [
  'Headless simulation only; no browser input, rendering, camera, audio, HUD, or frame-time certification.',
  'Opening replay and independent sector fixtures, not a continuous full-stage completion or route-order check.',
  'Driving fixtures omit scenery; collision probes use synthetic circle and rotated-box colliders only.',
  'Recovery probes call the real recovery system at fixed cadences, not the viewport reset integration.',
  'No physical telemetry or reference rally car data; baseline agreement does not establish rally authenticity.',
];
const neutral = { throttle: 0, brake: 0, steer: 0, handbrake: false };

export function runScenarios(sim) {
  const { THREE, RallyTrack, CAR_SPECS, FIXED_DT, STAGE_TOTAL_METERS,
    createInitialCarState, stepCarPhysics120Hz, OffRoadRecoverySystem, StaticObstacleGrid } = sim;
  assert.equal(FIXED_DT, 1 / 120, 'Audit protocol requires a 120Hz physics step');
  const track = new RallyTrack();
  const results = [];
  function scenario(id, description, run) {
    // An unexpected exception becomes a failed result; later probes still produce evidence.
    try {
      const result = run();
      results.push({ id, description, status: 'pass', ...result });
    } catch (error) {
      results.push({ id, description, status: 'fail', error: error.message, metrics: {} });
    }
  }
  function place(distanceM, speedMs = 0, lateralM = 0) {
    const state = createInitialCarState(track);
    const sample = track.getSampleAtDistance(distanceM);
    state.pos.copy(sample.position).addScaledVector(sample.right, lateralM);
    state.pos.y += 0.112;
    state.prevPos.copy(state.pos);
    state.yaw = state.prevYaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
    state.vel.set(-Math.sin(state.yaw) * speedMs, 0, -Math.cos(state.yaw) * speedMs);
    state.speedMs = speedMs;
    state.distanceM = distanceM;
    state.trackHintIdx = Math.round(sample.t * (track.samples.length - 1));
    state.surface = sample.surface;
    state.zone = sample.zone;
    return state;
  }
  function checkState(state) {
    for (const [key, value] of Object.entries(state)) {
      if (typeof value === 'number') assert.ok(Number.isFinite(value), `non-finite ${key}`);
      if (value?.isVector3) assert.ok(value.toArray().every(Number.isFinite), `non-finite ${key}`);
    }
    assert.ok(state.speedMs >= 0 && state.speedMs < 100, 'unbounded speed');
    assert.ok(state.gear >= 1 && state.gear <= 5, 'invalid gear');
    assert.ok(state.slipFactor >= 0 && state.slipFactor <= 1, 'invalid slip');
    assert.ok(state.pos.distanceTo(state.prevPos) < 2, 'physics position discontinuity');
  }
  // Same documented controller as the existing opening-sector regression, without resets.
  function driver(state) {
    const projection = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
    const target = track.getSampleAtDistance(projection.sample.distance +
      Math.max(10, state.speedMs * 0.8) * STAGE_TOTAL_METERS / track.totalWorldLength);
    const targetYaw = Math.atan2(-(target.position.x - state.pos.x), -(target.position.z - state.pos.z));
    const delta = Math.atan2(Math.sin(targetYaw - state.yaw), Math.cos(targetYaw - state.yaw));
    const targetSpeed = Math.min(28, Math.sqrt(4 / Math.max(0.005, target.curvature)));
    return { throttle: state.speedMs < targetSpeed ? 1 : 0,
      brake: state.speedMs > targetSpeed + 1 ? 0.35 : 0,
      steer: THREE.MathUtils.clamp(-delta * 1.7, -1, 1), handbrake: false };
  }
  function drive(spec, startM, seconds) {
    const state = startM === 12 ? createInitialCarState(track) : place(startM);
    const frames = Math.round(seconds / FIXED_DT);
    const hash = createHash('sha256');
    let maxKmh = 0, sumKmh = 0, offRoadFrames = 0, maxLateralM = 0, airborneFrames = 0;
    const surfaces = new Set(), zones = new Set();
    for (let frame = 0; frame < frames; frame++) {
      const inputs = driver(state);
      stepCarPhysics120Hz(state, inputs, track, FIXED_DT, spec);
      checkState(state);
      const kmh = state.speedMs * 3.6;
      maxKmh = Math.max(maxKmh, kmh);
      sumKmh += kmh;
      offRoadFrames += Number(state.isOffRoad);
      airborneFrames += Number(!state.isGrounded);
      maxLateralM = Math.max(maxLateralM,
        Math.abs(track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx).lateral));
      surfaces.add(state.surface);
      zones.add(state.zone);
      // Hash every physics tick, including inputs and all state, to catch intra-run divergence.
      hash.update(JSON.stringify([inputs, state]));
    }
    assert.ok(state.distanceM > startM + 5, 'driver made no forward progress');
    assert.ok(maxKmh <= spec.topSpeedKmh * 1.25, 'unexpected overspeed');
    if (startM === 12) assert.equal(offRoadFrames, 0, 'opening driver left the road');
    return { metrics: { progressM: state.distanceM - startM, maxKmh, meanKmh: sumKmh / frames,
      offRoadFrames, airborneFrames, maxLateralM },
    evidence: { startM, seconds, frames, surfaces: [...surfaces].sort(), zones: [...zones].sort(),
      traceSha256: hash.digest('hex'), resets: 0, sceneryColliders: false } };
  }
  function pulse(spec, distanceM, speedMs, inputs, seconds) {
    const state = place(distanceM, speedMs);
    const initialYaw = state.yaw;
    let peakSlip = 0;
    for (let frame = 0; frame < Math.round(seconds / FIXED_DT); frame++) {
      stepCarPhysics120Hz(state, { ...neutral, ...inputs }, track, FIXED_DT, spec);
      checkState(state);
      peakSlip = Math.max(peakSlip, state.slipFactor);
    }
    return { speedMs: Math.hypot(state.vel.x, state.vel.z), yawDelta: state.yaw - initialYaw, peakSlip };
  }
  for (const spec of Object.values(CAR_SPECS)) {
    for (const [label, startM, seconds, zone] of [
      ['opening', 12, 60, 'drift'], ['sawmill', 1100, 8, 'sawmill'],
      ['forest', 1420, 15, 'forest'], ['plateau', 2350, 15, 'plateau'],
      ['upper-stone', 4490, 10, 'plateau'], ['summit', 4860, 10, 'plateau'],
    ]) {
      scenario(`${spec.id}/drive/${label}`, `Spline driver from ${startM}m for ${seconds}s`, () => {
        const result = drive(spec, startM, seconds);
        assert.ok(result.evidence.zones.includes(zone), `fixture did not visit ${zone}`);
        return result;
      });
    }
    scenario(`${spec.id}/controls`, 'Throttle, brake, reverse, steering and handbrake responses', () => {
      const coast = pulse(spec, 50, 20, {}, 0.8);
      const brake = pulse(spec, 50, 20, { brake: 1 }, 0.8);
      const accelerate = pulse(spec, 50, 0, { throttle: 1 }, 2);
      const reverse = pulse(spec, 50, 0, { brake: 1 }, 1);
      const left = pulse(spec, 500, 12, { steer: -0.5 }, 0.75);
      const right = pulse(spec, 500, 12, { steer: 0.5 }, 0.75);
      const handbrake = pulse(spec, 500, 12, { steer: 0.5, handbrake: true }, 0.75);
      assert.ok(accelerate.speedMs > 8, 'throttle failed to accelerate');
      assert.ok(brake.speedMs < coast.speedMs * 0.65, 'brake failed to slow car');
      assert.ok(reverse.speedMs > 2, 'reverse failed to move car');
      // Verify reverse direction, not merely speed magnitude.
      const reverseState = place(50);
      stepCarPhysics120Hz(reverseState, { ...neutral, brake: 1 }, track, FIXED_DT, spec);
      assert.ok(reverseState.vel.dot(track.getSampleAtDistance(50).tangent) < 0, 'reverse went forward');
      assert.ok(left.yawDelta > 0.1 && right.yawDelta < -0.1, 'steering direction or response changed');
      assert.ok(handbrake.speedMs < right.speedMs && handbrake.peakSlip > right.peakSlip,
        'handbrake should lose speed and increase slip');
      return { metrics: { accelerateKmh: accelerate.speedMs * 3.6, coastKmh: coast.speedMs * 3.6,
        brakeKmh: brake.speedMs * 3.6, reverseKmh: reverse.speedMs * 3.6,
        leftYawRad: left.yawDelta, rightYawRad: right.yawDelta,
        handbrakeKmh: handbrake.speedMs * 3.6, handbrakePeakSlip: handbrake.peakSlip } };
    });
    scenario(`${spec.id}/surfaces`, 'Real surface coasting fixtures at 75, 175, 1450 and 1810m', () => {
      const metrics = {};
      for (const [surface, distanceM] of [
        ['dry_clay', 75], ['water_drift', 175], ['pine_needles', 1450], ['mossy_stone', 1810],
      ]) {
        assert.equal(track.getSampleAtDistance(distanceM).surface, surface, 'surface fixture moved');
        const response = pulse(spec, distanceM, 12, {}, 0.5);
        assert.ok(response.speedMs > 0 && response.speedMs < 12, `${surface}: coast failed to slow`);
        metrics[`${surface}EndKmh`] = response.speedMs * 3.6;
      }
      return { metrics };
    });
    scenario(`${spec.id}/offroad-drag`, 'Compare clay road and 8m shoulder coasting for 0.5s', () => {
      const road = place(75, 12), shoulder = place(75, 12, 8);
      for (let frame = 0; frame < 60; frame++) {
        for (const state of [road, shoulder]) {
          stepCarPhysics120Hz(state, neutral, track, FIXED_DT, spec);
          checkState(state);
        }
      }
      assert.ok(shoulder.isOffRoad && !road.isOffRoad, 'off-road classification failed');
      const roadKmh = Math.hypot(road.vel.x, road.vel.z) * 3.6;
      const shoulderKmh = Math.hypot(shoulder.vel.x, shoulder.vel.z) * 3.6;
      assert.ok(shoulderKmh < roadKmh * 0.9, 'off-road drag should slow the car more');
      return { metrics: { roadKmh, shoulderKmh } };
    });
    scenario(`${spec.id}/landing`, 'Drop the physics root 2m above the road and let suspension settle', () => {
      const state = place(75);
      state.pos.y += 2;
      state.isGrounded = false;
      let airborneFrames = 0;
      for (let frame = 0; frame < 240; frame++) {
        stepCarPhysics120Hz(state, neutral, track, FIXED_DT, spec);
        checkState(state);
        airborneFrames += Number(!state.isGrounded);
        assert.ok(state.chassisBounceY >= -0.09 && state.chassisBounceY <= 0.04, 'unbounded suspension');
      }
      assert.ok(airborneFrames > 0 && state.isGrounded, 'car did not land');
      assert.equal(state.verticalVelocity, 0, 'landing retained downward velocity');
      assert.ok(Math.abs(state.chassisBounceY) < 0.001, 'suspension did not settle');
      return { metrics: { airborneFrames, settledBounceM: state.chassisBounceY } };
    });
  }

  for (const hz of [30, 60, 120]) {
    scenario(`recovery/${hz}hz`, 'Countdown, re-entry, manual reset, cliff drop and prolonged airtime', () => {
      const sample = track.getSampleAtDistance(500);
      const nearest = { position: sample.position, tangent: sample.tangent, right: sample.right,
        halfWidth: sample.width / 2, distanceAlongTrack: 500, inSawmillArena: false };
      const up = new THREE.Vector3(0, 1, 0);
      const outside = () => place(500, 10, 12);
      const recovery = new OffRoadRecoverySystem();
      let state = outside(), hud, result;
      const update = (grounded = true, manual = false) => recovery.update(1 / hz, state.pos, state.vel,
        grounded, up, nearest, manual, (value) => { hud = value; });
      let ticks = 0;
      do { result = update(); ticks++; } while (!result.didReset && ticks < hz * 5);
      assert.ok(result.didReset && hud.reason === 'off_track', 'countdown did not reset');
      assert.ok(ticks / hz >= 4 - 1e-9 && ticks / hz <= 4 + 1 / hz + 1e-9, 'countdown timing changed');
      assert.equal(state.vel.length(), 0, 'recovery retained velocity');
      assert.ok(state.pos.distanceTo(sample.position.clone().add(up.clone().multiplyScalar(0.15))) < 1e-9);
      assert.ok(Math.abs(result.respawnYaw - Math.atan2(-sample.tangent.x, -sample.tangent.z)) < 1e-12);
      state = outside();
      for (let i = 0; i < hz * 2; i++) assert.equal(update().didReset, false);
      state.pos.copy(sample.position);
      assert.equal(update().isOffRoad, false);
      state = outside();
      for (let i = 0; i < hz * 2; i++) assert.equal(update().didReset, false, 're-entry did not clear timer');
      assert.ok(hud.secondsRemaining >= 1.99 && hud.secondsRemaining <= 2.01);
      assert.equal(update(true, true).didReset, true, 'manual reset failed');
      state = outside();
      state.pos.y = sample.position.y - 7;
      assert.equal(update().didReset, true, 'cliff drop failed');
      assert.equal(hud.reason, 'cliff_drop');
      state = place(500);
      state.pos.y += 2;
      let airTicks = 0;
      do { result = update(false); airTicks++; } while (!result.didReset && airTicks < hz * 3);
      assert.ok(result.didReset && hud.reason === 'cliff_drop', 'airtime recovery failed');
      assert.ok(airTicks / hz >= 1.8 - 1e-9 && airTicks / hz <= 1.8 + 1 / hz + 1e-9);
      // Sawmill arena is exempt from the off-road timer.
      const arenaRecovery = new OffRoadRecoverySystem();
      state = outside();
      for (let i = 0; i < hz * 5; i++) {
        assert.equal(arenaRecovery.update(1 / hz, state.pos, state.vel, true, up,
          { ...nearest, inSawmillArena: true }, false).didReset, false);
      }
      return { metrics: { countdownSeconds: ticks / hz, airborneSeconds: airTicks / hz } };
    });
  }
  for (const kind of ['circle', 'obb']) {
    scenario(`collision/${kind}`, 'Synthetic broad-phase contact removes inward velocity without adding energy', () => {
      const obstacle = kind === 'circle' ? { kind, x: 20, z: 0, radius: 1 }
        : { kind, x: 20, z: 0, halfW: 1, halfD: 2, cosR: Math.SQRT1_2, sinR: Math.SQRT1_2 };
      const grid = new StaticObstacleGrid([obstacle]);
      const pos = new THREE.Vector3(18.7, 0, 0), velocity = new THREE.Vector3(12, 0, 0);
      const initialEnergy = velocity.lengthSq();
      const impactMs = grid.resolve(pos, velocity, 0, -1);
      assert.ok(impactMs > 0 && velocity.lengthSq() < initialEnergy, 'collision did not dissipate energy');
      const settledPos = pos.clone();
      grid.resolve(pos, velocity, 0, -1);
      assert.ok(pos.distanceTo(settledPos) < 1e-6, 'collision left unresolved penetration');
      const farPos = new THREE.Vector3(-200, 0, -200), farVel = new THREE.Vector3(12, 0, 0);
      assert.equal(grid.resolve(farPos, farVel, 0, -1), 0, 'remote obstacle hit car');
      assert.equal(farVel.x, 12);
      return { metrics: { impactMs, endSpeedMs: velocity.length(), correctionM: pos.distanceTo(new THREE.Vector3(18.7, 0, 0)) } };
    });
  }
  scenario('collision/physics-integration', 'Real physics step reports contact with a synthetic obstacle', () => {
    const state = place(75, 12);
    const center = state.pos.clone().addScaledVector(track.getSampleAtDistance(75).tangent, 2);
    const grid = new StaticObstacleGrid([{ kind: 'circle', x: center.x, z: center.z, radius: 1 }]);
    let impacts = 0, maxImpactMs = 0;
    stepCarPhysics120Hz(state, neutral, track, FIXED_DT, CAR_SPECS.brz, 0.31, grid, (speed) => {
      impacts++;
      maxImpactMs = Math.max(maxImpactMs, speed);
    });
    assert.ok(impacts > 0 && maxImpactMs > 0 && state.impactShake > 0, 'physics missed collision callback');
    assert.ok(state.vel.length() < 12, 'contact did not slow physics root');
    return { metrics: { impacts, maxImpactMs, endSpeedMs: state.vel.length() } };
  });
  scenario('rival/stage', 'Rival reaches the finish with bounded acceleration and no player-distance rubber band', () => {
    const ahead = sim.createInitialRivalState(track), behind = sim.createInitialRivalState(track);
    let frames = 0, maxSpeedMs = 0;
    while (ahead.distanceM < STAGE_TOTAL_METERS && frames < 120 * 600) {
      const previousDistance = ahead.distanceM, previousSpeed = ahead.speedMs;
      sim.stepRivalAI(ahead, STAGE_TOTAL_METERS, track, FIXED_DT);
      sim.stepRivalAI(behind, 0, track, FIXED_DT);
      assert.deepEqual(ahead, behind, 'rival depends on player distance');
      assert.ok(ahead.distanceM >= previousDistance, 'rival progress went backwards');
      assert.ok(Math.abs(ahead.speedMs - previousSpeed) <= 11 * FIXED_DT + 1e-9, 'rival speed jumped');
      assert.ok(ahead.pos.toArray().every(Number.isFinite), 'non-finite rival position');
      maxSpeedMs = Math.max(maxSpeedMs, ahead.speedMs);
      frames++;
    }
    assert.equal(ahead.distanceM, STAGE_TOTAL_METERS, 'rival did not finish in 600s');
    assert.ok(maxSpeedMs <= 28, 'rival exceeded speed cap');
    sim.stepRivalAI(ahead, 0, track, FIXED_DT);
    assert.equal(ahead.speedMs, 0, 'rival did not stop at finish');
    return { metrics: { finishSeconds: frames * FIXED_DT, maxSpeedMs } };
  });
  return results;
}
