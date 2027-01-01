import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-lush-'));
// The bundle's JSON import pushes the tsc common root to repo root, so emits land
// under <outDir>/lib/rally; resolve modules from wherever tsc actually put them.
const libRoot = existsSync(path.join(build, 'trackSpline.js')) ? build : path.join(build, 'lib', 'rally');
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/rally/worldBuilder.ts',
    'lib/rally/skidAndParticles.ts',
    'lib/rally/vehicles.ts',
    '--outDir',
    build,
    '--target',
    'es2020',
    '--module',
    'commonjs',
    '--moduleResolution',
    'node',
    '--esModuleInterop',
    '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions',
    '--strict',
    '--resolveJsonModule',
  ],
  { cwd: root, encoding: 'utf8' }
);
assert.equal(compile.status, 0, compile.stdout + compile.stderr);

const THREE = require('three');
const { RallyTrack } = require(path.join(libRoot, 'trackSpline.js'));
const { buildRallyWorld } = require(path.join(libRoot, 'worldBuilder.js'));
const { SkidAndParticleSystem } = require(path.join(libRoot, 'skidAndParticles.js'));
const { createPlayerHeadlightRig } = require(path.join(libRoot, 'vehicles.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

function makeWorld(track) {
  const material = new THREE.MeshStandardMaterial();
  const texture = new THREE.Texture();
  const materials = new Proxy({}, { get: () => material });
  const textures = new Proxy({}, { get: () => texture });
  const previousDocument = globalThis.document;
  const ctx2d = () => ({
    createLinearGradient: () => ({ addColorStop() {} }),
    fillRect() {},
    fillText() {},
    measureText: () => ({ width: 0 }),
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {},
    arc() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    clearRect() {}, strokeRect() {}, setTransform() {}, drawImage() {},
    quadraticCurveTo() {}, bezierCurveTo() {}, setLineDash() {}, clip() {}, rect() {}, ellipse() {},
  });
  globalThis.document = {
    createElement: () => ({
      getContext: () => ctx2d(),
    }),
  };
  try {
    const world = buildRallyWorld(track, materials, materials, textures);
    world.root.updateMatrixWorld(true);
    return {
      world,
      dispose() {
        world.dispose();
        material.dispose();
        texture.dispose();
      },
    };
  } finally {
    globalThis.document = previousDocument;
  }
}

test('biome vertex coloring paints lush grassland, deep forest, dolerite crags, and tight 0.75m road verges', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const terrain = scene.world.root.getObjectByName('terrain-landscape');
    assert.ok(terrain && terrain.isMesh, 'terrain-landscape mesh must exist');
    const pos = terrain.geometry.getAttribute('position');
    const norm = terrain.geometry.getAttribute('normal');
    const col = terrain.geometry.getAttribute('color');
    assert.ok(pos && norm && col);

    let greenCorridorSamples = 0;
    let corridorGrassCandidateTotal = 0;
    let deepForestSamples = 0;
    let doleriteCliffSamples = 0;
    let nearVergeGreenCount = 0;
    let nearVergeTotal = 0;

    for (let i = 0; i < pos.count; i += 4) {
      const vx = pos.getX(i);
      const vz = pos.getZ(i);
      const ny = norm.getY(i);
      const r = col.getX(i);
      const g = col.getY(i);
      const b = col.getZ(i);

      const info = track.getTerrainHeight(vx, vz, false);
      if (info.roadDist >= 4.6 && info.roadDist <= 8.5 && info.nearestSample.zone === 'switchbacks') {
        nearVergeTotal++;
        if (g > r * 1.15 && g > b * 1.4) nearVergeGreenCount++;
      }

      if (info.roadDist >= 5 && info.roadDist <= 105 && ny > 0.72) {
        corridorGrassCandidateTotal++;
        if (g > r * 1.08 && g > b * 1.3) greenCorridorSamples++;
      }

      if (g > r * 1.08 && g > b * 1.3 && g < 0.08 && ny > 0.7) {
        deepForestSamples++;
      }

      if (ny < 0.56 && Math.abs(r - g) < 0.04 && Math.abs(g - b) < 0.04) {
        doleriteCliffSamples++;
      }
    }

    assert.ok(
      corridorGrassCandidateTotal > 2000 && greenCorridorSamples / corridorGrassCandidateTotal > 0.85,
      `expected >85% green biome coverage across foreground slopes, got ${greenCorridorSamples}/${corridorGrassCandidateTotal}`
    );
    assert.ok(deepForestSamples > 250, `expected deep valley/gully forest areas, got ${deepForestSamples}`);
    assert.ok(doleriteCliffSamples > 50, `expected stratified dolerite crags on steep faces, got ${doleriteCliffSamples}`);
    assert.ok(
      nearVergeTotal > 20 && nearVergeGreenCount / nearVergeTotal > 0.6,
      `expected lush grass closely bordering 3.6m+0.75m road verge (${nearVergeGreenCount}/${nearVergeTotal})`
    );
  } finally {
    scene.dispose();
  }
});

