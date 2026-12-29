import * as THREE from 'three';

export interface ImpostorAtlasResult {
  texture: THREE.Texture;
  material: THREE.ShaderMaterial;
  quadGeo: THREE.BufferGeometry;
  cellCount: number;
  dispose: () => void;
}

/**
 * Load-time offscreen WebGLRenderTarget baker generating an 8-azimuth (+ slight elevated pitch)
 * billboard impostor atlas for distant hero trees (2 tris/tree, renders 1000+ horizon trees in 1 draw call).
 */
export function bakeTreeImpostorAtlas(
  renderer: THREE.WebGLRenderer,
  prototype: THREE.Object3D,
  options: { cellSize?: number; heightM?: number; widthM?: number } = {}
): ImpostorAtlasResult {
  const cellSize = options.cellSize ?? 128;
  const cols = 4;
  const rows = 2;
  const atlasW = cols * cellSize;
  const atlasH = rows * cellSize;

  const box = new THREE.Box3().setFromObject(prototype);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  const hM = options.heightM ?? Math.max(4, size.y);
  const wM = options.widthM ?? Math.max(3, Math.max(size.x, size.z) * 1.08);
  const halfExtent = Math.max(hM, wM) * 0.56;

  const rt = new THREE.WebGLRenderTarget(atlasW, atlasH, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: true,
  });
  rt.texture.colorSpace = THREE.SRGBColorSpace;

  const bakeScene = new THREE.Scene();
  const clone = prototype.clone(true);
  clone.position.set(-center.x, -box.min.y, -center.z);
  bakeScene.add(clone);

  const hemi = new THREE.HemisphereLight(0xc2dcf2, 0x4f4636, 1.4);
  const sun = new THREE.DirectionalLight(0xffe6c2, 2.2);
  sun.position.set(12, 16, 10);
  bakeScene.add(hemi, sun);

  const ortho = new THREE.OrthographicCamera(
    -halfExtent,
    halfExtent,
    hM * 1.06,
    -hM * 0.04,
    0.1,
    120
  );

  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevClearAlpha = renderer.getClearAlpha();
  const prevClearColor = new THREE.Color();
  renderer.getClearColor(prevClearColor);
  const prevToneMapping = renderer.toneMapping;

  renderer.toneMapping = THREE.NoToneMapping;
  renderer.autoClear = false;
  renderer.setRenderTarget(rt);
  renderer.setClearColor(0x000000, 0);
  renderer.clear(true, true, false);

  const radius = Math.max(20, halfExtent * 3.0);
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const col = i % cols;
    const row = Math.floor(i / cols);
    ortho.position.set(Math.sin(angle) * radius, hM * 0.54, Math.cos(angle) * radius);
    ortho.lookAt(0, hM * 0.5, 0);
    renderer.setViewport(col * cellSize, row * cellSize, cellSize, cellSize);
    renderer.setScissor(col * cellSize, row * cellSize, cellSize, cellSize);
    renderer.setScissorTest(true);
    renderer.render(bakeScene, ortho);
  }

  renderer.setScissorTest(false);
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClearColor, prevClearAlpha);
  renderer.autoClear = prevAutoClear;
  renderer.toneMapping = prevToneMapping;

  // Grounded quad prototype (min.y === 0)
  const quadGeo = new THREE.PlaneGeometry(wM * 1.15, hM * 1.06);
  quadGeo.translate(0, hM * 0.52, 0);

  const material = new THREE.ShaderMaterial({
    transparent: false,
    depthWrite: true,
    side: THREE.DoubleSide,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uAtlas: { value: rt.texture },
      uAlphaTest: { value: 0.42 },
    },
    vertexShader: `
attribute vec3 aColorTint;
varying vec2 vImpUv;
varying vec3 vTint;
#include <fog_pars_vertex>
void main() {
  #ifdef USE_INSTANCING
    vec3 instPos = instanceMatrix[3].xyz;
    float instScaleX = length(instanceMatrix[0].xyz);
    float instScaleY = length(instanceMatrix[1].xyz);
    vec2 toCam = normalize(cameraPosition.xz - instPos.xz + vec2(0.0001));
    vec3 rightVec = vec3(toCam.y, 0.0, -toCam.x);
    vec3 upVec = vec3(0.0, 1.0, 0.0);
    vec3 worldPos = instPos + rightVec * (position.x * instScaleX) + upVec * (position.y * instScaleY);

    float instFwdAngle = atan(instanceMatrix[0].z, instanceMatrix[0].x);
    float camAngle = atan(toCam.x, toCam.y);
    float rel = mod(camAngle - instFwdAngle + 6.2831853, 6.2831853);
    float frameIdx = floor(mod(rel / 6.2831853 * 8.0 + 0.5, 8.0));
    float col = mod(frameIdx, 4.0);
    float row = floor(frameIdx / 4.0);
    vImpUv = vec2((col + uv.x) / 4.0, (row + uv.y) / 2.0);
    vTint = vec3(1.0);
    #ifdef USE_INSTANCING_COLOR
      vTint = instanceColor;
    #endif
    vec4 mvPosition = viewMatrix * vec4(worldPos, 1.0);
  #else
    vImpUv = vec2(uv.x / 4.0, uv.y / 2.0);
    vTint = vec3(1.0);
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  #endif
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
uniform sampler2D uAtlas;
uniform float uAlphaTest;
varying vec2 vImpUv;
varying vec3 vTint;
#include <fog_pars_fragment>
void main() {
  vec4 tex = texture2D(uAtlas, vImpUv);
  if (tex.a < uAlphaTest) discard;
  gl_FragColor = vec4(max(tex.rgb * vTint, vec3(0.0)), 1.0);
  #include <fog_fragment>
}`,
  });

  return {
    texture: rt.texture,
    material,
    quadGeo,
    cellCount: 8,
    dispose: () => {
      quadGeo.dispose();
      material.dispose();
      rt.dispose();
    },
  };
}
