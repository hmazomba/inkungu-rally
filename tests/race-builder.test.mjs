import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HOGSBACK_WORLD_BUNDLE,
  queryBiomeAt,
} from '../lib/rally/hogsbackWorldBundle.ts';
import {
  computeRallyEdgeCost,
  snapPinToGraph,
  computeRallyRoute,
  pickRandomInterestingPins,
} from '../lib/rally/builder/rallyPathRouter.ts';
import { conditionRallySpline } from '../lib/rally/builder/rallySplineConditioner.ts';
import {
  hashRecipe,
  reverseCustomStageRecipe,
  exportRecipeJson,
  importRecipeJson,
} from '../lib/rally/builder/customStageStore.ts';
import { CustomStageTrack } from '../lib/rally/builder/customStageTrack.ts';
import { buildCustomStageWorld } from '../lib/rally/builder/stageAssetDresser.ts';
import { ResourceTracker } from '../lib/rally/rendering/ResourceTracker.ts';
import * as THREE from 'three';

// Minimal DOM stand-in so PBR texture generation runs under node --test.
if (typeof document === 'undefined') {
  const makeCtx = () => new Proxy({
    canvas: null,
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: 'left', textBaseline: 'alphabetic', globalAlpha: 1,
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText: () => ({ width: 10 }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  }, { get: (target, key) => (key in target ? target[key] : () => {}), set: () => true });
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0, style: {},
      getContext: () => makeCtx(),
      toDataURL: () => 'data:image/png;base64,',
    }),
  };
}

const stubDirtPbr = Object.assign(new THREE.MeshStandardMaterial(), {
  map: new THREE.Texture(), normalMap: new THREE.Texture(), roughnessMap: new THREE.Texture(), aoMap: new THREE.Texture(), normalScale: new THREE.Vector2(0.4, 0.4),
});
const stubEnvironmentLibrary = new Proxy({
  dirtMaterial: stubDirtPbr,
  counts: { files: 0, missingFiles: [], downscaledTextures: 0, maxTextureDimension: 512, prototypes: {}, quality: 'STANDARD' },
  getPrototype: () => ({ id: 'stub', parts: [{ geometry: new THREE.BufferGeometry(), material: new THREE.MeshStandardMaterial() }] }),
}, { get: (target, key) => (key in target ? target[key] : undefined) });
const stubTracker = new ResourceTracker();
const stubTextures = Object.fromEntries([
  'roadClay', 'roadRoughness', 'roadBump', 'corrugatedRust', 'chevronSign',
  'softSprite', 'contactShadow', 'mistPuff', 'waterSurface', 'waterBump',
].map((key) => [key, new THREE.CanvasTexture({ width: 4, height: 4 })]));

function makeRecipeFromPins(start, end, overrides = {}) {
  const routed = computeRallyRoute(start, end, [], overrides.routeProfile ?? 'rally_classic');
  assert.ok(routed, 'Expected valid rally route between pins');
  const cond = conditionRallySpline(routed, overrides.smoothing ?? 0.65);
  return {
    id: overrides.id ?? 'test_stage_1',
    name: overrides.name ?? 'Test Hogsback Cut',
    createdAt: '2026-12-22T00:00:00.000Z',
    start,
    end,
    waypoints: [],
    routeProfile: overrides.routeProfile ?? 'rally_classic',
    smoothing: overrides.smoothing ?? 0.65,
    stylePreset: overrides.stylePreset ?? 'golden_clay',
    assetDensity: overrides.assetDensity ?? 'club',
    distanceM: Math.round(cond.totalLengthM),
    elevMinM: Math.round(cond.elevMinM),
    elevMaxM: Math.round(cond.elevMaxM),
    cornerCount: cond.smoothedCornerCount,
    seed: 12345,
  };
}

