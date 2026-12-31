import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import * as THREE from 'three';

const root = process.cwd();
const require = createRequire(import.meta.url);
const cache = new Map();

function loadTs(rel) {
  const filename = path.resolve(root, rel);
  if (cache.has(filename)) return cache.get(filename);
  const src = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  cache.set(filename, mod.exports);
  const localRequire = (spec) => {
    if (spec === 'three') return THREE;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const target = path.resolve(path.dirname(filename), spec + (spec.endsWith('.ts') ? '' : '.ts'));
      return loadTs(path.relative(root, target));
    }
    return require(spec);
  };
  vm.runInNewContext(
    `(function(require, module, exports){${outputText}})`,
    { Math, Number, Object, Array, Float32Array, Uint8Array, Uint16Array, Map, Set, Date, window: undefined, console }
  )(localRequire, mod, mod.exports);
  return mod.exports;
}

const katberg = loadTs('lib/rally/stages/katbergTimberRun.ts');
const {
  KATBERG_SECTORS,
  KATBERG_SURFACE_OVERRIDES,
  KATBERG_ENVIRONMENT_PROFILE,
  KATBERG_TOTAL_METERS,
  KATBERG_SPLIT_DISTANCES_M,
  toPhysicsSurface,
  KatbergTrack,
  createKatbergTimberDefinition,
  createKatbergReverseDefinition,
  sampleKatbergAtmosphere,
} = katberg;

test('Katberg forward & reverse stage definitions satisfy length, elevation, and isolation constraints', () => {
  const fwd = createKatbergTimberDefinition();
  const rev = createKatbergReverseDefinition();

  assert.equal(fwd.totalDistanceM, KATBERG_TOTAL_METERS);
  assert.equal(fwd.totalDistanceM, 4800);
  assert.equal(fwd.includeBuildingsOrHouses, false);
  assert.equal(rev.includeBuildingsOrHouses, false);
  assert.equal(fwd.bundle.elevationStartM, 925);
  assert.equal(fwd.bundle.elevationEndM, 1625);
  assert.equal(fwd.bundle.elevationGainMeters, 700);
  assert.equal(rev.bundle.elevationStartM, 1625);
  assert.equal(rev.bundle.elevationEndM, 925);
  assert.equal(rev.bundle.elevationGainMeters, -700);
  assert.ok(fwd.bundle.runInClearMeters >= 35);
  assert.ok(fwd.bundle.runOutBrakeMeters >= 60);
  assert.ok(fwd.bundle.severedLoopCount > 0);
  assert.ok(fwd.bundle.sealedJunctionCount >= fwd.bundle.severedLoopCount);
  assert.ok(fwd.bundle.resampledCornerCount > 0);
  assert.deepEqual([...KATBERG_SPLIT_DISTANCES_M], [1100, 2400, 3650]);
});

test('Katberg sectors taper roadHalfWidthM and increase rocky bumpScale cleanly', () => {
  assert.deepEqual(
    Array.from(KATBERG_SECTORS, (s) => s.roadHalfWidthM),
    [3.6, 3.4, 3.15, 3.3]
  );
  assert.ok(KATBERG_SECTORS[2].bumpScale >= 0.072);
  assert.ok(KATBERG_SECTORS[0].bumpScale >= 0.048);
  assert.equal(toPhysicsSurface('gravel'), 'dry_clay');
  assert.equal(toPhysicsSurface('wet_mud'), 'water_drift');
  assert.equal(toPhysicsSurface('clay'), 'pine_needles');
  assert.equal(toPhysicsSurface('rocky_gravel'), 'mossy_stone');
});

test('Katberg blind crests, 8m surface blending, and anti-bury terrain recess stay strictly valid', () => {
  const track = new KatbergTrack(false);
  assert.ok(track.blindCrestDistancesM.length > 0);
  for (const crest of track.blindCrestDistancesM) {
    assert.ok(crest.verticalCurvature < -0.18, `Expected crest < -0.18, got ${crest.verticalCurvature}`);
  }

  // Smooth 8m transition into first wet mud range [360..470]
  const dryBefore = track.getBlendedSurfaceAt(350);
  const midBlend = track.getBlendedSurfaceAt(360);
  const fullWet = track.getBlendedSurfaceAt(400);
  assert.ok(dryBefore.lateralGrip > midBlend.lateralGrip);
  assert.ok(midBlend.lateralGrip > fullWet.lateralGrip);
  assert.equal(fullWet.label, 'WET MUD');
  assert.ok(Math.abs(fullWet.roughnessMapValue - KATBERG_SURFACE_OVERRIDES.wet_mud.roughnessMapValue) < 0.01);

  // Terrain recess roadY - 0.16m inside roadHalfWidth + 0.6m
  const s = track.getSampleAtDistance(800);
  const edgeX = s.position.x + s.right.x * (s.width * 0.5 + 0.5);
  const edgeZ = s.position.z + s.right.z * (s.width * 0.5 + 0.5);
  const h = track.getTerrainHeight(edgeX, edgeZ, true).height;
  assert.ok(Math.abs(h - (s.position.y - 0.16)) < 0.06, `Expected recessed ${s.position.y - 0.16}, got ${h}`);

  // Extended road ribbon reaches at least 25m behind start line and 60m past finish
  const ext = track.getExtendedSamples(4);
  assert.ok(ext[0].distance <= -25);
  assert.ok(ext[ext.length - 1].distance >= 4860);
});