test('mass-instanced wind-animated grass, ferns, forests, riparian reeds, and distant peaks satisfy target budgets', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const grass = scene.world.root.getObjectByName('grass-tufts');
    assert.ok(grass && grass.isInstancedMesh && grass.instanceColor, 'grass-tufts InstancedMesh with instanceColor required');
    assert.ok(grass.count >= 3500, `expected >= 3500 grass tufts, got ${grass.count}`);
    assert.ok(grass.material.customProgramCacheKey?.().includes('rally-foliage-wind'));

    const ferns = scene.world.root.getObjectByName('hillside-ferns-shrubs');
    assert.ok(ferns && ferns.isInstancedMesh && ferns.instanceColor, 'hillside-ferns-shrubs InstancedMesh required');
    assert.ok(ferns.count >= 1200, `expected >= 1200 ferns/shrubs, got ${ferns.count}`);

    const conifers = scene.world.root.getObjectByName('forest-conifer-crowns');
    const canopy = scene.world.root.getObjectByName('forest-canopy-crowns');
    assert.ok(conifers && conifers.isInstancedMesh && conifers.instanceColor, 'forest-conifer-crowns required');
    assert.ok(canopy && canopy.isInstancedMesh && canopy.instanceColor, 'forest-canopy-crowns required');
    assert.ok(conifers.count + canopy.count >= 1800, `expected >= 1800 forest trees, got ${conifers.count + canopy.count}`);

    // Verify unified base-pivoted flora prototypes carry valid linear vertex colors, aTintMask, and min.y === 0
    for (const treeMesh of [conifers, canopy, grass]) {
      const geo = treeMesh.geometry;
      assert.equal(geo.index, null, `${treeMesh.name} must be non-indexed`);
      geo.computeBoundingBox();
      assert.ok(
        geo.boundingBox && Math.abs(geo.boundingBox.min.y) < 1e-5,
        `${treeMesh.name} boundingBox.min.y must be 0, got ${geo.boundingBox?.min.y}`
      );
      const vCol = geo.getAttribute('color');
      const tintMask = geo.getAttribute('aTintMask');
      assert.ok(vCol, `${treeMesh.name} must carry linear vertex color attribute`);
      assert.ok(tintMask, `${treeMesh.name} must carry aTintMask attribute`);
      for (let i = 0; i < vCol.count; i++) {
        assert.ok(
          vCol.getX(i) >= 0 && vCol.getX(i) <= 1 &&
          vCol.getY(i) >= 0 && vCol.getY(i) <= 1 &&
          vCol.getZ(i) >= 0 && vCol.getZ(i) <= 1,
          `${treeMesh.name} vertex color out of [0, 1] at ${i}`
        );
      }
    }

    const flowers = scene.world.root.getObjectByName('procedural-wildflowers');
    assert.ok(flowers && flowers.isInstancedMesh && flowers.instanceColor, 'procedural-wildflowers InstancedMesh required');
    assert.ok(flowers.count >= 800, `expected >= 800 wildflowers, got ${flowers.count}`);
    flowers.geometry.computeBoundingBox();
    assert.ok(
      flowers.geometry.boundingBox && Math.abs(flowers.geometry.boundingBox.min.y) < 1e-5,
      `procedural-wildflowers boundingBox.min.y must be 0`
    );
    const flowerMask = flowers.geometry.getAttribute('aTintMask');
    assert.ok(flowerMask, 'procedural-wildflowers must carry aTintMask');

    const reeds = scene.world.root.getObjectByName('riparian-reeds');
    assert.ok(reeds && reeds.isInstancedMesh && reeds.instanceColor, 'riparian-reeds InstancedMesh required');
    assert.ok(reeds.count >= 400, `expected >= 400 riparian reeds, got ${reeds.count}`);

    // Verify reeds sit within ~0.6m vertically of waterY (plus seating sink)
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    for (let i = 0; i < reeds.count; i++) {
      reeds.getMatrixAt(i, mat4);
      pos.setFromMatrixPosition(mat4);
      assert.ok(
        Math.abs(pos.y - track.riverSpec.waterY) <= 0.72,
        `riparian reed ${i} outside vertical water band: y=${pos.y}, waterY=${track.riverSpec.waterY}`
      );
    }

    const poplars = scene.world.root.getObjectByName('riparian-poplar-crowns');
    assert.ok(poplars && poplars.isInstancedMesh && poplars.count >= 12, 'riparian poplars required flanking crossing');

    const horizonFloor = scene.world.root.getObjectByName('r345-horizon-floor');
    assert.ok(horizonFloor && horizonFloor.isMesh, 'r345-horizon-floor continuous horizon floor required');

    const slab = scene.world.root.getObjectByName('ford-foundation');
    assert.ok(slab && slab.isMesh);
    const slabPos = slab.geometry.getAttribute('position');
    for (let i = 0; i < slabPos.count; i += 2) {
      const x = slabPos.getX(i);
      const z = slabPos.getZ(i);
      const proj = track.projectXZ(x, z, 36);
      assert.ok(
        Math.abs(proj.lateral) <= proj.sample.width * 0.5,
        `ford-foundation protrudes past road shoulder: lateral=${proj.lateral}`
      );
    }

    // Verify total renderable Mesh/InstancedMesh draw objects inside root are well within performance constraints
    let instancedMeshCount = 0;
    scene.world.root.traverse((obj) => {
      if (obj.isInstancedMesh) instancedMeshCount++;
    });
    assert.ok(instancedMeshCount <= 20, `mass foliage & rocks consolidated in <= 20 InstancedMesh draw calls (got ${instancedMeshCount})`);

    // Road width check on switchbacks (3.6m half-width -> ~7.2m driving edge)
    const roadMesh = scene.world.root.getObjectByName('road-ribbon');
    assert.ok(roadMesh && roadMesh.isMesh);
    const roadPos = roadMesh.geometry.getAttribute('position');
    const swSample = track.getSampleAtDistance(600);
    let nearestDist = Infinity;
    for (let idx = 0; idx < roadPos.count; idx += 5) {
      const cx = roadPos.getX(idx + 2);
      const cz = roadPos.getZ(idx + 2);
      const d = Math.hypot(cx - swSample.position.x, cz - swSample.position.z);
      if (d < nearestDist) {
        nearestDist = d;
        const leftEdge = new THREE.Vector3(roadPos.getX(idx + 1), 0, roadPos.getZ(idx + 1));
        const rightEdge = new THREE.Vector3(roadPos.getX(idx + 3), 0, roadPos.getZ(idx + 3));
        const widthSpan = leftEdge.distanceTo(rightEdge);
        if (d < 6) {
          assert.ok(Math.abs(widthSpan - 7.2) < 0.25, `expected ~7.2m (2 * 3.6m) road width at 600m, got ${widthSpan}`);
        }
      }
    }

    // Check disposeEnvironment idempotency
    scene.world.disposeEnvironment();
    scene.world.disposeEnvironment();
  } finally {
    scene.dispose();
  }
});

