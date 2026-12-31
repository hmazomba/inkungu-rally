import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SharedCarMaterials } from './materials.ts';
import { CAR_SPECS, VEHICLE_CATALOG, VehicleId } from './types.ts';
import { getHoodAnchorOffset } from './cameraModes.ts';

export interface RiggedRallyVehicle {
  id: string;
  root: THREE.Group;
  bodyPivot: THREE.Group;
  hoodAnchor: THREE.Object3D;
  visualGroundOffset: number;
  wheels: {
    fl: THREE.Group;
    fr: THREE.Group;
    rl: THREE.Group;
    rr: THREE.Group;
  };
  wheelSpinMeshes: THREE.Object3D[];
  wheelRest: { wheel: THREE.Group; y: number; bottom: number; shadow: THREE.Mesh }[];
  wheelRadius: number;
  wheelAxleOffsets: {
    frontZ: number;
    rearZ: number;
    halfTrack: number;
  };
  taillightMat: THREE.MeshStandardMaterial;
  brakeMaterials?: THREE.MeshStandardMaterial[];
  existingCarMeshPreserved?: boolean;
  dispose?: () => void;
}

export interface PlayerHeadlightRig {
  group: THREE.Group;
  headlightLeft: THREE.SpotLight;
  headlightRight: THREE.SpotLight;
  headlightConeL: THREE.Mesh;
  headlightConeR: THREE.Mesh;
  dispose: () => void;
}

// Note: GLTFLoader runs PropertyBinding.sanitizeNodeName(), stripping dots '.' from names.
// Include both sanitized and raw names as candidates.
const WHEEL_NODE_CANDIDATES: Record<
  VehicleId,
  { fl: string[]; fr: string[]; rl: string[]; rr: string[]; straightenFrontDeg?: number }
> = {
  brz: {
    fl: ['FLW001', 'FLW.001'],
    fr: ['FRW001', 'FRW.001'],
    rl: ['RLW001', 'RLW.001'],
    rr: ['RRW001', 'RRW.001'],
    straightenFrontDeg: 20, // BRZ GLB has ~20 deg static steering baked into FLW/FRW
  },
  alfa155: {
    fl: ['WHEEL_LF'],
    fr: ['WHEEL_RF'],
    rl: ['WHEEL_LR'],
    rr: ['WHEEL_RR'],
  },
  hoonicorn: {
    fl: ['DEF-WheelFtL_3_38_73', 'DEF-Wheel.Ft.L_3_38_73', 'Hoonicorn-_WheelFtL_2_39_74'],
    fr: ['DEF-WheelFtR_5_47_89', 'DEF-Wheel.Ft.R_5_47_89', 'Hoonicorn-_WheelFtR_4_48_90'],
    rl: ['DEF-WheelBkL_7_56_105', 'DEF-Wheel.Bk.L_7_56_105', 'Hoonicorn-_WheelBkL_6_57_106'],
    rr: ['DEF-WheelBkR_9_65_121', 'DEF-Wheel.Bk.R_9_65_121', 'Hoonicorn-_WheelBkR_8_66_122'],
  },
};

/**
 * Persistent player headlight rig mounted once on the scene (synced to carState),
 * preventing SpotLight shader recompiles across the world when swapping vehicles.
 */
