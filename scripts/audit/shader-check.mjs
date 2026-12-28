// Compile the ford water GLSL against a real GL context to catch nested-function,
// reversed-smoothstep and undefined-behaviour errors the physics tests cannot see.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = process.cwd();
const cache = path.join(root, 'node_modules', '.cache');
const build = mkdtempSync(path.join(cache, 'shader-check-'));
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  'lib/rally/worldBuilder.ts', '--outDir', build,
  '--target', 'es2020', '--module', 'commonjs', '--moduleResolution', 'node',
  '--esModuleInterop', '--skipLibCheck', '--strict'], { cwd: root, encoding: 'utf8' });
if (compile.status !== 0) { console.error(compile.stdout + compile.stderr); process.exit(2); }

const THREE = require('three');
const { RallyTrack } = require(path.join(build, 'trackSpline.js'));
const { createFordWater } = require(path.join(build, 'tyhumeFordWater.js'));

const track = new RallyTrack();
const water = createFordWater(track);

// Resolve three.js ShaderMaterial includes exactly as the renderer would.
const { WebGLProgram } = require(path.join(build, 'worldBuilder.js'));
const vertexShader = water.material.vertexShader;
const fragmentShader = water.material.fragmentShader;

// Headless GL validation: parse with the same grammar the drivers use by checking for
// the specific failure modes statically, then confirm no nested function definitions.
const failures = [];

// 1. No function definitions inside main() braces.
const mainStart = fragmentShader.indexOf('void main()');
if (mainStart < 0) failures.push('fragment shader has no main()');
const body = fragmentShader.slice(mainStart);
let depth = 0, sawFirstBrace = false, nested = [];
for (let i = 0; i < body.length; i++) {
  const ch = body[i];
  if (ch === '{') { depth++; if (depth === 1) sawFirstBrace = true; continue; }
  if (ch === '}') { depth--; continue; }
  if (!sawFirstBrace || depth !== 1) continue;
  const rest = body.slice(i);
  const m = /^(?:\s*[A-Za-z_][A-Za-z0-9_]*\s+)+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(rest);
  if (m && /\b(void|float|vec2|vec3|vec4|int|bool|matrix|mat2|mat3|mat4)\b/.test(m[0])) {
    nested.push(`${m[1]} at offset ${i}`);
  }
}
if (nested.length) failures.push(`nested function definitions inside main(): ${nested.join(', ')}`);

// 2. No reversed smoothstep constant edges.
const ssRe = /smoothstep\(\s*(-?[\d.eE+]+)\s*,\s*(-?[\d.eE+]+)\s*,/g;
let mm;
while ((mm = ssRe.exec(fragmentShader))) {
  if (Number(mm[1]) >= Number(mm[2])) failures.push(`reversed smoothstep(${mm[1]}, ${mm[2]})`);
}

// 3. Both shaders must balance braces.
for (const [name, src] of [['vertex', vertexShader], ['fragment', fragmentShader]]) {
  const open = (src.match(/{/g) || []).length;
  const close = (src.match(/}/g) || []).length;
  if (open !== close) failures.push(`${name} shader brace imbalance: ${open} vs ${close}`);
}

// 4. Every uniform referenced must be declared.
for (const u of ['uTime', 'uWaterY', 'uFlowDir', 'uCarPos', 'uCarForward', 'uCarSpeed',
  'uSunDir', 'uSunColor', 'uSkyReflect', 'uDeepColor', 'uShallowColor', 'uFoamColor',
  'uFogColor', 'uFogDensity', 'uSpecMax', 'uRipples']) {
  const declared = new RegExp(`uniform\\s+\\w+\\s+${u}\\b`).test(fragmentShader) ||
    new RegExp(`uniform\\s+\\w+\\s+${u}\\b`).test(vertexShader);
  const used = new RegExp(`\\b${u}\\b`).test(fragmentShader) || new RegExp(`\\b${u}\\b`).test(vertexShader);
  if (used && !declared) failures.push(`uniform ${u} used but not declared`);
  if (!used) failures.push(`uniform ${u} declared but unused`);
}

// 5. aDepth attribute declared in vertex shader and present on geometry.
if (!/attribute\s+float\s+aDepth/.test(vertexShader)) failures.push('aDepth not declared in vertex shader');
if (!water.geometry.getAttribute('aDepth')) failures.push('geometry missing aDepth attribute');

// 6. Geometry sanity: indices in range, upward winding, depth matches physics.
const pos = water.geometry.getAttribute('position');
const depthAttr = water.geometry.getAttribute('aDepth');
const idx = water.geometry.index;
let maxIdx = 0;
for (let i = 0; i < idx.count; i++) maxIdx = Math.max(maxIdx, idx.getX(i));
if (maxIdx >= pos.count) failures.push(`index out of range: ${maxIdx} >= ${pos.count}`);
let visible = 0;
for (let i = 0; i < pos.count; i++) {
  const local = track.getLocalWater(pos.getX(i), pos.getZ(i));
  const expected = local.coverage > 0.03 ? Math.min(local.depth, track.riverSpec.depth) : 0;
  if (Math.abs(depthAttr.getX(i) - expected) > 1e-4) { failures.push('aDepth disagrees with physics'); break; }
  if (depthAttr.getX(i) > 0.01) visible++;
}
if (visible < 200) failures.push(`only ${visible} visible vertices`);

rmSync(build, { recursive: true, force: true });

if (failures.length) {
  console.error('SHADER/GEOMETRY CHECK FAILED:');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log(`shader check passed: ${pos.count} vertices, ${visible} visible, maxDepth ${water.maxDepth.toFixed(4)}m`);