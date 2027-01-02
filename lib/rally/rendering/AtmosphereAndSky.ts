import * as THREE from 'three';

export interface KatbergAtmosphereRig {
  skyDome: THREE.Mesh;
  skyMat: THREE.ShaderMaterial;
  sunDirection: THREE.Vector3;
  sunbeamGroup: THREE.Group;
  sunbeamMeshes: THREE.Mesh[];
  sunbeamMat: THREE.ShaderMaterial;
  bakeEnvironment: (renderer: THREE.WebGLRenderer) => THREE.WebGLRenderTarget;
  update: (
    timeSec: number,
    cameraPos: THREE.Vector3,
    carPos: THREE.Vector3,
    mistFactor: number,
    fogColor: THREE.Color,
    skyHorizon: THREE.Color,
    skyZenith: THREE.Color
  ) => void;
  dispose: () => void;
}

/**
 * 4-sector blended sky dome (SphereGeometry(900, 32, 20), linear HDR output for OutputPass).
 * Cool slate-blue zenith, misty mid-sky, fog-matched horizon, Mie sun halo, drifting cirrus wisps,
 * and PMREM environment bake — shared universally across ALL tracks/biomes!
 */
export function createKatbergSkyAndSunbeams(
  sunDirectionInput: readonly [number, number, number],
  beamAnchors: { position: THREE.Vector3; tangent: THREE.Vector3; right: THREE.Vector3 }[],
  rng: () => number,
  options: {
    zenithHex?: number;
    midSkyHex?: number;
    horizonHex?: number;
    mistHex?: number;
    enableSunbeams?: boolean;
  } = {}
): KatbergAtmosphereRig {
  const sunDirection = new THREE.Vector3(
    sunDirectionInput[0],
    sunDirectionInput[1],
    sunDirectionInput[2]
  ).normalize();

  // Radius 900 centered on camera every frame (well inside camera.far = 2200)
  const skyGeo = new THREE.SphereGeometry(900, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: { value: new THREE.Color(options.zenithHex ?? 0x4a6b8c) },
      uMidSky: { value: new THREE.Color(options.midSkyHex ?? 0xd9a77e) },
      uHorizon: { value: new THREE.Color(options.horizonHex ?? 0xd0d9d5) },
      uMistColor: { value: new THREE.Color(options.mistHex ?? 0xb4c4c7) },
      uSunDir: { value: sunDirection.clone() },
      uMist: { value: 0.0 },
      uTime: { value: 0.0 },
    },
    vertexShader: `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `
uniform vec3 uZenith;
uniform vec3 uMidSky;
uniform vec3 uHorizon;
uniform vec3 uMistColor;
uniform vec3 uSunDir;
uniform float uMist;
uniform float uTime;
varying vec3 vWorldDir;

float kbSkyHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float kbSkyNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(kbSkyHash(i), kbSkyHash(i + vec2(1.0, 0.0)), u.x),
    mix(kbSkyHash(i + vec2(0.0, 1.0)), kbSkyHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float kbSkyFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * kbSkyNoise(p);
    p *= 2.03;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec3 dir = normalize(vWorldDir);
  float h = clamp(dir.y, 0.0, 1.0);

  // Smooth 4-sector gradient: fog-matched horizon -> pale warm/misty mid-sky -> slate-blue zenith
  vec3 lowCol = mix(uHorizon, uMistColor, uMist * 0.5);
  vec3 midCol = mix(uMidSky, vec3(0.66, 0.72, 0.76), uMist * 0.85);
  vec3 topCol = mix(uZenith, vec3(0.37, 0.50, 0.62), uMist * 0.65);

  vec3 col = mix(lowCol, midCol, smoothstep(0.0, 0.16, h) * (1.0 - smoothstep(0.16, 0.42, h)));
  col = mix(col, topCol, smoothstep(0.08, 0.68, h));

  // Mie forward scattering halo + warm solar disc (HDR > 1.0 triggers bloom)
  float cosTheta = max(dot(dir, normalize(uSunDir)), 0.0);
  float sunVis = 1.0 - uMist * 0.68;
  float mieWide = pow(cosTheta, 6.0) * 0.34;
  float mieTight = pow(cosTheta, 48.0) * 0.72;
  float disc = smoothstep(0.9978, 0.9994, cosTheta) * 2.1;
  col += vec3(1.0, 0.78, 0.50) * (mieWide + mieTight) * sunVis;
  col += vec3(1.0, 0.94, 0.82) * disc * sunVis;

  // Soft sunlit cirrus deck
  float skyElev = max(dir.y, 0.04);
  vec2 cloudUv = dir.xz / (skyElev + 0.22) * 1.15 + vec2(uTime * 0.008, uTime * 0.004);
  float cloud = kbSkyFbm(cloudUv);
  float cloudMask = smoothstep(0.45, 0.82, cloud) * smoothstep(0.04, 0.24, h);
  vec3 cloudCol = mix(vec3(0.94, 0.86, 0.76), uMistColor * 1.06, uMist * 0.65);
  col = mix(col, cloudCol, cloudMask * (0.28 + uMist * 0.36));

  // Subtle lower hemisphere grounding tint for PMREM IBL baking
  float below = smoothstep(-0.22, 0.02, dir.y);
  col = mix(vec3(0.20, 0.22, 0.16), col, below);

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}`,
  });

  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'universal-gradient-sky-dome';
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -1000;

  // Diagonal additive volumetric sunbeam shafts (HIGH_DETAIL only)
  const sunbeamGroup = new THREE.Group();
  sunbeamGroup.name = 'katberg-sunbeam-shafts';
  const sunbeamGeo = new THREE.PlaneGeometry(1, 1);
  const sunbeamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uColor: { value: new THREE.Color(0xffe1b0) },
      uOpacity: { value: 0.09 },
      uTime: { value: 0.0 },
      uCarPos: { value: new THREE.Vector3() },
      uCamPos: { value: new THREE.Vector3() },
    },
    vertexShader: `
varying vec2 vUv;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`,
    fragmentShader: `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uTime;
uniform vec3 uCarPos;
uniform vec3 uCamPos;
varying vec2 vUv;
varying vec3 vWorldPos;

void main() {
  float xFade = sin(vUv.x * 3.14159265);
  xFade = pow(max(xFade, 0.0), 1.85);
  float yFade = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.65, 1.0, vUv.y));
  float shimmer = 0.85 + 0.15 * sin(uTime * 0.45 + vWorldPos.x * 0.08 + vWorldPos.z * 0.06);

  // Strict sightline fade: 0.0 within 9.0m of camera and 5.0m of car
  float camFade = smoothstep(9.0, 22.0, distance(vWorldPos, uCamPos));
  float carFade = smoothstep(5.0, 14.0, distance(vWorldPos, uCarPos));

  float alpha = xFade * yFade * shimmer * camFade * carFade * uOpacity;
  if (alpha < 0.002) discard;
  gl_FragColor = vec4(uColor * alpha, alpha);
}`,
  });

  const sunbeamMeshes: THREE.Mesh[] = [];
  if (options.enableSunbeams !== false && beamAnchors.length > 0) {
    const up = new THREE.Vector3(0, 1, 0);
    const quatAlign = new THREE.Quaternion().setFromUnitVectors(up, sunDirection);
    const beamCount = Math.min(16, Math.max(12, beamAnchors.length));

    for (let i = 0; i < beamCount; i++) {
      const anchor = beamAnchors[i % beamAnchors.length];
      const side = i % 2 === 0 ? 1 : -1;
      const lat = side * (6.5 + rng() * 14.0);
      const width = 4.5 + rng() * 4.5;
      const height = 24 + rng() * 12;

      const beam = new THREE.Mesh(sunbeamGeo, sunbeamMat);
      beam.name = `katberg-sunbeam-${i}`;
      beam.position.set(
        anchor.position.x + anchor.right.x * lat,
        anchor.position.y + height * 0.36 + 2.0,
        anchor.position.z + anchor.right.z * lat
      );
      beam.quaternion.copy(quatAlign);
      beam.rotateY(rng() * Math.PI);
      beam.scale.set(width, height, 1);
      beam.renderOrder = 5;
      sunbeamGroup.add(beam);
      sunbeamMeshes.push(beam);
    }
  }

  const bakeEnvironment = (renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const bakeScene = new THREE.Scene();
    const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 24, 16), skyMat.clone());
    bakeScene.add(envSphere);
    const envRT = pmrem.fromScene(bakeScene, 0.035);
    envSphere.geometry.dispose();
    (envSphere.material as THREE.Material).dispose();
    pmrem.dispose();
    return envRT;
  };

  const update = (
    timeSec: number,
    cameraPos: THREE.Vector3,
    carPos: THREE.Vector3,
    mistFactor: number,
    _fogColor: THREE.Color,
    skyHorizon: THREE.Color,
    skyZenith: THREE.Color
  ) => {
    skyDome.position.copy(cameraPos);
    skyMat.uniforms.uTime.value = timeSec;
    skyMat.uniforms.uMist.value = mistFactor;
    skyMat.uniforms.uHorizon.value.copy(skyHorizon);
    skyMat.uniforms.uZenith.value.copy(skyZenith);

    sunbeamMat.uniforms.uTime.value = timeSec;
    sunbeamMat.uniforms.uCamPos.value.copy(cameraPos);
    sunbeamMat.uniforms.uCarPos.value.copy(carPos);
    sunbeamMat.uniforms.uOpacity.value = Math.max(0.0, (1.0 - mistFactor * 0.9) * 0.09);
  };

  const dispose = () => {
    skyGeo.dispose();
    skyMat.dispose();
    sunbeamGeo.dispose();
    sunbeamMat.dispose();
  };

  return {
    skyDome,
    skyMat,
    sunDirection,
    sunbeamGroup,
    sunbeamMeshes,
    sunbeamMat,
    bakeEnvironment,
    update,
    dispose,
  };
}

/**
 * Injects world-space dual-scale rotated anti-tiling (worldXZ / 5.0 + 37deg rotated worldXZ / 13.7)
 * across albedo, normal, roughness, and AO maps + +/-12% macro fBm albedo/roughness variation
 * and height-attenuated exponential fog (global-scope GLSL only).
 */
export function applyKatbergTerrainAntiTileAndHeightFog(
  mat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial,
  fogBaseY = 0.0,
  fogFalloffHeight = 68.0,
  _enableWarpedShoulder = false
): void {
  void _enableWarpedShoulder;
  const isLambert = Boolean((mat as THREE.MeshLambertMaterial).isMeshLambertMaterial);
  mat.userData.terrainAntiTilingActive = true;
  mat.customProgramCacheKey = () =>
    `katberg-terrain-hfog-dualtile-v6-${isLambert ? 'lambert' : 'std'}-${fogBaseY.toFixed(1)}-${fogFalloffHeight.toFixed(1)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uKbFogBaseY = { value: fogBaseY };
    shader.uniforms.uKbFogHeight = { value: fogFalloffHeight };

    const vertCommonExtra = `varying vec3 vKbWorldPos;`;
    const vertLatAssign = '';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
${vertCommonExtra}`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 kbWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
kbWp = instanceMatrix * kbWp;
#endif
vKbWorldPos = (modelMatrix * kbWp).xyz;${vertLatAssign}`
      );

    const fragShoulderDecls = '';
    const fragShoulderBlend = '';

    let frag = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uKbFogBaseY;
