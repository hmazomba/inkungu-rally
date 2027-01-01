import * as THREE from 'three';

/**
 * Global-scope GLSL height-blended road-edge alpha breakup.
 * Zero nested functions, no reversed smoothstep, pure procedural noise.
 *
 * Uses a dedicated `aRoadEdgeU` attribute (0.0 at outer ribbon rim -> 0.24 at
 * drivable road edge -> 0.5 at centerline -> 0.76 -> 1.0 at opposite outer rim)
 * so the drivable gravel texture UV never stretches while the feathered wing
 * interlocks organically with the real grass terrain beneath.
 */
export const ROAD_EDGE_ALPHA_GLSL = /* glsl */ `
float roadHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float roadNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(roadHash21(i), roadHash21(i + vec2(1.0, 0.0)), f.x),
    mix(roadHash21(i + vec2(0.0, 1.0)), roadHash21(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
float computeRoadEdgeAlpha(float uAcross, vec2 worldXZ) {
  float distFromEdge = min(uAcross, 1.0 - uAcross);
  // Guarantee alpha reaches 0.0 before the outer ribbon rim (eliminates hard polygon-edge clips)
  float rimGuard = smoothstep(0.0, 0.055, distFromEdge);
  // Continuous 0.0 -> 1.0 gradient across the full feathered wing
  float edgeMask = smoothstep(0.02, 0.24, distFromEdge);
  // Macro meandering confined cleanly inside the wing (never pulls seams past 0 or 0.24)
  float shiftWeight = smoothstep(0.02, 0.13, distFromEdge) * (1.0 - smoothstep(0.18, 0.24, distFromEdge));
  float macroShift = ((roadNoise2D(worldXZ * 0.28) - 0.5) * 0.24
                    + (roadNoise2D(worldXZ * 0.68 + vec2(11.3, -7.1)) - 0.5) * 0.11) * shiftWeight;
  // 3-octave gravel/dirt height breakup
  float gritHeight = roadNoise2D(worldXZ * 2.1) * 0.58
                   + roadNoise2D(worldXZ * 6.4) * 0.29
                   + roadNoise2D(worldXZ * 14.5) * 0.13;
  float hBlend = (edgeMask + macroShift) + (gritHeight - 0.5) * 0.62;
  float feathered = smoothstep(0.18, 0.72, hBlend) * rimGuard;
  // Strictly lock drivable road lane (>= 0.24) fully opaque
  float laneLock = smoothstep(0.205, 0.245, distFromEdge);
  return max(feathered, laneLock);
}
`;

export interface RoadEdgeAlphaOptions {
  /** Render order assigned to the road-ribbon mesh (default -5). */
  renderOrder?: number;
}

/**
 * Configures a road-ribbon material as a transparent height-masked overlay that
 * feathers organically into the unified grass terrain beneath.
 * Safe to chain on top of any existing `onBeforeCompile` patch (e.g. anti-tiling / wetness).
 */
export function applyRoadEdgeAlphaFeather(
  material: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial,
  roadMesh?: THREE.Mesh,
  options: RoadEdgeAlphaOptions = {}
): void {
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey;

  material.transparent = true;
  material.depthWrite = false;
  material.depthTest = true;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -2;
  material.polygonOffsetUnits = -2;

  if (roadMesh) {
    roadMesh.renderOrder = options.renderOrder ?? -5;
  }

  material.customProgramCacheKey = () =>
    `${prevKey ? prevKey() : material.type}-road-edge-alpha-v2`;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile(shader, renderer);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aRoadEdgeU;
varying float vRoadEdgeU;
varying vec3 vRoadAlphaWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 reWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
reWp = instanceMatrix * reWp;
#endif
vRoadAlphaWorldPos = (modelMatrix * reWp).xyz;
vRoadEdgeU = aRoadEdgeU;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vRoadEdgeU;
varying vec3 vRoadAlphaWorldPos;
${ROAD_EDGE_ALPHA_GLSL}`
      )
      .replace(
        '#include <dithering_fragment>',
        `float roadEdgeAlpha = computeRoadEdgeAlpha(vRoadEdgeU, vRoadAlphaWorldPos.xz);
if (roadEdgeAlpha <= 0.008) discard;
float roadRimAo = mix(0.88, 1.0, smoothstep(0.02, 0.22, min(vRoadEdgeU, 1.0 - vRoadEdgeU)));
gl_FragColor.rgb *= roadRimAo;
gl_FragColor.a *= roadEdgeAlpha;
#include <dithering_fragment>`
      );
  };

  material.needsUpdate = true;
}

/**
 * Shared low-poly pebble prototype (0.04m–0.11m when instanced around 0.7..1.7 scale)
 * for physically breaking up the feathered gravel-to-grass shoulder silhouette.
 */
export function createShoulderPebbleGeometry(): THREE.BufferGeometry {
  const geo = new THREE.DodecahedronGeometry(0.06, 0);
  geo.scale(1.25, 0.55, 1.0);
  geo.computeVertexNormals();
  return geo;
}