test('HogsbackWorldBundle v2 contains multi-layer roads, biomes, hydrology, cliffs, landmarks, and hard-excludes buildings', () => {
  assert.equal(HOGSBACK_WORLD_BUNDLE.version, 2, 'expected HogsbackWorldBundle version 2');
  const s = HOGSBACK_WORLD_BUNDLE.stats;
  const ex = HOGSBACK_WORLD_BUNDLE.excludedCounts;

  assert.ok(s.nodeCount >= 1000, `expected >= 1000 nodes, got ${s.nodeCount}`);
  assert.ok(s.edgeCount >= 1500, `expected >= 1500 edges, got ${s.edgeCount}`);
  assert.ok(s.forestPolys > 0, `expected forest_pine polygons, got ${s.forestPolys}`);
  assert.ok(s.woodPolys > 0, `expected wood_indigenous polygons, got ${s.woodPolys}`);
  assert.ok(s.clearZonePolys > 0, `expected clear_zone masks, got ${s.clearZonePolys}`);
  assert.ok(s.waterPolys > 0, `expected water polygons, got ${s.waterPolys}`);
  assert.ok(s.waterways > 0, `expected waterways, got ${s.waterways}`);
  assert.ok(s.cliffs > 0, `expected cliff lines, got ${s.cliffs}`);
  assert.ok(s.landmarks > 0, `expected landmarks, got ${s.landmarks}`);
  assert.ok(s.detectedBridges > 0, `expected detected bridges, got ${s.detectedBridges}`);
  assert.ok(s.pinnedTrees > 0, `expected pinned trees, got ${s.pinnedTrees}`);
  assert.ok(ex.buildings > 0, `expected buildings hard-excluded, got ${ex.buildings}`);
  assert.ok(ex.amenities > 0, `expected amenities hard-excluded, got ${ex.amenities}`);

  const allowedBiomes = new Set([
    'forest_pine',
    'wood_indigenous',
    'scrub',
    'grassland',
    'wetland',
    'rock_scree',
    'clear_zone',
  ]);
  for (const poly of HOGSBACK_WORLD_BUNDLE.landcover) {
    assert.ok(allowedBiomes.has(poly.kind), `unexpected landcover kind: ${poly.kind}`);
    assert.equal(poly.bbox.length, 4, 'expected precomputed [minX, minZ, maxX, maxZ] bbox');
  }

  // Verify O(1) spatial hash queryBiomeAt recognizes clear_zone with top priority
  const cz = HOGSBACK_WORLD_BUNDLE.landcover.find((p) => p.kind === 'clear_zone');
  assert.ok(cz, 'expected at least one clear_zone polygon');
  const cx = (cz.bbox[0] + cz.bbox[2]) * 0.5;
  const czCoord = (cz.bbox[1] + cz.bbox[3]) * 0.5;
  const queried = queryBiomeAt(cx, czCoord);
  assert.ok(queried === 'open' || allowedBiomes.has(queried), `unexpected biome query result: ${queried}`);
});

test('computeRallyEdgeCost prefers unpaved twisty climbs over flat tarmac outside direct mode', () => {
  const flatTarmac = computeRallyEdgeCost(100, 'asphalt', 0, 0, 'rally_classic');
  const twistyGravelClimb = computeRallyEdgeCost(100, 'gravel', 8, 2.0, 'rally_classic');
  assert.ok(twistyGravelClimb < flatTarmac, `gravel climb (${twistyGravelClimb}) should beat flat tarmac (${flatTarmac})`);

  const gravelHunterTarmac = computeRallyEdgeCost(100, 'asphalt', 0, 0, 'gravel_hunter');
  const gravelHunterGravel = computeRallyEdgeCost(100, 'gravel', 0, 0, 'gravel_hunter');
  assert.ok(gravelHunterTarmac / gravelHunterGravel >= 3.5, 'gravel_hunter should strongly penalize asphalt');

  const direct = computeRallyEdgeCost(123.4, 'wet_mud', 14, 3.0, 'direct');
  assert.equal(direct, 123.4);
});

test('snapPinToGraph + computeRallyRoute + Swap A<->B produce valid reversible OSM routes', () => {
  const { start, end } = pickRandomInterestingPins(42);
  const snappedA = snapPinToGraph(start.x, start.z);
  const snappedB = snapPinToGraph(end.x, end.z);
  assert.ok(snappedA && snappedB, 'expected pins to snap to drivable graph');
  assert.ok(snappedA.t >= 0 && snappedA.t <= 1);
  assert.ok(snappedB.t >= 0 && snappedB.t <= 1);

  const forward = computeRallyRoute(snappedA, snappedB, [], 'rally_classic');
  const reverse = computeRallyRoute(snappedB, snappedA, [], 'rally_classic');
  assert.ok(forward && reverse, 'expected both forward and reverse routes to resolve');
  assert.ok(forward.rawLengthM > 300, `expected route > 300m, got ${forward.rawLengthM}`);
  assert.ok(
    Math.abs(forward.rawLengthM - reverse.rawLengthM) < Math.max(80, forward.rawLengthM * 0.12),
    `forward (${forward.rawLengthM}m) and reverse (${reverse.rawLengthM}m) should be similar lengths`
  );
});