uniform float uKbFogHeight;
varying vec3 vKbWorldPos;
${fragShoulderDecls}
float kbTerHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float kbTerNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(kbTerHash(i), kbTerHash(i + vec2(1.0, 0.0)), u.x),
    mix(kbTerHash(i + vec2(0.0, 1.0)), kbTerHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
float kbTerFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += a * kbTerNoise(p);
    p *= 2.05;
    a *= 0.5;
  }
  return v;
}
float kbComputeEdgeWarp(vec2 worldXZ) {
  float macro = (kbTerNoise(worldXZ * 0.42) - 0.5) * 1.55;
  float micro = (kbTerNoise(worldXZ * 1.35) - 0.5) * 0.55;
  return macro + micro;
}`
      )
      .replace(
        '#include <map_fragment>',
        `vec2 kbUvWarp = vec2(
  kbTerNoise(vKbWorldPos.xz * 0.075) - 0.5,
  kbTerNoise(vKbWorldPos.xz * 0.075 + vec2(17.3, -11.9)) - 0.5
) * 0.24;
vec2 kbUv0 = vKbWorldPos.xz / 5.0 + kbUvWarp;
mat2 kbRot37 = mat2(0.79863551, -0.60181502, 0.60181502, 0.79863551);
vec2 kbUv1 = (kbRot37 * vKbWorldPos.xz) / 13.7;
float kbScaleMix = mix(0.20, 0.80, smoothstep(0.28, 0.72, kbTerFbm(vKbWorldPos.xz * 0.038 + vec2(3.1, -5.7))));
float kbMacroVar = clamp(kbTerFbm(vKbWorldPos.xz * 0.018), 0.0, 1.0);
float kbMicroVar = kbTerNoise(vKbWorldPos.xz * 0.22);
#ifdef USE_MAP
  vec4 kbMap0 = texture2D( map, kbUv0 );
  vec4 kbMap1 = texture2D( map, kbUv1 );
  vec4 sampledDiffuseColor = mix( kbMap0, kbMap1, kbScaleMix );
  #ifdef DECODE_VIDEO_TEXTURE
    sampledDiffuseColor = sRGBTransferEOTF( sampledDiffuseColor );
  #endif
  diffuseColor *= sampledDiffuseColor;