test('Katberg environment profile enforces SpotLight, fogDensity, taillight, and 7.0m mist fade caps', () => {
  assert.ok(KATBERG_ENVIRONMENT_PROFILE.maxHeadlightSpotIntensity <= 4.5);
  assert.ok(KATBERG_ENVIRONMENT_PROFILE.maxFogDensity <= 0.0085);
  assert.equal(KATBERG_ENVIRONMENT_PROFILE.mistSpriteFadeDistanceM, 7.0);
  assert.equal(KATBERG_ENVIRONMENT_PROFILE.taillightIdleEmissive, 0.7);
  assert.equal(KATBERG_ENVIRONMENT_PROFILE.taillightBrakeEmissive, 3.2);
  assert.equal(KATBERG_ENVIRONMENT_PROFILE.suspensionStiffness, 140.0);

  const lowAtm = sampleKatbergAtmosphere(925, 0);
  const midAtm = sampleKatbergAtmosphere(1300, 1);
  const highAtm = sampleKatbergAtmosphere(1625, 2);
  assert.ok(lowAtm.mistFactor < 0.01);
  assert.ok(midAtm.mistFactor > 0.25 && midAtm.mistFactor < 0.75);
  assert.ok(highAtm.fogDensity <= 0.0085);
});

test('Katberg road, puddles, and terrain corridor use upward-facing CCW winding and tapered grass blades', () => {
  const track = new KatbergTrack(false);
  const s0 = track.getSampleAtDistance(100);
  const s1 = track.getSampleAtDistance(104);
  const a = s0.position.clone().addScaledVector(s0.right, -s0.width * 0.5);
  const b = s0.position.clone().addScaledVector(s0.right, s0.width * 0.5);
  const d = s1.position.clone().addScaledVector(s1.right, -s1.width * 0.5);
  const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(d, a));
  assert.ok(normal.y > 0, `Expected upward normal for (a, b, d) winding, got y=${normal.y}`);

  const builderSrc = fs.readFileSync(path.resolve(root, 'lib/rally/stages/katbergWorldBuilder.ts'), 'utf8');
  assert.ok(builderSrc.includes('rIndices.push(a, b, d, b, e, d);'), 'roadGeo must use upward CCW winding');
  assert.ok(builderSrc.includes('sharedChunkIdx.push(a, c, b, b, c, d);'), 'chunked terrain must use upward CCW winding');
  assert.ok(
    builderSrc.includes('puddleIndices.push(a, b, d, b, e, d, b, c, e, c, f, e);'),
    'puddleGeo must use upward CCW winding'
  );
  assert.ok(!builderSrc.includes('push(a, d, b, b, d, e)'), 'no inverted winding should remain');
  assert.ok(!/\b(?:sideSign|hillSign)\b/.test(builderSrc), 'no discontinuous sideSign/hillSign cliffs should remain');
  assert.ok(
    !builderSrc.includes('new THREE.PlaneGeometry(0.46, 0.58)'),
    'grass tufts must use tapered blades rather than boxy rectangles'
  );
  assert.ok(builderSrc.includes('alphaMap: puddleTextures.alphaMap'), 'puddles must use alpha-feathered texture');
  assert.ok(builderSrc.includes('diffuseColor.a *= vPuddleFade;'), 'puddles must fade smoothly at strip ends');
  assert.ok(builderSrc.includes('track.getTerrainHeight(wx, wz, true)'), 'chunked terrain must sample getTerrainHeight directly');
  assert.ok(builderSrc.includes('new VisualGround([...terrainChunks, shoulderApronMesh, roadMesh])'), 'Katberg must use real VisualGround over all chunks, shoulderApronMesh, and roadMesh');
  assert.ok(builderSrc.includes("name: 'grass-shoulder-apron'"), 'Katberg must build a seamless grass-shoulder-apron');
  assert.ok(!builderSrc.includes('[-hw - 0.1, -0.24, 0.0, true]'), 'Katberg road ribbon must not drop a -0.24m/0.10m streaked slab wall');
  assert.ok(!builderSrc.includes('road.height - .65'), 'Katberg terrain chunks must not carve a -0.65m moat around the road');
});

