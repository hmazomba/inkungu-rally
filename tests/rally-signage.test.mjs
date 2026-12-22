import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';

import {
  createRoadLineMesh,
  createStartLightTree,
  populateRallySignage,
  RALLY_START_LINE_DIST_M,
} from '../lib/rally/rallySignage.ts';
import { RallyTrack, STAGE_TOTAL_METERS } from '../lib/rally/trackSpline.ts';
import { KatbergTrack, KATBERG_TOTAL_METERS } from '../lib/rally/stages/katbergTimberRun.ts';
import { DestructibleBarrierSystem } from '../lib/rally/barriers.ts';

test('start line sits ahead of car spawn position', () => {
  assert.ok(RALLY_START_LINE_DIST_M > 12, `expected start line > 12m, got ${RALLY_START_LINE_DIST_M}`);
  assert.ok(RALLY_START_LINE_DIST_M < 20, `expected start line close to spawn, got ${RALLY_START_LINE_DIST_M}`);
});

test('start light tree flips red and green lens emissive intensities across phases', () => {
  const { group, controller } = createStartLightTree();
  // Children: [0] housing, [1..2] lamp0 front/back, [3..4] lamp1, [5..6] lamp2, [7..8] lamp3 (green)
  const lampMats = [1, 3, 5, 7].map((idx) => group.children[idx].material);

  controller.setPhase('off');
  assert.deepEqual(lampMats.map((m) => m.emissiveIntensity), [0, 0, 0, 0]);

  controller.setPhase('3');
  assert.ok(lampMats[0].emissiveIntensity > 1);
  assert.equal(lampMats[1].emissiveIntensity, 0);
  assert.equal(lampMats[2].emissiveIntensity, 0);
  assert.equal(lampMats[3].emissiveIntensity, 0);

  controller.setPhase('2');
  assert.ok(lampMats[0].emissiveIntensity > 1 && lampMats[1].emissiveIntensity > 1);
  assert.equal(lampMats[2].emissiveIntensity, 0);
  assert.equal(lampMats[3].emissiveIntensity, 0);

  controller.setPhase('1');
  assert.ok(lampMats[0].emissiveIntensity > 1 && lampMats[1].emissiveIntensity > 1 && lampMats[2].emissiveIntensity > 1);
  assert.equal(lampMats[3].emissiveIntensity, 0);

  controller.setPhase('go');
  assert.equal(lampMats[0].emissiveIntensity, 0);
  assert.equal(lampMats[1].emissiveIntensity, 0);
  assert.equal(lampMats[2].emissiveIntensity, 0);
  assert.ok(lampMats[3].emissiveIntensity > 1);
});

test('all three stages receive road lines, directional signposts, and delineators', () => {
  const cases = [
    {
      name: 'R345 Classic',
      track: new RallyTrack(),
      totalDistanceM: STAGE_TOTAL_METERS,
      splitDistancesM: [1300, 2600, 3900],
      waterDriftDistanceM: 495,
      crestDistancesM: [],
    },
    {
      name: 'Katberg R351',
      track: new KatbergTrack(false),
      totalDistanceM: KATBERG_TOTAL_METERS,
      splitDistancesM: new KatbergTrack(false).splitDistancesM,
      waterDriftDistanceM: undefined,
      crestDistancesM: new KatbergTrack(false).blindCrestDistancesM,
    },
    {
      name: 'Katberg Reverse',
      track: new KatbergTrack(true),
      totalDistanceM: KATBERG_TOTAL_METERS,
      splitDistancesM: new KatbergTrack(true).splitDistancesM,
      waterDriftDistanceM: undefined,
      crestDistancesM: new KatbergTrack(true).blindCrestDistancesM,
    },
  ];

  for (const c of cases) {
    const startLine = createRoadLineMesh(c.track, RALLY_START_LINE_DIST_M, 3.6, 'START');
    const finishLine = createRoadLineMesh(c.track, c.totalDistanceM - 12, 3.6, 'FINISH');
    assert.equal(startLine.mesh.name, 'rally-start-line');
    assert.equal(finishLine.mesh.name, 'rally-finish-line');

    const root = new THREE.Group();
    const barriers = new DestructibleBarrierSystem();
    const disposables = [];
    const res = populateRallySignage(c.track, root, barriers, disposables, {
      totalDistanceM: c.totalDistanceM,
      roadHalfWidthAt: (_d, w) => w * 0.5,
      splitDistancesM: c.splitDistancesM,
      startDistanceM: RALLY_START_LINE_DIST_M,
      finishDistanceM: c.totalDistanceM - 12,
      waterDriftDistanceM: c.waterDriftDistanceM,
      crestDistancesM: c.crestDistancesM,
      culledZonesM: [[0, 42]],
    });

    assert.ok(res.signCount >= 12, `${c.name}: expected >= 12 directional signs, got ${res.signCount}`);
    assert.ok(res.delineatorCount >= 60, `${c.name}: expected >= 60 delineators, got ${res.delineatorCount}`);
    assert.ok(root.children.length > 0, `${c.name}: signage group must be added to root`);
  }
});

test('viewport and HUD wire launch countdown and gantry start lights', () => {
  const viewport = fs.readFileSync(path.join(process.cwd(), 'components/RallyViewport.tsx'), 'utf8');
  const hud = fs.readFileSync(path.join(process.cwd(), 'components/RallyHud.tsx'), 'utf8');

  assert.match(viewport, /world\.startLights\?\.setPhase\(/);
  assert.match(viewport, /audio\.triggerCountdownBeep\(/);
  assert.match(viewport, /countdownHoldSec\s*=\s*3\.0/);
  assert.match(viewport, /countdown:\s*countdownPayload/);
  assert.match(hud, /telemetry\.countdown/);
  assert.match(hud, /GO!/);
});