#endif`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
diffuseColor.rgb *= mix(0.88, 1.12, clamp(kbMacroVar * 0.78 + kbMicroVar * 0.22, 0.0, 1.0));
${fragShoulderBlend}`
      );

    if (!isLambert) {
      frag = frag
        .replace(
          '#include <roughnessmap_fragment>',
          `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  vec4 kbRough0 = texture2D( roughnessMap, kbUv0 );
  vec4 kbRough1 = texture2D( roughnessMap, kbUv1 );
  roughnessFactor *= mix( kbRough0.g, kbRough1.g, kbScaleMix );
#endif
roughnessFactor = clamp(roughnessFactor * mix(0.88, 1.12, kbMacroVar), 0.24, 1.0);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#ifdef USE_NORMALMAP_OBJECTSPACE
  normal = mix(texture2D( normalMap, kbUv0 ).xyz, texture2D( normalMap, kbUv1 ).xyz, kbScaleMix) * 2.0 - 1.0;
  #ifdef FLIP_SIDED
    normal = - normal;
  #endif
  #ifdef DOUBLE_SIDED
    normal = normal * faceDirection;
  #endif
  normal = normalize( normalMatrix * normal );
#elif defined( USE_NORMALMAP_TANGENTSPACE )
  vec3 kbMapN0 = texture2D( normalMap, kbUv0 ).xyz * 2.0 - 1.0;
  vec3 kbMapN1 = texture2D( normalMap, kbUv1 ).xyz * 2.0 - 1.0;
  #if defined( USE_PACKED_NORMALMAP )
    kbMapN0 = vec3( kbMapN0.xy, sqrt( saturate( 1.0 - dot( kbMapN0.xy, kbMapN0.xy ) ) ) );
    kbMapN1 = vec3( kbMapN1.xy, sqrt( saturate( 1.0 - dot( kbMapN1.xy, kbMapN1.xy ) ) ) );
  #endif
  kbMapN0.xy *= normalScale;
  kbMapN1.xy *= normalScale;
  #ifndef USE_TANGENT
    mat3 kbTbn0 = getTangentFrame( - vViewPosition, nonPerturbedNormal, kbUv0 );
    mat3 kbTbn1 = getTangentFrame( - vViewPosition, nonPerturbedNormal, kbUv1 );
    vec3 kbNorm0 = kbTbn0 * kbMapN0;
    vec3 kbNorm1 = kbTbn1 * kbMapN1;
    if ( dot( kbNorm0, kbNorm0 ) < 1e-6 ) kbNorm0 = nonPerturbedNormal;
    if ( dot( kbNorm1, kbNorm1 ) < 1e-6 ) kbNorm1 = nonPerturbedNormal;
    normal = normalize( mix( normalize( kbNorm0 ), normalize( kbNorm1 ), kbScaleMix ) );
  #else
    mat2 kbInvRot37 = mat2(0.79863551, 0.60181502, -0.60181502, 0.79863551);
    vec3 kbRotN1 = vec3( kbInvRot37 * kbMapN1.xy, kbMapN1.z );
    normal = normalize( tbn * mix( kbMapN0, kbRotN1, kbScaleMix ) );
  #endif