test('gravel pass dust wake uses warm gravel-ochre tint (0xd6c3a5)', () => {
  const track = new RallyTrack();
  const texture = new THREE.Texture();
  const fx = new SkidAndParticleSystem(texture);
  try {
    const s = track.getSampleAtDistance(600);
    const wheelL = s.position.clone().addScaledVector(s.right, -0.8);
    const wheelR = s.position.clone().addScaledVector(s.right, 0.8);
    for (let f = 0; f < 4; f++) {
      fx.emitWheelEffects(wheelL, wheelR, s.right, 22, 0.25, 'dry_clay', false, wheelL, wheelR, 1 / 60, {
        track,
        grounded: true,
        ripple() {},
      });
    }
    const points = fx.group.children.find((n) => n.isPoints);
    const colors = points.geometry.getAttribute('aColor');
    const timing = points.geometry.getAttribute('aTiming');
    const expected = new THREE.Color(0xd6c3a5);
    let checked = 0;
    for (let i = 0; i < timing.count; i++) {
      if (timing.getY(i) > 0 && timing.getZ(i) > 0) {
        assert.ok(Math.abs(colors.getX(i) - expected.r) < 0.08);
        assert.ok(Math.abs(colors.getY(i) - expected.g) < 0.08);
        assert.ok(Math.abs(colors.getZ(i) - expected.b) < 0.08);
        checked++;
      }
    }
    assert.ok(checked > 0, 'expected gravel dust puffs emitted at speed');
  } finally {
    fx.dispose();
    texture.dispose();
  }
});