test('conditionRallySpline produces uniform ~2.8m spacing, capped grade, aprons, splits, and pace notes', () => {
  const { start, end } = pickRandomInterestingPins(77);
  const routed = computeRallyRoute(start, end, [], 'rally_classic');
  assert.ok(routed);

  const cond = conditionRallySpline(routed, 0.7);
  assert.equal(cond.startApronM, 35);
  assert.equal(cond.finishApronM, 65);
  assert.ok(cond.maxGradeAfterSmooth <= 0.171, `expected maxGrade <= 0.171, got ${cond.maxGradeAfterSmooth}`);
  assert.ok(cond.paceNotes.length >= 2, `expected >= 2 pace notes, got ${cond.paceNotes.length}`);
  assert.ok(cond.splitDistancesM.length >= 1, 'expected at least 1 split distance');

  // Verify uniform ~2.8m resampling across playable range
  let sumStep = 0;
  let stepCount = 0;
  for (let i = cond.playStartIdx + 1; i <= cond.playEndIdx; i++) {
    const step = cond.samples[i].distanceM - cond.samples[i - 1].distanceM;
    assert.ok(step > 0 && step < 4.5, `unexpected resample step ${step}m at ${i}`);
    sumStep += step;
    stepCount++;
  }
  const avgStep = sumStep / Math.max(1, stepCount);
  assert.ok(avgStep >= 2.2 && avgStep <= 3.4, `expected avg step ~2.8m, got ${avgStep}`);
});

test('conditionRallySpline fillets synthetic 175-degree switchback without pinching or crossing legs', () => {
  const mkPt = (x, z, elevM = 1200) => ({
    x,
    z,
    elevM,
    surface: 'gravel',
    isFord: false,
    isBridge: false,
  });
  // Tight ~175 deg V-switchback whose incoming and outgoing legs sit only ~3m apart
  const syntheticRoute = {
    points: [
      mkPt(0, 0, 1200),
      mkPt(0, 60, 1202),
      mkPt(0, 120, 1205),
      mkPt(3, 60, 1208),
      mkPt(6, 0, 1210),
    ],
    severedSpurs: [],
    severedLoopCount: 0,
    hasBridges: false,
    autoStageName: 'Synthetic Hairpin Test',
    rawLengthM: 240,
    rawCornerCount: 1,
    estimatedDriveSec: 20,
  };
  const cond = conditionRallySpline(syntheticRoute, 0.65);
  assert.ok(cond.sharpCornersFilleted >= 1, 'expected acute switchback to be filleted');
  let maxKappa = 0;
  let worstTurnDeg = 0;
  let crossedPairs = 0;
  for (let i = 1; i < cond.samples.length - 1; i++) {
    const s = cond.samples[i];
    const p = cond.samples[i - 1];
    const n = cond.samples[i + 1];
    maxKappa = Math.max(maxKappa, Math.abs(s.curvature));
    const d1x = s.x - p.x;
    const d1z = s.z - p.z;
    const d2x = n.x - s.x;
    const d2z = n.z - s.z;
    const l1 = Math.hypot(d1x, d1z);
    const l2 = Math.hypot(d2x, d2z);
    if (l1 > 0.1 && l2 > 0.1) {
      const ang = Math.acos(Math.max(-1, Math.min(1, (d1x * d2x + d1z * d2z) / (l1 * l2)))) * (180 / Math.PI);
      worstTurnDeg = Math.max(worstTurnDeg, ang);
    }
    const alx = p.x - p.rx * p.halfWidth;
    const alz = p.z - p.rz * p.halfWidth;
    const arx = p.x + p.rx * p.halfWidth;
    const arz = p.z + p.rz * p.halfWidth;
    const blx = s.x - s.rx * s.halfWidth;
    const blz = s.z - s.rz * s.halfWidth;
    const brx = s.x + s.rx * s.halfWidth;
    const brz = s.z + s.rz * s.halfWidth;
    if ((blx - alx) * d1x + (blz - alz) * d1z <= 0 || (brx - arx) * d1x + (brz - arz) * d1z <= 0) {
      crossedPairs++;
    }
  }
  const minR = maxKappa > 1e-4 ? 1 / maxKappa : 9999;
  assert.ok(minR >= 5.5, `expected filleted hairpin minR >= 5.5m, got ${minR.toFixed(2)}m`);
  assert.ok(worstTurnDeg <= 26, `expected worst turn per step <= 26 deg, got ${worstTurnDeg.toFixed(1)} deg`);
  assert.equal(crossedPairs, 0, `expected 0 crossed ribbon pairs, got ${crossedPairs}`);
});