test('Katberg visual road height follows banking and straight run-out extensions', () => {
  const { createKatbergRoadHeightSampler } = loadTs('lib/rally/katbergRoadHeight.ts');
  const row = (z, bankRad = 0) => ({
    position: new THREE.Vector3(0, 10, z),
    right: new THREE.Vector3(1, 0, 0),
    halfWidth: 2,
    bankRad,
  });
  const heightAt = createKatbergRoadHeightSampler([row(0), row(4)]);
  assert.ok(Math.abs(heightAt(0, 2).height - 10.06) < 1e-6);

  const bankedHeightAt = createKatbergRoadHeightSampler([row(0, .2), row(4, .2)]);
  assert.ok(bankedHeightAt(1, 2).height > 10.06);

  const extendedHeightAt = createKatbergRoadHeightSampler([row(-4), row(0), row(4), row(8)]);
  assert.ok(extendedHeightAt(0, 12));
  assert.equal(extendedHeightAt(100, 100), null);
});

test('Katberg and R345 spawn flush on the road crown and transition smoothly across road ↔ grass shoulders', () => {
  const { RallyTrack } = loadTs('lib/rally/trackSpline.ts');
  const { createInitialCarState, sampleDrivableGroundY } = loadTs('lib/rally/physics.ts');

  const cases = [
    ['Katberg Rev', new KatbergTrack(true), 0.06, 12],
    ['Katberg R351', new KatbergTrack(false), 0.06, 12],
    ['R345 Classic', new RallyTrack(), 0.112, 65],
  ];

  for (const [label, tr, crown, checkDist] of cases) {
    const st = createInitialCarState(tr);
    const sSpawn = tr.getSampleAtDistance(12);
    assert.ok(
      Math.abs(st.pos.y - (sSpawn.position.y + crown)) < 0.02,
      `${label} spawn Y ${st.pos.y} must match road crown ${sSpawn.position.y + crown}`
    );

    const s = tr.getSampleAtDistance(checkDist);
    let prevH = null;
    for (let lat = -6.4; lat <= 6.4; lat += 0.2) {
      const x = s.position.x + s.right.x * lat;
      const z = s.position.z + s.right.z * lat;
      const h = sampleDrivableGroundY(tr, x, z, Math.floor(checkDist / 4)).height;
      if (prevH !== null) {
        const delta = Math.abs(h - prevH);
        assert.ok(
          delta < 0.12,
          `${label} at d=${checkDist}m lat=${lat.toFixed(1)}m jumped ${(delta * 100).toFixed(1)}cm in 0.2m`
        );
      }
      prevH = h;
    }
  }

  const r345BuilderSrc = fs.readFileSync(path.resolve(root, 'lib/rally/worldBuilder.ts'), 'utf8');
  assert.ok(r345BuilderSrc.includes("shoulderApronMesh.name = 'grass-shoulder-apron';"), 'R345 must build grass-shoulder-apron mesh');
  assert.ok(r345BuilderSrc.includes('new VisualGround([terrainMesh, shoulderApronMesh, roadMesh])'), 'R345 VisualGround must include shoulderApronMesh');
  assert.ok(!r345BuilderSrc.includes('leftSkirt.y - 0.52'), 'R345 road ribbon must not drop a -0.52m vertical cliff skirt');

  const vehiclesSrc = fs.readFileSync(path.resolve(root, 'lib/rally/vehicles.ts'), 'utf8');
  assert.ok(vehiclesSrc.includes('bodyPivot.add(steer);'), 'Wheels must be parented to bodyPivot so tires stay inside fenders on steep slopes');

  // Verify longitudinal continuity at the former discrete seam-hop hot spots
  const hotSpots = [
    ['R345 lat=5.0 d=639', new RallyTrack(), 5.0, 636, 642],
    ['R345 lat=4.2 d=596', new RallyTrack(), 4.2, 593, 599],
    ['Katberg R351 lat=0 d=522', new KatbergTrack(false), 0, 519, 525],
    ['Katberg Rev lat=5.0 d=1150', new KatbergTrack(true), 5.0, 1146, 1154],
  ];
  for (const [label, tr, lat, dStart, dEnd] of hotSpots) {
    let prevY = null;
    for (let d = dStart; d <= dEnd; d += 0.25) {
      const s = tr.getSampleAtDistance(d);
      const px = s.position.x + s.right.x * lat;
      const pz = s.position.z + s.right.z * lat;
      const y = sampleDrivableGroundY(tr, px, pz, Math.floor(d / 4)).height;
      if (prevY !== null) {
        const dy = Math.abs(y - prevY);
        assert.ok(dy < 0.08, `${label} jumped ${(dy * 100).toFixed(2)}cm in 0.25m at d=${d}`);
      }
      prevY = y;
    }
  }
});