export function createPlayerHeadlightRig(): PlayerHeadlightRig {
  const group = new THREE.Group();

  // Frustum tapering from lamp lens (r=0.11) out to 14m ahead (-Z), fading smoothly to black at far end.
  const beamGeo = new THREE.CylinderGeometry(0.11, 2.25, 14, 20, 1, true);
  beamGeo.translate(0, -7, 0);
  beamGeo.rotateX(Math.PI / 2 - 0.045);
  const posAttr = beamGeo.getAttribute('position');
  const beamColors = new Float32Array(posAttr.count * 3);
  for (let i = 0; i < posAttr.count; i++) {
    const z = posAttr.getZ(i);
    // z goes from 0 (lamp) to ~ -14 (far end); quadratic fade keeps beam soft with zero hard cutoff
    const t = THREE.MathUtils.clamp(-z / 14, 0, 1);
    const fade = (1 - t) * (1 - t);
    beamColors[i * 3 + 0] = fade;
    beamColors[i * 3 + 1] = fade;
    beamColors[i * 3 + 2] = fade;
  }
  beamGeo.setAttribute('color', new THREE.BufferAttribute(beamColors, 3));

  const beamMat = new THREE.MeshBasicMaterial({
    color: 0xffe4a0,
    vertexColors: true,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.FrontSide,
  });

  const headlightConeL = new THREE.Mesh(beamGeo, beamMat);
  headlightConeL.position.set(-0.62, 0.62, -2.02);
  group.add(headlightConeL);

  const headlightConeR = new THREE.Mesh(beamGeo, beamMat);
  headlightConeR.position.set(0.62, 0.62, -2.02);
  group.add(headlightConeR);

  const headlightLeft = new THREE.SpotLight(0xffe09a, 0, 42, Math.PI / 4.8, 0.65, 1.3);
  headlightLeft.position.set(-0.62, 0.72, -2.05);
  const targetL = new THREE.Object3D();
  targetL.position.set(-1.1, 0.1, -18);
  group.add(targetL);
  headlightLeft.target = targetL;
  group.add(headlightLeft);

  const headlightRight = new THREE.SpotLight(0xffe09a, 0, 42, Math.PI / 4.8, 0.65, 1.3);
  headlightRight.position.set(0.62, 0.72, -2.05);
  const targetR = new THREE.Object3D();
  targetR.position.set(1.1, 0.1, -18);
  group.add(targetR);
  headlightRight.target = targetR;
  group.add(headlightRight);

  return {
    group,
    headlightLeft,
    headlightRight,
    headlightConeL,
    headlightConeR,
    dispose: () => {
      beamGeo.dispose();
      beamMat.dispose();
    },
  };
}

function createContactShadow(contactShadowTex: THREE.Texture): THREE.Mesh {
  const shadowGeo = new THREE.PlaneGeometry(2.55, 5.0);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const shadowPlane = new THREE.Mesh(shadowGeo, shadowMat);
  shadowPlane.position.y = 0.03;
  shadowPlane.renderOrder = 2;
  return shadowPlane;
}

const gltfLoader = new GLTFLoader();

function findWheelObject(model: THREE.Object3D, names: string[]): THREE.Object3D | undefined {
  for (const name of names) {
    const found = model.getObjectByName(name);
    if (found) return found;
  }
  const normalizedTargets = names.map((n) => n.replace(/[^a-z0-9_]/gi, '').toLowerCase());
  let fallback: THREE.Object3D | undefined;
  model.traverse((child) => {
    if (fallback) return;
    const norm = child.name.replace(/[^a-z0-9_]/gi, '').toLowerCase();
    if (normalizedTargets.includes(norm)) {
      fallback = child;
    }
  });
  return fallback;
}

/**
 * Loads an external .glb car model, strips multi-pass transmission shaders,
 * normalizes it to per-car spec.targetLength with bottom at y = 0 facing -Z forward,
 * attaches a radial contact shadow, and wraps each wheel node in clean
 * world-aligned steerPivot -> spinPivot containers.
 */