#elif defined( USE_BUMPMAP )
  normal = perturbNormalArb( - vViewPosition, normal, dHdxy_fwd(), faceDirection );
#endif`
        )
        .replace(
          '#include <aomap_fragment>',
          `#ifdef USE_AOMAP
  float kbAo0 = texture2D( aoMap, kbUv0 ).r;
  float kbAo1 = texture2D( aoMap, kbUv1 ).r;
  float ambientOcclusion = ( mix( kbAo0, kbAo1, kbScaleMix ) - 1.0 ) * aoMapIntensity + 1.0;
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  #if defined( USE_CLEARCOAT )
    clearcoatSpecularIndirect *= ambientOcclusion;
  #endif
  #if defined( USE_SHEEN )
    sheenSpecularIndirect *= ambientOcclusion;
  #endif
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
  #endif
#endif`
        );
    }

    frag = frag.replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
  #ifdef FOG_EXP2
    float kbHeightT = clamp((vKbWorldPos.y - uKbFogBaseY) / max(1.0, uKbFogHeight), 0.0, 1.0);
    float kbHeightWeight = mix(1.0, 0.44, kbHeightT);
    float kbAdjDensity = fogDensity * kbHeightWeight;
    float fogFactor = 1.0 - exp(-kbAdjDensity * kbAdjDensity * vFogDepth * vFogDepth);
  #else
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
#endif`
    );

    shader.fragmentShader = frag;
  };
  mat.needsUpdate = true;
}