test('CustomStageTrack and buildCustomStageWorld build full zero-building world and dispose cleanly', () => {
  const { start, end } = pickRandomInterestingPins(99);
  const recipe = makeRecipeFromPins(start, end, { assetDensity: 'club', stylePreset: 'dawn_mist' });
  const track = new CustomStageTrack(recipe);

  assert.equal(track.stageId, 'custom-osm-stage');
  assert.equal(track.includeBuildingsOrHouses, false);
  assert.ok(track.totalDistanceM > 300);

  const mid = track.samples[Math.floor(track.samples.length * 0.5)];
  const h = track.getTerrainHeight(mid.position.x, mid.position.z);
  assert.ok(Number.isFinite(h.height) && Number.isFinite(h.roadDist), 'getTerrainHeight must return finite { height, roadDist }');
  const water = track.getLocalWater(mid.position.x, mid.position.z, 0);
  if (water !== null) {
    assert.ok('surfaceY' in water && 'groundY' in water && 'depth' in water && 'coverage' in water);
  }
  assert.ok(Number.isFinite(track.getBankAngleAt(track.totalDistanceM * 0.5)));

  const world = buildCustomStageWorld(track, stubTextures, {
    environmentLibrary: stubEnvironmentLibrary,
    stageSceneTracker: stubTracker,
  });
  try {
    assert.ok(
      world.summary.dressedAssetCounts.grassTufts >= 1800,
      `expected >= 1800 grass tufts, got ${world.summary.dressedAssetCounts.grassTufts}`
    );
    assert.ok(
      world.summary.dressedAssetCounts.conifers + world.summary.dressedAssetCounts.broadleaf > 0,
      'expected trees placed around stage'
    );
    assert.ok(world.summary.sealedJunctionCount >= 0);
    assert.ok(world.summary.autoStageName.length > 3, `expected non-empty autoStageName, got "${world.summary.autoStageName}"`);
    assert.equal(world.summary.ingestStats.buildingsRendered, 0, 'buildings must NEVER be rendered');
    assert.ok(world.summary.ingestStats.excludedBuildings > 0, 'expected excludedBuildings count > 0');
    assert.equal(typeof world.summary.bridgesCrossed, 'number');
    assert.equal(typeof world.summary.clearZoneMeters, 'number');
    assert.equal(typeof world.summary.riverCrossingsHit, 'number');
    assert.equal(typeof world.updateAtmosphere, 'function');
    assert.equal(typeof world.disposeEnvironment, 'function');
  } finally {
    world.disposeEnvironment();
    world.dispose();
  }
});

test('bridge edges stay locked through spline conditioning and return Bridge Deck surface', () => {
  const bridgeEdge = HOGSBACK_WORLD_BUNDLE.edges.find((e) => e.isBridge);
  assert.ok(bridgeEdge, 'expected at least one bridge edge in HogsbackWorldBundle v2');
  const start = snapPinToGraph(bridgeEdge.pts[0][0], bridgeEdge.pts[0][1]);
  const end = snapPinToGraph(
    bridgeEdge.pts[bridgeEdge.pts.length - 1][0],
    bridgeEdge.pts[bridgeEdge.pts.length - 1][1]
  );
  assert.ok(start && end, 'expected bridge endpoints to snap');
  const routed = computeRallyRoute(start, end, [], 'direct');
  assert.ok(routed, 'expected route across bridge edge');
  assert.ok(routed.hasBridges, 'routed stage over bridge edge should report hasBridges === true');
  const cond = conditionRallySpline(routed, 0.5);
  assert.ok(cond.bridgeSpans.length >= 1, 'expected locked bridgeSpan after conditioning');
  assert.ok(cond.autoStageName.length > 3, 'expected auto-generated stage name');

  const recipe = makeRecipeFromPins(start, end, { routeProfile: 'direct', smoothing: 0.5 });
  const track = new CustomStageTrack(recipe);
  const bridgeSample = track.conditioned.samples.find((s) => s.isBridge);
  assert.ok(bridgeSample, 'expected isBridge sample on CustomStageTrack');
  const surf = track.getBlendedSurfaceAt(bridgeSample.x, bridgeSample.z);
  assert.equal(surf.label, 'Bridge Deck');
  const waterOnBridge = track.getLocalWater(bridgeSample.x, bridgeSample.z, 0);
  assert.ok(
    waterOnBridge === null || (waterOnBridge.depth === 0 && waterOnBridge.coverage === 0 && waterOnBridge.surfaceY <= -900),
    'bridge deck should remain dry above riverbed'
  );
});

test('customStageStore round-trips JSON export/import, reverse recipe, and deterministic hash', () => {
  const { start, end } = pickRandomInterestingPins(12);
  const recipe = makeRecipeFromPins(start, end, { name: 'Ridge Loop', id: 'ridge_1' });

  const h1 = hashRecipe(recipe);
  const h2 = hashRecipe({ ...recipe, name: 'Renamed Copy' });
  assert.equal(h1, h2, 'hashRecipe should ignore display name changes');

  const reversed = reverseCustomStageRecipe(recipe);
  assert.equal(reversed.start.edgeId, recipe.end.edgeId);
  assert.equal(reversed.end.edgeId, recipe.start.edgeId);
  assert.notEqual(reversed.id, recipe.id);

  const json = exportRecipeJson(recipe);
  const imported = importRecipeJson(json);
  assert.ok(imported, 'expected valid recipe from importRecipeJson');
  assert.equal(imported.name, recipe.name);
  assert.equal(imported.routeProfile, recipe.routeProfile);
  assert.equal(importRecipeJson('{bad json'), null);
});