export async function loadGlbRallyVehicle(
  vehicleId: VehicleId,
  cars: SharedCarMaterials,
  contactShadowTex: THREE.Texture
): Promise<RiggedRallyVehicle> {
  const entry = VEHICLE_CATALOG.find((v) => v.id === vehicleId);
  if (!entry?.glbUrl) {
    throw new Error(`Missing glbUrl for ${vehicleId}`);
  }

  const gltf = await gltfLoader.loadAsync(entry.glbUrl);
  const model = gltf.scene;

  const brakeMaterials: THREE.MeshStandardMaterial[] = [];

  model.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const m = child as THREE.Mesh;
      m.castShadow = true;
      m.receiveShadow = true;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const meshLabel = `${m.name}`.toLowerCase();
      const updatedMats = mats.map((mat) => {
        if (!mat) return mat;
        const matName = `${mat.name ?? ''}`.toLowerCase();
        const label = `${matName} ${meshLabel}`;

        // Strip multi-pass transmission on imported glass (breaks/stalls Software WebGL)
        if ('transmission' in mat && (mat as THREE.MeshPhysicalMaterial).transmission > 0) {
          const phys = mat as THREE.MeshPhysicalMaterial;
          phys.transmission = 0;
          phys.thickness = 0;
          phys.transparent = true;
          phys.opacity = Math.min(phys.opacity, 0.45);
          phys.needsUpdate = true;
        }

        if (!(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
          return mat;
        }
        const std = mat as THREE.MeshStandardMaterial;

        const isPlateOrDecal = /plate|license|number|decal|sticker|badge|logo|emblem|text|sign/.test(label);
        const isGlass = /glass|window|windshield|windscreen|visor/.test(label) || (std.transparent && std.opacity < 0.8);
        const isTire = /tire|tyre|rubber|sidewall|tread/.test(label);
        const isExhaust = /exhaust|muffler|pipe|tailpipe|chrome/.test(label);
        const isBrakeLight = /taillight|tail_light|brake|rear_light|rearlight|red_light|lamp_red|back_light|stoplight/.test(label);
        const isHeadlight = /headlight|head_light|front_light|drl|foglight|fog_light/.test(label);
        const isTrimOrInterior = /interior|seat|dash|steering|carpet|fabric|alcantara|plastic|diffuser|grille|grill|carbon|matte|trim|underbody|chassis|caliper|rotor|disc|rim|wheel|spoke|bolt|nut|frame|mirror_glass/.test(label);

        if (isPlateOrDecal) {
          std.envMapIntensity = 0.25;
          return std;
        }
        if (isBrakeLight) {
          std.emissive.setHex(0xff1e0e);
          std.emissiveIntensity = 0.45;
          std.roughness = 0.2;
          std.metalness = 0.1;
          std.envMapIntensity = 0.9;
          brakeMaterials.push(std);
          return std;
        }
        if (isHeadlight) {
          std.emissive.setHex(0xfff0c8);
          std.emissiveIntensity = Math.max(std.emissiveIntensity, 0.95);
          std.roughness = 0.15;
          return std;
        }
        if (isTire) {
          std.roughness = 0.88;
          std.metalness = 0.04;
          std.envMapIntensity = 0.25;
          return std;
        }
        if (isExhaust) {
          std.metalness = 0.92;
          std.roughness = 0.18;
          std.envMapIntensity = 1.25;
          return std;
        }
        if (isGlass) {
          std.envMapIntensity = 1.05;
          std.roughness = Math.min(std.roughness, 0.12);
          return std;
        }
        if (isTrimOrInterior) {
          std.envMapIntensity = 0.55;
          return std;
        }

        // Body paint panel upgrade to MeshPhysicalMaterial clearcoat (preserving maps/color/UVs verbatim)
        const isLikelyBodyPaint =
          /paint|body|exterior|shell|hood|bonnet|bumper|door|fender|wing|spoiler|roof|quarter|trunk|boot|skirt|primary|car_paint|carpaint/.test(label) ||
          (!std.map && !std.transparent && std.color && (std.color.r + std.color.g + std.color.b) > 0.22);

        if (isLikelyBodyPaint && !(std as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
          const phys = new THREE.MeshPhysicalMaterial({
            name: std.name,
            color: std.color.clone(),
            map: std.map,
            normalMap: std.normalMap,
            normalScale: std.normalScale?.clone(),
            roughnessMap: std.roughnessMap,
            metalnessMap: std.metalnessMap,
            aoMap: std.aoMap,
            aoMapIntensity: std.aoMapIntensity,
            emissive: std.emissive.clone(),
            emissiveMap: std.emissiveMap,
            emissiveIntensity: std.emissiveIntensity,
            side: std.side,
            transparent: std.transparent,
            opacity: std.opacity,
            metalness: 0.45,
            roughness: 0.24,
            clearcoat: 1.0,
            clearcoatRoughness: 0.08,
            envMapIntensity: 1.1,
          });
          std.dispose();
          return phys;
        }

        if ('isMeshPhysicalMaterial' in std && (std as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial && isLikelyBodyPaint) {
          const phys = std as THREE.MeshPhysicalMaterial;
          phys.metalness = 0.45;
          phys.roughness = 0.24;
          phys.clearcoat = 1.0;
          phys.clearcoatRoughness = 0.08;
          phys.envMapIntensity = 1.1;
          return phys;
        }

        std.envMapIntensity = 0.85;
        return std;
      });
      m.material = Array.isArray(m.material) ? updatedMats : updatedMats[0];
    }
  });

  // 1. Rotate model 180 deg around Y so +Z forward becomes -Z forward
  const orientWrap = new THREE.Group();
  model.rotation.y = Math.PI;
  orientWrap.add(model);
  orientWrap.updateMatrixWorld(true);

  // 2. Measure bounding box & scale uniformly to per-car targetLength, bottom at y = 0, centered in X/Z
  const spec = CAR_SPECS[vehicleId];
  const box = new THREE.Box3().setFromObject(orientWrap);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const targetLength = spec.targetLength;
  const maxHoriz = Math.max(size.x, size.z) || 1;
  const scaleFactor = targetLength / maxHoriz;

  orientWrap.scale.setScalar(scaleFactor);
  orientWrap.position.set(
    -center.x * scaleFactor,
    -box.min.y * scaleFactor,
    -center.z * scaleFactor
  );

  const root = new THREE.Group();
  const bodyPivot = new THREE.Group();
  root.add(bodyPivot);
  root.add(createContactShadow(contactShadowTex));
  bodyPivot.add(orientWrap);
  const hoodAnchor = new THREE.Object3D();
  // The imported, uniformly scaled bounds are per-car, so this point stays just
  // above the hood on each model instead of assuming one shared vehicle size.
  const hoodOffset = getHoodAnchorOffset({
    minY: box.min.y,
    maxY: box.max.y,
    minZ: box.min.z,
    maxZ: box.max.z,
  }, scaleFactor);
  hoodAnchor.position.set(0, hoodOffset.y, hoodOffset.z);
  bodyPivot.add(hoodAnchor);
  root.updateMatrixWorld(true);

  // 3. Rig each wheel into clean world-aligned steerPivot -> spinPivot
  const wheelSpec = WHEEL_NODE_CANDIDATES[vehicleId];
  const rigWheel = (
    names: string[],
    isFront: boolean
  ): { steer: THREE.Group; spin: THREE.Group; radius: number } => {
    const steer = new THREE.Group();
    const spin = new THREE.Group();
    const neutralAlign = new THREE.Group();
    steer.add(spin);
    spin.add(neutralAlign);
    // Attach wheels to bodyPivot so tires stay seated cleanly inside wheel arches on steep cross-slopes
    bodyPivot.add(steer);

    let radius = 0.32;
    const wNode = findWheelObject(model, names);
    if (wNode) {
      const wBox = new THREE.Box3().setFromObject(wNode);
      const wCenter = wBox.getCenter(new THREE.Vector3());
      const wSize = wBox.getSize(new THREE.Vector3());
      radius = Math.max(0.24, Math.max(wSize.y, wSize.z) * 0.5);
      steer.position.copy(wCenter);
      root.updateMatrixWorld(true);
      neutralAlign.attach(wNode);
      if (isFront && wheelSpec.straightenFrontDeg) {
        neutralAlign.rotation.y = THREE.MathUtils.degToRad(wheelSpec.straightenFrontDeg);
      }
    }
    return { steer, spin, radius };
  };

  const wFL = rigWheel(wheelSpec.fl, true);
  const wFR = rigWheel(wheelSpec.fr, true);
  const wRL = rigWheel(wheelSpec.rl, false);
  const wRR = rigWheel(wheelSpec.rr, false);

  const measuredRadius = (wFL.radius + wFR.radius + wRL.radius + wRR.radius) * 0.25;
  const frontZ = (wFL.steer.position.z + wFR.steer.position.z) * 0.5;
  const rearZ = (wRL.steer.position.z + wRR.steer.position.z) * 0.5;
  const halfTrack =
    (Math.abs(wFL.steer.position.x) +
      Math.abs(wFR.steer.position.x) +
      Math.abs(wRL.steer.position.x) +
      Math.abs(wRR.steer.position.x)) *
    0.25;

  // Each tire has its own small contact patch; the broad body shadow fades at the edges.
  const wheelRest = [wFL, wFR, wRL, wRR].map(({ steer }) => {
    const bounds = new THREE.Box3().setFromObject(steer);
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.72), new THREE.MeshBasicMaterial({
      map: contactShadowTex, transparent: true, opacity: 0.9, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(steer.position.x, 0.015, steer.position.z);
    shadow.renderOrder = 3;
    root.add(shadow);
    return { wheel: steer, y: steer.position.y, bottom: bounds.min.y, shadow };
  });

  const tailMat = cars.taillight.clone();

  const dispose = () => {
    tailMat.dispose();
    for (const rest of wheelRest) {
      rest.shadow.geometry.dispose();
      (rest.shadow.material as THREE.Material).dispose();
    }
    model.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m?.dispose?.());
      }
    });
  };

  return {
    id: vehicleId,
    root,
    bodyPivot,
    hoodAnchor,
    visualGroundOffset: 0,
    wheels: {
      fl: wFL.steer,
      fr: wFR.steer,
      rl: wRL.steer,
      rr: wRR.steer,
    },
    wheelSpinMeshes: [wFL.spin, wFR.spin, wRL.spin, wRR.spin],
    wheelRest,
    wheelRadius: measuredRadius,
    wheelAxleOffsets: {
      frontZ,
      rearZ,
      halfTrack,
    },
    taillightMat: tailMat,
    brakeMaterials,
    existingCarMeshPreserved: true,
    dispose,
  };
}