test('default stage spawns only the single selected rally car with no opponent or Slate HUD', () => {
  const viewport = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');
  const hud = readFileSync(path.join(root, 'components', 'RallyHud.tsx'), 'utf8');
  const shell = readFileSync(path.join(root, 'components', 'GameShell.tsx'), 'utf8');
  const spline = readFileSync(path.join(root, 'lib', 'rally', 'trackSpline.ts'), 'utf8');

  assert.equal(viewport.includes('activeRivalRig'), false);
  assert.equal(viewport.includes('createInitialRivalState'), false);
  assert.equal(viewport.includes('stepRivalAI'), false);
  assert.equal(viewport.includes('pickOpponentCarSpec'), false);
  assert.equal(hud.includes('Slate'), false);
  assert.equal(hud.includes('rivalGapM'), false);
  assert.equal(shell.includes('Slate'), false);
  assert.equal(spline.includes('Slate'), false);
});

test('impact feedback uses small camera shake plus blur and chromatic aberration without radial shockwave screen warping', () => {
  const speedFx = readFileSync(path.join(root, 'lib', 'rally', 'speedFx.ts'), 'utf8');
  const viewport = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');

  assert.equal(speedFx.includes('uShockTime'), false);
  assert.equal(speedFx.includes('float ring'), false);
  assert.equal(speedFx.includes('uImpact'), true);
  assert.equal(viewport.includes('uShockTime'), false);
  assert.equal(viewport.includes('uImpact.value'), true);
  assert.equal(viewport.includes('carState.impactShake * 0.12'), true);
});

test('volumetric headlight cones point forward (-Z) ahead of the vehicle instead of backwards', () => {
  const rig = createPlayerHeadlightRig();
  try {
    rig.group.updateMatrixWorld(true);
    for (const cone of [rig.headlightConeL, rig.headlightConeR]) {
      const pos = cone.geometry.getAttribute('position');
      let minZ = Infinity;
      let maxZ = -Infinity;
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(cone.matrixWorld);
        minZ = Math.min(minZ, v.z);
        maxZ = Math.max(maxZ, v.z);
      }
      assert.ok(maxZ <= cone.position.z + 0.05, `headlight beam leaked behind lamp: maxZ=${maxZ}, lampZ=${cone.position.z}`);
      assert.ok(minZ <= cone.position.z - 12, `headlight beam did not project forward (-Z): minZ=${minZ}`);
    }
  } finally {
    rig.dispose();
  }
});

test('sawmill gymkhana arena, donut ring, and scoring UI are removed in favor of Sawmill Timber Pass', () => {
  const world = readFileSync(path.join(root, 'lib', 'rally', 'worldBuilder.ts'), 'utf8');
  const shell = readFileSync(path.join(root, 'components', 'GameShell.tsx'), 'utf8');
  const hud = readFileSync(path.join(root, 'components', 'RallyHud.tsx'), 'utf8');
  const viewport = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');
  const spline = readFileSync(path.join(root, 'lib', 'rally', 'trackSpline.ts'), 'utf8');

  for (const src of [world, shell, hud, viewport, spline]) {
    assert.equal(src.includes('gymkhanaRing'), false);
    assert.equal(src.includes('gymkhanaScore'), false);
    assert.equal(src.includes('Sawmill Gymkhana'), false);
    assert.equal(src.includes('figure-eight'), false);
  }
  // 'Top Speed' readout was removed from GameShell in the gravel-pass rebrand
  // (71650e1); the assertion predates that commit and failed on a clean checkout.
  assert.equal(viewport.includes('HOGSBACK SAWMILL · TIMBER PASS'), true);
  assert.equal(spline.includes("id: 'sawmill-pass'"), true);
});