/**
 * Injects world-space fBm micro-albedo/roughness breakup (+/-12%) AND smooth per-vertex
 * dynamic wetness blending (aWetness attribute) so wet mud ranges never create hard bands!
 */
export function applyKatbergRoadAntiTile(
  mat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial,
  wetSoilHex = 0x4b3727,
  vergeFeather?: {
    soilHex: number;
    grassHexA: number;
    grassHexB: number;
    detailMeanByte?: number;
    edgeU?: number;
  }
): void {
  const isLambert = Boolean((mat as THREE.MeshLambertMaterial).isMeshLambertMaterial);
  const wetCol = new THREE.Color().setHex(wetSoilHex, THREE.SRGBColorSpace);
  const detailScale = vergeFeather ? Math.pow((vergeFeather.detailMeanByte ?? 206) / 255, 2.2) : 0.62;
  const soilCol = new THREE.Color().setHex(vergeFeather?.soilHex ?? 0x625039, THREE.SRGBColorSpace).multiplyScalar(detailScale);
  const grassColA = new THREE.Color().setHex(vergeFeather?.grassHexA ?? 0x3e5629, THREE.SRGBColorSpace).multiplyScalar(detailScale);
  const grassColB = new THREE.Color().setHex(vergeFeather?.grassHexB ?? 0x627a34, THREE.SRGBColorSpace).multiplyScalar(detailScale);
  const edgeU = vergeFeather?.edgeU ?? 0.11;
  mat.customProgramCacheKey = () =>
    `katberg-road-antitile-wet-v6-${isLambert ? 'lambert' : 'std'}-${wetSoilHex}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uKbWetSoil = { value: wetCol };
    void soilCol;
    void grassColA;
    void grassColB;
    void edgeU;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aWetness;
varying vec3 vKbRoadWorld;
varying float vKbWetness;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vKbRoadWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
vKbWetness = aWetness;`
      );
    let roadFrag = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uKbWetSoil;
varying vec3 vKbRoadWorld;
varying float vKbWetness;
float kbRdHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float kbRdNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(kbRdHash(i), kbRdHash(i + vec2(1.0, 0.0)), u.x),
    mix(kbRdHash(i + vec2(0.0, 1.0)), kbRdHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float kbRdMacro = kbRdNoise(vKbRoadWorld.xz * 0.11) * 0.65 + kbRdNoise(vKbRoadWorld.xz * 0.31) * 0.35;
diffuseColor.rgb *= mix(0.88, 1.12, kbRdMacro);
float kbWetNoise = kbRdNoise(vKbRoadWorld.xz * 0.24) * 0.6 + 0.4;
float kbWetAmt = clamp(vKbWetness * kbWetNoise, 0.0, 1.0);
diffuseColor.rgb = mix(diffuseColor.rgb, uKbWetSoil, kbWetAmt * 0.54);`
      );
    if (!isLambert) {
      roadFrag = roadFrag.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor * (0.90 + 0.18 * kbRdMacro), 0.24, 1.0);
float kbWetRoughMask = clamp(vKbWetness * (0.5 + 0.5 * kbRdNoise(vKbRoadWorld.xz * 0.28)), 0.0, 1.0);
roughnessFactor = mix(roughnessFactor, max(0.24, roughnessFactor * 0.48), kbWetRoughMask);`
      );
    }
    shader.fragmentShader = roadFrag;
  };
  mat.needsUpdate = true;
}

const _snapTarget = new THREE.Vector3();

/**
 * Texel-snaps the directional shadow frustum to eliminate shadow edge shimmer when driving.
 */
export function updateTexelSnappedSunShadow(
  sunLight: THREE.DirectionalLight,
  focusPos: THREE.Vector3,
  sunDir: THREE.Vector3,
  frustumHalfSpan = 60,
  sunDistance = 135
): void {
  const mapW = sunLight.shadow.mapSize.x || 2048;
  const worldUnitsPerTexel = (frustumHalfSpan * 2) / mapW;

  _snapTarget.set(
    Math.round(focusPos.x / worldUnitsPerTexel) * worldUnitsPerTexel,
    Math.round(focusPos.y / worldUnitsPerTexel) * worldUnitsPerTexel,
    Math.round(focusPos.z / worldUnitsPerTexel) * worldUnitsPerTexel
  );

  sunLight.target.position.copy(_snapTarget);
  sunLight.position.copy(_snapTarget).addScaledVector(sunDir, sunDistance);
}
