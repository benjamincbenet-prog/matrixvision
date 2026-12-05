import * as THREE from 'three';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';

// ---------------------------------------------------------------------------
// Glyph atlas: mirrored half-width katakana + digits, drawn white on black.
// ---------------------------------------------------------------------------
const GRID = 8; // 8x8 = 64 glyphs
function makeAtlas() {
  const size = 1024, cell = size / GRID;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, size, size);
  const chars = [];
  for (let i = 0xff66; i <= 0xff9d; i++) chars.push(String.fromCharCode(i)); // 56 katakana
  chars.push(...'01234579'.split(''));                                        // + 8 = 64
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `bold ${cell * 0.8}px "Noto Sans CJK JP", "MS Gothic", "Hiragino Kaku Gothic Pro", monospace`;
  chars.forEach((ch, i) => {
    const x = (i % GRID) * cell + cell / 2;
    const y = Math.floor(i / GRID) * cell + cell / 2;
    g.save();
    g.translate(x, y);
    if (i < 56) g.scale(-1, 1); // mirrored, like the film
    g.fillText(ch, 0, 0);
    g.restore();
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 4;
  return tex;
}

// ---------------------------------------------------------------------------
// Matrix material: world-space "digital rain" projected onto any surface.
// Works on static, detected and skinned (hand) meshes.
// ---------------------------------------------------------------------------
const shared = {
  uTime: { value: 0 },
  uAtlas: { value: makeAtlas() },
  uGrid: { value: GRID },
  uCell: { value: 0.04 },          // glyph size in metres
  uScan: { value: 0 },              // radius of the reveal wave
  uOrigin: { value: new THREE.Vector3(0, 1.6, 0) },
  uTint: { value: new THREE.Vector3(0.12, 1.0, 0.38) }, // code colour
  uShift: { value: 0 },             // 0 off, 1 cycle, 2 rainbow, 3 glitch (RGB split)
  uShiftSpeed: { value: 1 },
  uProximity: { value: 1 },         // brighten anything within ~1 m (for walking around)
};

const MATRIX_GLSL = /* glsl */ `
uniform float uTime, uGrid, uCell, uScan, uBoost;
uniform vec3 uOrigin;
uniform sampler2D uAtlas;
uniform vec3 uTint;
uniform float uShift, uShiftSpeed, uProximity;

float h21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Rotate a colour's hue around the grey axis.
vec3 hueShift(vec3 c, float a) {
  const vec3 k = vec3(0.57735);
  float ca = cos(a);
  return max(c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca), 0.0);
}

// Colour-shift modes: 1 = whole world cycles hue, 2 = rainbow across space.
vec3 shiftColor(vec3 c, vec3 wp) {
  if (uShift > 0.5 && uShift < 1.5) return hueShift(c, uTime * 0.25 * uShiftSpeed);
  if (uShift > 1.5 && uShift < 2.5) return hueShift(c, uTime * 0.25 * uShiftSpeed + wp.y * 2.0 + (wp.x + wp.z) * 0.8);
  return c;
}

vec3 matrixCodeN(vec3 wp, vec3 n) {
  vec3 an = abs(n);
  vec2 uv; float face;
  if (an.y > an.x && an.y > an.z) { uv = wp.xz;                              face = 1.0; }
  else if (an.x > an.z)          { uv = vec2(-wp.z * sign(n.x), wp.y);       face = 2.0; }
  else                           { uv = vec2( wp.x * sign(n.z), wp.y);       face = 3.0; }

  float cs = uCell / uBoost;            // hands get finer glyphs
  vec2 g = uv / cs;
  vec2 cell = floor(g);
  vec2 f = fract(g);

  // Per-column rain parameters.
  float colId = cell.x + face * 7919.0;
  float r1 = h21(vec2(colId, 1.3));
  float r2 = h21(vec2(colId, 7.7));
  float r3 = h21(vec2(colId, 4.1));
  float speed  = mix(4.0, 14.0, r1);            // cells / second
  float len    = mix(8.0, 36.0, r2);            // trail length in cells
  float period = len + mix(6.0, 50.0, r3);
  float ph = mod(cell.y + uTime * speed + r3 * 997.0, period); // 0 = head
  float lit = clamp(1.0 - ph / len, 0.0, 1.0);
  lit = pow(lit, 1.6);
  float head = 1.0 - step(1.0, ph);

  // Glyph choice flickers at a per-cell rate.
  float rate = mix(0.3, 5.0, h21(cell + 3.7 + face));
  float tick = floor(uTime * rate + h21(cell) * 10.0);
  float gi = floor(h21(vec2(cell.x + tick * 17.0, cell.y + face * 31.0)) * uGrid * uGrid);
  vec2 base = vec2(mod(gi, uGrid), uGrid - 1.0 - floor(gi / uGrid));
  vec2 pad = f * 0.8 + 0.1;
  vec2 dx = dFdx(g) * 0.8 / uGrid, dy = dFdy(g) * 0.8 / uGrid;
  float glyph = textureGrad(uAtlas, (base + pad) / uGrid, dx, dy).r;
  vec3 tint = shiftColor(uTint, wp);
  float bright = lit * 1.5 + 0.06;

  vec3 c = tint * glyph * bright;
  c += mix(tint, vec3(1.0), 0.75) * glyph * head * 1.2;

  if (uShift > 2.5) {
    // Glitch: offset red / blue copies of each glyph (RGB split), with bursts.
    float burst = step(0.9, h21(vec2(floor(uTime * 6.0 * uShiftSpeed), face + cell.y * 0.01)));
    float amt = (0.07 + 0.3 * burst) * (0.6 + 0.4 * sin(uTime * uShiftSpeed * 1.7 + cell.y * 0.3));
    vec2 off = vec2(amt, amt * 0.3 * burst);
    float gr = textureGrad(uAtlas, (base + clamp(pad + off, 0.0, 1.0)) / uGrid, dx, dy).r;
    float gb = textureGrad(uAtlas, (base + clamp(pad - off, 0.0, 1.0)) / uGrid, dx, dy).r;
    float k = (bright + head) * (1.0 + burst);
    c += vec3(1.0, 0.08, 0.15) * max(gr - glyph, 0.0) * k;
    c += vec3(0.1, 0.35, 1.0) * max(gb - glyph, 0.0) * k;
  }
  c += tint * 0.015;                           // faint surface glow so shape reads
  c *= uBoost > 1.0 ? 1.6 : 1.0;

  // Distance falloff.
  float camDist = distance(wp, cameraPosition);
  c *= mix(1.0, 0.3, smoothstep(2.5, 9.0, camDist));

  // Proximity: fill in nearby surfaces so obstacles stand out (not on your own hands).
  if (uProximity > 0.5 && uBoost <= 1.0) {
    float near = 1.0 - smoothstep(0.35, 1.3, camDist);
    c += tint * near * (0.16 + 0.6 * glyph);
  }

  // Reveal wave emanating from the viewer.
  float d = distance(wp, uOrigin);
  float ring = exp(-pow((d - uScan) * 5.0, 2.0));
  c = (d < uScan ? c : vec3(0.0)) + tint * ring * (0.25 + glyph);
  return c;
}

// Flat normal from screen-space derivatives (no vertex normals needed).
vec3 matrixCode(vec3 wp) {
  return matrixCodeN(wp, normalize(cross(dFdx(wp), dFdy(wp))));
}
`;

function makeMatrixMaterial(boost = 1) {
  const mat = new THREE.MeshBasicMaterial({ color: 0x000000 });
  const uniforms = { ...shared, uBoost: { value: boost } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'varying vec3 vWorldPos;\n' + shader.vertexShader.replace(
      '#include <project_vertex>',
      '#include <project_vertex>\n vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
    );
    shader.fragmentShader = 'varying vec3 vWorldPos;\n' + MATRIX_GLSL + shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      '#include <dithering_fragment>\n gl_FragColor = vec4(matrixCode(vWorldPos), 1.0);'
    );
  };
  mat.customProgramCacheKey = () => 'matrix-' + boost;
  mat.userData.uniforms = uniforms;
  return mat;
}

const roomMat = makeMatrixMaterial(1);
const handMat = makeMatrixMaterial(1.8);

// ---------------------------------------------------------------------------
// Live depth layer (WebXR depth-sensing). Each depth pixel is turned back into
// a world position and coded with the same rain, so people, pets and anything
// that moved since the room scan show up too. Silhouette edges glow.
// ---------------------------------------------------------------------------
const depthUniforms = {
  ...shared,
  uBoost: { value: 1 },
  uDepth: { value: null },
  uLayer: { value: 0 },
  uViewport: { value: new THREE.Vector4(0, 0, 1, 1) },
  uInvProj: { value: new THREE.Matrix4() },
  uProj: { value: new THREE.Matrix4() },
  uCamWorld: { value: new THREE.Matrix4() },
  uCodeOn: { value: 1 },
  uEdgeOn: { value: 1 },
  uEdgeStrength: { value: 0.4 },
  uEdgeTex: { value: null },
  uBias: { value: 0 },
  uEdgeColor: { value: new THREE.Color() },
};
const depthMat = new THREE.ShaderMaterial({
  uniforms: depthUniforms,
  vertexShader: /* glsl */ `
    void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: MATRIX_GLSL + /* glsl */ `
    uniform sampler2DArray uDepth;
    uniform float uLayer;
    uniform vec4 uViewport;
    uniform mat4 uInvProj, uProj, uCamWorld;
    uniform sampler2DArray uEdgeTex;
    uniform float uCodeOn, uEdgeOn, uEdgeStrength, uBias;
    uniform vec3 uEdgeColor;

    vec3 viewPos(vec2 uv) {
      float d = texture(uDepth, vec3(uv, uLayer)).r;
      vec4 v = uInvProj * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
      return v.xyz / v.w;
    }

    void main() {
      vec2 uv = (gl_FragCoord.xy - uViewport.xy) / uViewport.zw;
      float d = texture(uDepth, vec3(uv, uLayer)).r;
      if (d <= 0.0 || d >= 0.9999) discard;          // no depth data here

      // Smooth normal from neighbouring depth samples (raw depth is noisy/low-res).
      vec2 o = 2.0 / vec2(textureSize(uDepth, 0).xy);
      vec3 vp = viewPos(uv);
      vec3 x1 = viewPos(uv + vec2(o.x, 0.0)), x0 = viewPos(uv - vec2(o.x, 0.0));
      vec3 y1 = viewPos(uv + vec2(0.0, o.y)), y0 = viewPos(uv - vec2(0.0, o.y));
      vec3 n = normalize(mat3(uCamWorld) * normalize(cross(x1 - x0, y1 - y0)));
      vec3 wp = (uCamWorld * vec4(vp, 1.0)).xyz;

      float dist = length(vp);
      vec3 c = uCodeOn > 0.5 ? matrixCodeN(wp, n) : vec3(0.0);

      // Outlines from the edge pre-pass (smoothly filtered, so not blocky).
      float edge = 0.0;
      if (uEdgeOn > 0.5) {
        edge = texture(uEdgeTex, vec3(uv, uLayer)).r;
        edge *= uEdgeStrength * mix(1.0, 0.3, smoothstep(2.5, 9.0, dist));
        if (uCodeOn > 0.5 && distance(wp, uOrigin) > uScan) edge = 0.0;
      }
      c += shiftColor(uEdgeColor, wp) * edge;
      if (uCodeOn < 0.5 && edge < 0.01) discard;   // code off: outlines only

      // With the room scan on, push depth back a little so the (cleaner) room
      // mesh wins on static surfaces and live depth shows what sticks out.
      vec3 pushed = vp * (1.0 + uBias * (0.05 + 0.02 * dist) / dist);
      vec4 clip = uProj * vec4(pushed, 1.0);
      gl_FragDepth = clamp(clip.z / clip.w * 0.5 + 0.5, 0.0, 1.0);
      gl_FragColor = vec4(c, 1.0);
    }`,
});
const depthMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), depthMat);
depthMesh.frustumCulled = false;
depthMesh.visible = false;
// Called once per eye: point the shader at that eye's depth layer and matrices.
depthMesh.onBeforeRender = (r, s, cam) => {
  if (cam.viewport) depthUniforms.uViewport.value.copy(cam.viewport);
  else {
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    depthUniforms.uViewport.value.set(0, 0, size.x, size.y);
  }
  depthUniforms.uLayer.value = cam.viewport && cam.viewport.x > 0 ? 1 : 0;
  depthUniforms.uInvProj.value.copy(cam.projectionMatrixInverse);
  depthUniforms.uProj.value.copy(cam.projectionMatrix);
  depthUniforms.uCamWorld.value.copy(cam.matrixWorld);
  depthMat.uniformsNeedUpdate = true;
};

// ---------------------------------------------------------------------------
// Edge pre-pass: finds edges once per frame at depth-map resolution and stores
// them in a linearly filtered texture, so outlines come out smooth.
//  - silhouettes: the near side of a depth jump (people, furniture against walls)
//  - corners: creases where flat surfaces meet. 1/depth is linear across a flat
//    surface, so its second difference spikes at a crease.
// ---------------------------------------------------------------------------
const EDGE_RES = 512;
const edgeRT = new THREE.WebGLArrayRenderTarget(EDGE_RES, EDGE_RES, 2, { depthBuffer: false });
edgeRT.texture.minFilter = edgeRT.texture.magFilter = THREE.LinearFilter;
edgeRT.texture.generateMipmaps = false;
depthUniforms.uEdgeTex.value = edgeRT.texture;
const edgeUniforms = {
  uDepth: { value: null },
  uLayer: { value: 0 },
  uNear: { value: 0.1 },
  uFar: { value: 100 },
  uThresh: { value: 0.125 },
  uWidth: { value: 2 },
  uCorners: { value: 1 },
  uSize: { value: new THREE.Vector2(EDGE_RES, EDGE_RES) },
};
const edgeScene = new THREE.Scene();
const edgeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
const edgeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
  uniforms: edgeUniforms,
  depthTest: false,
  depthWrite: false,
  vertexShader: /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2DArray uDepth;
    uniform float uLayer, uNear, uFar, uThresh, uWidth, uCorners;
    uniform vec2 uSize;

    float linZ(vec2 uv) {
      float d = texture(uDepth, vec3(uv, uLayer)).r;
      if (d <= 0.0 || d >= 0.9999) return 1e4;          // no data: treat as far away
      float ndc = d * 2.0 - 1.0;
      if (uFar < 0.0) return 2.0 * uNear / (1.0 - ndc);  // infinite far plane
      return 2.0 * uNear * uFar / (uFar + uNear - ndc * (uFar - uNear));
    }

    // 1/depth averaged over 3 samples across the measuring direction (noise reduction).
    float izAvg(vec2 uv, vec2 across) {
      return (1.0 / linZ(uv) + 1.0 / linZ(uv + across) + 1.0 / linZ(uv - across)) / 3.0;
    }

    void main() {
      vec2 uv = gl_FragCoord.xy / uSize;
      float z = linZ(uv);
      if (z > 1e3) { gl_FragColor = vec4(0.0); return; }
      vec2 o = uWidth / vec2(textureSize(uDepth, 0).xy);

      // Silhouette: a neighbour is noticeably farther away, so this pixel is the
      // outline of whatever is in front.
      float zx1 = linZ(uv + vec2(o.x, 0.0)), zx0 = linZ(uv - vec2(o.x, 0.0));
      float zy1 = linZ(uv + vec2(0.0, o.y)), zy0 = linZ(uv - vec2(0.0, o.y));
      float jump = (max(max(zx1, zx0), max(zy1, zy0)) - z) / z;
      float e = smoothstep(uThresh * 0.5, uThresh * 1.5, min(jump, 10.0));

      if (uCorners > 0.5) {
        vec2 o2 = o * 1.5;
        vec2 ax = vec2(0.0, o.y), ay = vec2(o.x, 0.0);
        float ix = izAvg(uv, ax), iy = izAvg(uv, ay);
        float xa = izAvg(uv + vec2(o2.x, 0.0), ax), xb = izAvg(uv - vec2(o2.x, 0.0), ax);
        float ya = izAvg(uv + vec2(0.0, o2.y), ay), yb = izAvg(uv - vec2(0.0, o2.y), ay);
        float cx = abs(xa + xb - 2.0 * ix) / ix;
        float cy = abs(ya + yb - 2.0 * iy) / iy;
        float ct = uThresh * 0.1;
        float crease = smoothstep(ct * 0.5, ct * 1.5, max(cx, cy));
        // Ignore "creases" that are really a nearby silhouette (avoids halos / double lines).
        float wide = max(max(abs(xa - ix), abs(xb - ix)) / ix, max(abs(ya - iy), abs(yb - iy)) / iy);
        crease *= 1.0 - smoothstep(0.08, 0.12, wide);
        e = max(e, crease * 0.8);
      }
      gl_FragColor = vec4(e, 0.0, 0.0, 1.0);
    }`,
}));
edgeQuad.frustumCulled = false;
edgeScene.add(edgeQuad);

function renderEdges(depthTex, near, far, layers) {
  edgeUniforms.uDepth.value = depthTex;
  edgeUniforms.uNear.value = near;
  edgeUniforms.uFar.value = Number.isFinite(far) ? far : -1;
  const prevTarget = renderer.getRenderTarget();
  const xrOn = renderer.xr.enabled;
  renderer.xr.enabled = false;                 // plain offscreen render, not stereo
  for (let l = 0; l < layers; l++) {
    edgeUniforms.uLayer.value = l;
    renderer.setRenderTarget(edgeRT, l);
    renderer.render(edgeScene, edgeCam);
  }
  renderer.xr.enabled = xrOn;
  renderer.setRenderTarget(prevTarget);        // back to the headset's framebuffer
}

// ---------------------------------------------------------------------------
// Settings (shared by the in-headset panel and the desktop drawer; remembered).
// mode: 'matrix' = reality hidden, 'overlay' = code over passthrough,
//       'off'    = no code, passthrough only (plus outlines if edges are on).
// ---------------------------------------------------------------------------
const SETTINGS_SPEC = [
  { key: 'mode', label: 'MODE', type: 'choice', options: [['matrix', 'MATRIX'], ['overlay', 'OVERLAY'], ['off', 'OFF']] },
  { key: 'passthrough', label: 'PASSTHROUGH', type: 'range', min: 0, max: 10, step: 1 },
  { key: 'proximity', label: 'PROXIMITY GLOW', type: 'toggle' },
  { key: 'room', label: 'ROOM SCAN', type: 'toggle' },
  { key: 'edges', label: 'EDGES', type: 'toggle' },
  { key: 'corners', label: 'CORNER EDGES', type: 'toggle' },
  { key: 'edgeStrength', label: 'EDGE STRENGTH', type: 'range', min: 1, max: 10, step: 1 },
  { key: 'edgeSensitivity', label: 'EDGE SENSITIVITY', type: 'range', min: 1, max: 10, step: 1 },
  { key: 'edgeWidth', label: 'EDGE THICKNESS', type: 'range', min: 1, max: 5, step: 1 },
  { key: 'edgeColor', label: 'EDGE COLOUR', type: 'choice', options: [['green', 'GREEN'], ['white', 'WHITE'], ['red', 'RED'], ['cyan', 'CYAN']] },
  { key: 'glyph', label: 'GLYPH SIZE', type: 'range', min: 20, max: 80, step: 5, unit: ' MM' },
  { key: 'codeColor', label: 'CODE COLOUR', type: 'choice', options: [['green', 'GRN'], ['red', 'RED'], ['blue', 'BLU'], ['amber', 'AMB'], ['white', 'WHT']] },
  { key: 'colorShift', label: 'COLOUR SHIFT', type: 'choice', options: [['off', 'OFF'], ['cycle', 'CYCLE'], ['rainbow', 'RAINBOW'], ['glitch', 'GLITCH']] },
  { key: 'shiftSpeed', label: 'SHIFT SPEED', type: 'range', min: 1, max: 10, step: 1 },
];
const DEFAULTS = {
  mode: 'matrix', passthrough: 3, proximity: true, room: false, edges: true, corners: true,
  edgeStrength: 6, edgeSensitivity: 2, edgeWidth: 2, edgeColor: 'green', glyph: 40,
  codeColor: 'green', colorShift: 'off', shiftSpeed: 3,
};
const CODE_COLORS = {
  green: [0.12, 1.0, 0.38], red: [1.0, 0.12, 0.1], blue: [0.15, 0.45, 1.0],
  amber: [1.0, 0.62, 0.08], white: [0.85, 0.95, 1.0],
};
const SHIFT_MODES = { off: 0, cycle: 1, rainbow: 2, glitch: 3 };
const EDGE_COLORS = { green: 0x1fff61, white: 0xe8fff0, red: 0xff2a2a, cyan: 0x2ae8ff };
const STORE_KEY = 'matrixvision.settings';
const settings = { ...DEFAULTS };
try {
  const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  for (const k of Object.keys(DEFAULTS)) if (k in saved) settings[k] = saved[k];
} catch {}
let lastCodeMode = settings.mode === 'off' ? 'matrix' : settings.mode;
const settingsListeners = [];

function setSetting(key, value) {
  settings[key] = value;
  if (key === 'mode' && value !== 'off') lastCodeMode = value;
  applySettings();
}

let blendApplied = false;
function applySettings() {
  const codeOn = settings.mode !== 'off';
  if (!blendApplied) {
    // All code is added on top of a black backdrop; the backdrop's opacity
    // decides how much of the real world shows through.
    blendApplied = true;
    for (const m of [roomMat, handMat, depthMat]) {
      m.transparent = true;
      m.blending = THREE.AdditiveBlending;
      m.needsUpdate = true;
    }
  }
  roomMat.visible = handMat.visible = codeOn;
  const blackout = settings.mode === 'matrix' ? 1 - settings.passthrough / 10 : 0;
  backdrop.material.opacity = blackout;
  backdrop.visible = blackout > 0;
  roomGroup.visible = settings.room;
  depthUniforms.uBias.value = settings.room ? 1 : 0;
  depthUniforms.uCodeOn.value = codeOn ? 1 : 0;
  depthUniforms.uEdgeOn.value = settings.edges ? 1 : 0;
  depthUniforms.uEdgeStrength.value = settings.edgeStrength * 0.1;
  depthUniforms.uEdgeColor.value.setHex(EDGE_COLORS[settings.edgeColor] ?? EDGE_COLORS.green);
  edgeUniforms.uThresh.value = 0.25 / settings.edgeSensitivity;   // higher = more outlines
  edgeUniforms.uWidth.value = settings.edgeWidth;
  edgeUniforms.uCorners.value = settings.corners ? 1 : 0;
  shared.uProximity.value = settings.proximity ? 1 : 0;
  shared.uCell.value = settings.glyph / 1000;
  shared.uTint.value.fromArray(CODE_COLORS[settings.codeColor] ?? CODE_COLORS.green);
  shared.uShift.value = SHIFT_MODES[settings.colorShift] ?? 0;
  shared.uShiftSpeed.value = settings.shiftSpeed / 3;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch {}
  settingsListeners.forEach((fn) => fn());
}

// Whether the live-depth pass has anything to draw this frame.
function depthLayerWanted() {
  return settings.mode !== 'off' || settings.edges;
}

// ---------------------------------------------------------------------------
// Renderer / scene
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x000000, 0);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation(0.5);
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.05, 100);
camera.position.set(0, 1.6, 0);
scene.add(camera);

const backdrop = new THREE.Mesh(
  new THREE.SphereGeometry(60, 16, 8),
  new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide, depthWrite: false, transparent: true })
);
backdrop.renderOrder = -1;
scene.add(backdrop);
scene.add(depthMesh);

// HUD message floating in front of the viewer.
const hud = (() => {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 192;
  const tex = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.8, 0.15),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthTest: false })
  );
  mesh.position.set(0, -0.2, -1.1);
  mesh.renderOrder = 10;
  camera.add(mesh);
  let until = 0;
  return {
    mesh,
    show(lines, seconds = 5) {
      const g = c.getContext('2d');
      g.clearRect(0, 0, c.width, c.height);
      g.fillStyle = '#4f8';
      g.textAlign = 'center';
      g.font = 'bold 44px monospace';
      [].concat(lines).forEach((l, i) => g.fillText(l, 512, 70 + i * 60));
      tex.needsUpdate = true;
      until = performance.now() + seconds * 1000;
      mesh.visible = true;
    },
    update(now) {
      const left = until - now;
      mesh.material.opacity = Math.max(0, Math.min(1, left / 800));
      mesh.visible = left > 0;
    },
  };
})();
hud.mesh.visible = false;

// ---------------------------------------------------------------------------
// Detected room geometry (WebXR mesh-detection + plane-detection)
// ---------------------------------------------------------------------------
const roomGroup = new THREE.Group();
roomGroup.userData.lastCount = 0;
scene.add(roomGroup);
const tracked = new Map(); // XRMesh | XRPlane -> { obj, changed }

function meshGeometry(m) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m.vertices), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(m.indices), 1));
  return geo;
}

function planeGeometry(p) {
  const shape = new THREE.Shape(p.polygon.map((pt) => new THREE.Vector2(pt.x, -pt.z)));
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function syncDetected(frame, refSpace) {
  const meshes = frame.detectedMeshes ? [...frame.detectedMeshes] : [];
  const planes = frame.detectedPlanes ? [...frame.detectedPlanes] : [];
  // Quest exposes the full room scan as one "global mesh"; prefer it alone to avoid z-fighting.
  const global = meshes.filter((m) => m.semanticLabel === 'global mesh');
  const items = global.length ? global : [...meshes, ...planes];
  const live = new Set(items);

  for (const [key, rec] of tracked) {
    if (!live.has(key)) {
      roomGroup.remove(rec.obj);
      rec.obj.geometry.dispose();
      tracked.delete(key);
    }
  }
  for (const item of items) {
    const isMesh = 'vertices' in item;
    let rec = tracked.get(item);
    if (!rec || rec.changed !== item.lastChangedTime) {
      const geo = isMesh ? meshGeometry(item) : planeGeometry(item);
      if (rec) { rec.obj.geometry.dispose(); rec.obj.geometry = geo; }
      else {
        const obj = new THREE.Mesh(geo, roomMat);
        obj.matrixAutoUpdate = false;
        roomGroup.add(obj);
        rec = { obj };
        tracked.set(item, rec);
      }
      rec.changed = item.lastChangedTime;
    }
    const pose = frame.getPose(isMesh ? item.meshSpace : item.planeSpace, refSpace);
    if (pose) {
      rec.obj.matrix.fromArray(pose.transform.matrix);
      rec.obj.visible = true;
    } else rec.obj.visible = false;
  }
  return tracked.size;
}

// ---------------------------------------------------------------------------
// Hands & controllers, rendered as code
// ---------------------------------------------------------------------------
const handFactory = new XRHandModelFactory();
const ctrlFactory = new XRControllerModelFactory();
const bodyParts = [];
const controllers = [];
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  hand.add(handFactory.createHandModel(hand, 'mesh'));
  scene.add(hand);
  const grip = renderer.xr.getControllerGrip(i);
  grip.add(ctrlFactory.createControllerModel(grip));
  scene.add(grip);
  bodyParts.push(hand, grip);

  const ctrl = renderer.xr.getController(i);
  ctrl.addEventListener('selectstart', onSelectStart); // trigger or pinch
  ctrl.addEventListener('selectend', onSelectEnd);
  ctrl.addEventListener('squeeze', toggleCode);         // grip button
  ctrl.addEventListener('connected', () => (ctrl.userData.connected = true));
  ctrl.addEventListener('disconnected', () => (ctrl.userData.connected = false));
  scene.add(ctrl);
  controllers.push(ctrl);
}

function codifyBodyParts() {
  for (const part of bodyParts) {
    part.traverse((o) => { if (o.isMesh && o.material !== handMat) o.material = handMat; });
  }
}

let awaitingRoomCapture = false;

// ---------------------------------------------------------------------------
// In-headset settings panel: point a controller or hand ray at it and pinch.
// ---------------------------------------------------------------------------
const panel = (() => {
  const W = 1024, ROW = 78, TOP = 116, X0 = 470, X1 = 990;
  const H = TOP + SETTINGS_SPEC.length * ROW + 140;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const width = 0.6;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, (width * H) / W),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false })
  );
  mesh.renderOrder = 20;
  mesh.visible = false;
  scene.add(mesh);

  // A pointer ray + dot on each controller / hand, shown while the panel is open.
  const rayMat = new THREE.LineBasicMaterial({ color: 0x8dffb4, transparent: true, opacity: 0.8, depthTest: false });
  const dotMat = new THREE.MeshBasicMaterial({ color: 0xdfffe8, depthTest: false });
  for (const ctrl of controllers) {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), rayMat);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.006, 12, 8), dotMat);
    line.renderOrder = dot.renderOrder = 21;
    line.visible = dot.visible = false;
    ctrl.add(line, dot);
    Object.assign(ctrl.userData, { line, dot, hover: -1 });
  }

  let buttons = [];
  function step(spec, dir) {
    const v = THREE.MathUtils.clamp(settings[spec.key] + dir * spec.step, spec.min, spec.max);
    setSetting(spec.key, v);
  }
  function layout() {
    buttons = [];
    SETTINGS_SPEC.forEach((spec, i) => {
      const y = TOP + i * ROW + 8, h = ROW - 16;
      if (spec.type === 'range') {
        buttons.push({ x: X0, y, w: 90, h, label: '-', act: () => step(spec, -1) });
        buttons.push({ x: X1 - 90, y, w: 90, h, label: '+', act: () => step(spec, +1) });
      } else {
        const opts = spec.type === 'toggle' ? [[true, 'ON'], [false, 'OFF']] : spec.options;
        const gap = 8, bw = (X1 - X0 - gap * (opts.length - 1)) / opts.length;
        opts.forEach(([v, label], j) => buttons.push({
          x: X0 + j * (bw + gap), y, w: bw, h, label,
          active: () => settings[spec.key] === v,
          act: () => setSetting(spec.key, v),
        }));
      }
    });
    buttons.push({ x: 40, y: H - 120, w: W - 80, h: 84, label: 'CLOSE', act: () => close() });
  }
  layout();

  function draw() {
    const hover = new Set(controllers.map((ctl) => ctl.userData.hover));
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(0, 14, 5, 0.92)';
    g.strokeStyle = '#2f8';
    g.lineWidth = 4;
    g.beginPath(); g.roundRect(2, 2, W - 4, H - 4, 24); g.fill(); g.stroke();
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillStyle = '#4f8';
    g.font = 'bold 54px monospace';
    g.fillText('SETTINGS', 40, 64);
    g.textAlign = 'right';
    g.fillStyle = '#7b9';
    g.font = '24px monospace';
    g.fillText('hold pinch or B/Y to close', W - 40, 64);
    SETTINGS_SPEC.forEach((spec, i) => {
      const cy = TOP + i * ROW + ROW / 2;
      g.textAlign = 'left';
      g.fillStyle = '#afd';
      g.font = 'bold 30px monospace';
      g.fillText(spec.label, 40, cy);
      if (spec.type === 'range') {
        g.textAlign = 'center';
        g.fillStyle = '#fff';
        g.font = 'bold 36px monospace';
        g.fillText(settings[spec.key] + (spec.unit || ''), (X0 + X1) / 2, cy);
      }
    });
    buttons.forEach((b, idx) => {
      const on = b.active?.(), hov = hover.has(idx);
      g.fillStyle = on ? '#2f8' : hov ? 'rgba(40,255,120,0.3)' : 'rgba(40,255,120,0.07)';
      g.fillRect(b.x, b.y, b.w, b.h);
      g.strokeStyle = hov ? '#dfe' : '#2f8';
      g.lineWidth = hov ? 5 : 2;
      g.strokeRect(b.x, b.y, b.w, b.h);
      g.fillStyle = on ? '#012' : '#dfe';
      g.textAlign = 'center';
      g.font = `bold ${Math.min(34, Math.floor(b.w / (b.label.length * 0.64)))}px monospace`;
      g.fillText(b.label, b.x + b.w / 2, b.y + b.h / 2 + 2);
    });
    tex.needsUpdate = true;
  }

  const raycaster = new THREE.Raycaster();
  const rot = new THREE.Matrix4();
  function hitTest(ctrl) {
    rot.identity().extractRotation(ctrl.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(rot);
    const hit = raycaster.intersectObject(mesh, false)[0];
    if (!hit) return null;
    const px = hit.uv.x * W, py = (1 - hit.uv.y) * H;
    const idx = buttons.findIndex((b) => px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h);
    return { idx, dist: hit.distance };
  }

  const head = new THREE.Vector3(), fwd = new THREE.Vector3();
  function open(cam) {
    cam.getWorldPosition(head);
    cam.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    fwd.normalize();
    mesh.position.copy(head).addScaledVector(fwd, 0.8);
    mesh.position.y -= 0.12;
    mesh.lookAt(head.x, mesh.position.y, head.z);
    mesh.visible = true;
    draw();
  }
  function close() {
    mesh.visible = false;
    for (const ctrl of controllers) {
      ctrl.userData.line.visible = ctrl.userData.dot.visible = false;
      ctrl.userData.hover = -1;
    }
  }
  function update() {
    if (!mesh.visible) return;
    let changed = false;
    for (const ctrl of controllers) {
      const ud = ctrl.userData;
      const hit = ud.connected ? hitTest(ctrl) : null;
      const idx = hit ? hit.idx : -1;
      if (idx !== ud.hover) { ud.hover = idx; changed = true; }
      const len = hit ? hit.dist : 1.5;
      ud.line.visible = !!ud.connected;
      ud.line.scale.set(1, 1, len);
      ud.dot.visible = !!hit;
      ud.dot.position.set(0, 0, -len);
    }
    if (changed) draw();
  }
  settingsListeners.push(() => mesh.visible && draw());
  return {
    isOpen: () => mesh.visible,
    toggle: (cam) => (mesh.visible ? close() : open(cam)),
    close,
    update,
    click(ctrl) {
      const b = buttons[ctrl.userData.hover];
      if (b) b.act();
    },
  };
})();

// ---------------------------------------------------------------------------
// Input: short pinch/trigger = Matrix <-> Overlay (or press a panel button),
// hold pinch/trigger = settings, grip = code on/off,
// B/Y = settings, A/X = next colour-shift mode.
// ---------------------------------------------------------------------------
const HOLD_MS = 700;
function onSelectStart(e) {
  e.target.userData.pressT = performance.now();
  e.target.userData.consumed = false;
}
function onSelectEnd(e) {
  const ud = e.target.userData;
  if (ud.pressT && !ud.consumed) shortPress(e.target);
  ud.pressT = 0;
}
function checkHolds(now) {
  for (const ctrl of controllers) {
    const ud = ctrl.userData;
    if (ud.pressT && !ud.consumed && now - ud.pressT > HOLD_MS) {
      ud.consumed = true;
      panel.toggle(renderer.xr.getCamera());
    }
  }
}
function shortPress(ctrl) {
  if (panel.isOpen()) return panel.click(ctrl);
  const session = renderer.xr.getSession();
  if (awaitingRoomCapture && session?.initiateRoomCapture) {
    awaitingRoomCapture = false;
    session.initiateRoomCapture().catch(() => {});
    return;
  }
  setSetting('mode', settings.mode === 'matrix' ? 'overlay' : 'matrix');
  hud.show(settings.mode === 'matrix' ? 'THE MATRIX' : 'OVERLAY // REALITY + CODE', 2);
}
function toggleCode() {
  setSetting('mode', settings.mode === 'off' ? lastCodeMode : 'off');
  hud.show(settings.mode === 'off' ? 'CODE OFF' : 'CODE ON', 1.5);
}
const prevButtons = new WeakMap();
function pollButtons(session) {
  for (const src of session.inputSources) {
    const gp = src.gamepad;
    if (!gp || src.hand) continue;
    const prev = prevButtons.get(src) || [];
    const now = gp.buttons.map((b) => b.pressed);
    if (now[5] && !prev[5]) panel.toggle(renderer.xr.getCamera());          // B / Y
    if (now[4] && !prev[4]) {                                               // A / X
      const modes = Object.keys(SHIFT_MODES);
      setSetting('colorShift', modes[(modes.indexOf(settings.colorShift) + 1) % modes.length]);
      hud.show(`COLOUR SHIFT: ${settings.colorShift.toUpperCase()}`, 1.5);
    }
    prevButtons.set(src, now);
  }
}

// ---------------------------------------------------------------------------
// Desktop preview: a fake room so the effect can be seen without a headset.
// ---------------------------------------------------------------------------
const preview = new THREE.Group();
function buildPreviewRoom() {
  const add = (geo, x, y, z) => { const m = new THREE.Mesh(geo, roomMat); m.position.set(x, y, z); preview.add(m); return m; };
  const room = new THREE.BoxGeometry(7, 3, 7);
  room.scale(-1, 1, 1); // inside-out
  add(room, 0, 1.5, 0);
  add(new THREE.BoxGeometry(1.6, 0.75, 0.9), 0.6, 0.375, -1.6);     // table
  add(new THREE.BoxGeometry(2.2, 0.45, 0.9), -1.8, 0.225, 1.2);     // sofa seat
  add(new THREE.BoxGeometry(2.2, 0.5, 0.2), -1.8, 0.7, 1.6);        // sofa back
  add(new THREE.CylinderGeometry(0.25, 0.25, 1.8, 24), 2.2, 0.9, 1.8); // column / person
  add(new THREE.SphereGeometry(0.35, 32, 16), 2.2, 2.0, 1.8);
  add(new THREE.BoxGeometry(0.15, 0.4, 0.15), 1.1, 0.95, -1.6);   // lamp on table
  scene.add(preview);
}

// Simulated depth sensor for the preview: ray-casts a walking figure on the CPU
// into the same kind of 2-layer depth texture the Quest provides.
const simDepth = (() => {
  const W = 256, H = 144;
  const data = new Float32Array(W * H * 2);
  const tex = new THREE.DataArrayTexture(data, W, H, 2);
  tex.format = THREE.RedFormat;
  tex.type = THREE.FloatType;
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  const v = new THREE.Vector3(), ro = new THREE.Vector3(), rd = new THREE.Vector3(), hit = new THREE.Vector3();

  function capsule(o, d, ax, ay, az, bx, by, bz, r) {
    const bax = bx - ax, bay = by - ay, baz = bz - az;
    const oax = o.x - ax, oay = o.y - ay, oaz = o.z - az;
    const baba = bax * bax + bay * bay + baz * baz;
    const bard = bax * d.x + bay * d.y + baz * d.z;
    const baoa = bax * oax + bay * oay + baz * oaz;
    const rdoa = d.x * oax + d.y * oay + d.z * oaz;
    const oaoa = oax * oax + oay * oay + oaz * oaz;
    const a = baba - bard * bard, b = baba * rdoa - baoa * bard, c = baba * oaoa - baoa * baoa - r * r * baba;
    let h = b * b - a * c;
    if (h < 0) return Infinity;
    const t = (-b - Math.sqrt(h)) / a, y = baoa + t * bard;
    if (y > 0 && y < baba) return t > 0 ? t : Infinity;
    const cx = y <= 0 ? oax : o.x - bx, cy = y <= 0 ? oay : o.y - by, cz = y <= 0 ? oaz : o.z - bz;
    const b2 = d.x * cx + d.y * cy + d.z * cz;
    h = b2 * b2 - (cx * cx + cy * cy + cz * cz - r * r);
    if (h < 0) return Infinity;
    const t2 = -b2 - Math.sqrt(h);
    return t2 > 0 ? t2 : Infinity;
  }

  // Axis-aligned box [cx, cy, cz, sx, sy, sz]; works from inside (room) or outside.
  function box(o, d, cx, cy, cz, sx, sy, sz) {
    let tmin = -Infinity, tmax = Infinity;
    const oc = [o.x - cx, o.y - cy, o.z - cz], dd = [d.x, d.y, d.z], h = [sx / 2, sy / 2, sz / 2];
    for (let k = 0; k < 3; k++) {
      const inv = 1 / dd[k];
      let t1 = (-h[k] - oc[k]) * inv, t2 = (h[k] - oc[k]) * inv;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
    }
    if (tmax < tmin || tmax < 0) return Infinity;
    return tmin > 0 ? tmin : tmax;
  }
  // Same layout as buildPreviewRoom().
  const boxes = [
    [0, 1.5, 0, 7, 3, 7],                 // room (seen from inside)
    [0.6, 0.375, -1.6, 1.6, 0.75, 0.9],   // table
    [-1.8, 0.225, 1.2, 2.2, 0.45, 0.9],   // sofa seat
    [-1.8, 0.7, 1.6, 2.2, 0.5, 0.2],      // sofa back
    [1.1, 0.95, -1.6, 0.15, 0.4, 0.15],   // lamp
  ];
  const fixedCaps = [
    [2.2, 0.25, 1.8, 2.2, 1.55, 1.8, 0.25],   // column
    [2.2, 2.0, 1.8, 2.2, 2.0, 1.8, 0.35],     // ball
  ];

  function update(cam, time) {
    cam.updateMatrixWorld();
    // A figure pacing back and forth in front of the viewer, swinging arms and legs.
    const yawNow = cam.rotation.y;
    const ahead = 2.3, side = Math.sin(time * 0.45) * 1.4;
    const dirSign = Math.cos(time * 0.45) >= 0 ? 1 : -1;
    const rx = Math.cos(yawNow), rz = -Math.sin(yawNow);   // camera right (flat)
    const px = -Math.sin(yawNow) * ahead + rx * side, pz = -Math.cos(yawNow) * ahead + rz * side;
    const fx = rx * dirSign, fz = rz * dirSign;            // facing direction
    const sx = fz, sz = -fx;                              // sideways
    const sw = Math.sin(time * 3.2) * 0.28;
    const parts = [
      ...fixedCaps,
      [px, 0.95, pz, px, 1.4, pz, 0.2],                                             // torso
      [px, 1.66, pz, px, 1.66, pz, 0.12],                                           // head
      [px + sx * 0.1, 0.9, pz + sz * 0.1, px + sx * 0.1 + fx * sw, 0.08, pz + sz * 0.1 + fz * sw, 0.08],
      [px - sx * 0.1, 0.9, pz - sz * 0.1, px - sx * 0.1 - fx * sw, 0.08, pz - sz * 0.1 - fz * sw, 0.08],
      [px + sx * 0.27, 1.45, pz + sz * 0.27, px + sx * 0.3 - fx * sw, 0.85, pz + sz * 0.3 - fz * sw, 0.06],
      [px - sx * 0.27, 1.45, pz - sz * 0.27, px - sx * 0.3 + fx * sw, 0.85, pz - sz * 0.3 + fz * sw, 0.06],
    ];
    ro.copy(cam.position);
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        const nx = ((i + 0.5) / W) * 2 - 1, ny = ((j + 0.5) / H) * 2 - 1;
        rd.set(nx, ny, 1).unproject(cam).sub(ro).normalize();
        let t = Infinity;
        for (const q of parts) t = Math.min(t, capsule(ro, rd, ...q));
        for (const b of boxes) t = Math.min(t, box(ro, rd, ...b));
        let depth = 1;
        if (t < 20) {
          hit.copy(rd).multiplyScalar(t + (Math.random() - 0.5) * 0.01).add(ro); // a little sensor noise
          depth = v.copy(hit).project(cam).z * 0.5 + 0.5;
        }
        data[j * W + i] = data[W * H + j * W + i] = depth;
      }
    }
    tex.needsUpdate = true;
  }
  return { tex, update };
})();

let yaw = 0, pitch = -0.15, dragging = false, lastX = 0, lastY = 0;
renderer.domElement.addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
addEventListener('pointerup', () => (dragging = false));
addEventListener('pointermove', (e) => {
  if (!dragging) return;
  yaw -= (e.clientX - lastX) * 0.005;
  pitch = THREE.MathUtils.clamp(pitch - (e.clientY - lastY) * 0.005, -1.2, 1.2);
  lastX = e.clientX; lastY = e.clientY;
});
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------------------------------------------------------------------
// Session handling
// ---------------------------------------------------------------------------
const statusEl = document.getElementById('status');
const enterBtn = document.getElementById('enter');
let scanStart = performance.now();
let sessionStart = 0;
let warnedNoRoom = false;

async function init() {
  let ar = false;
  try { ar = !!navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar')); } catch {}
  if (ar) {
    statusEl.textContent = 'Live depth turns everything you see into code. Pinch: Matrix ↔ Overlay. Grip: code on/off. Hold pinch or B/Y: settings.';
    enterBtn.disabled = false;
  } else {
    statusEl.textContent = 'Desktop preview. Drag to look around. Open on a Quest 3 to enter mixed reality.';
    enterBtn.textContent = 'MR NOT AVAILABLE';
  }
  buildPreviewRoom();
}

enterBtn.addEventListener('click', async () => {
  try {
    const base = {
      requiredFeatures: ['local-floor'],
      optionalFeatures: ['mesh-detection', 'plane-detection', 'hand-tracking'],
    };
    let session;
    try {
      session = await navigator.xr.requestSession('immersive-ar', {
        ...base,
        optionalFeatures: [...base.optionalFeatures, 'depth-sensing'],
        depthSensing: { usagePreference: ['gpu-optimized'], dataFormatPreference: ['float32', 'luminance-alpha'] },
      });
    } catch {
      session = await navigator.xr.requestSession('immersive-ar', base); // older browsers
    }
    await renderer.xr.setSession(session);
    document.getElementById('ui').style.display = 'none';
    preview.visible = false;
    applySettings();
    sessionStart = scanStart = performance.now();
    warnedNoRoom = false;
    hud.show(['WAKE UP, NEO…', 'pinch: reality   grip: code on/off   hold pinch: settings'], 6);
    session.addEventListener('end', () => {
      document.getElementById('ui').style.display = '';
      panel.close();
      for (const [, rec] of tracked) { roomGroup.remove(rec.obj); rec.obj.geometry.dispose(); }
      tracked.clear();
      roomGroup.userData.lastCount = 0;
      scanStart = performance.now();
    });
  } catch (err) {
    statusEl.textContent = 'Could not start session: ' + err.message;
  }
});

const camPos = new THREE.Vector3();
renderer.setAnimationLoop((t, frame) => {
  const now = performance.now();
  shared.uTime.value = now / 1000;
  shared.uScan.value = ((now - scanStart) / 1000) * 3.0; // 3 m/s reveal

  if (frame) {
    const refSpace = renderer.xr.getReferenceSpace();
    const count = settings.room ? syncDetected(frame, refSpace) : 0;
    // Live depth: take over three.js's depth texture, disable its built-in occlusion pass.
    const depthTex = renderer.xr.getDepthTexture();
    const occluder = renderer.xr.getDepthSensingMesh();
    if (occluder) occluder.visible = false;
    depthUniforms.uDepth.value = depthTex;
    depthMesh.visible = !!depthTex && depthLayerWanted();
    if (depthMesh.visible && settings.edges) {
      const xrCam = renderer.xr.getCamera();
      renderEdges(depthTex, xrCam.near, xrCam.far, 2);
    }
    codifyBodyParts();
    checkHolds(now);
    pollButtons(frame.session);
    panel.update();
    renderer.xr.getCamera().getWorldPosition(camPos);
    if (now - scanStart < 50) shared.uOrigin.value.copy(camPos);
    backdrop.position.copy(camPos);

    if (!warnedNoRoom && now - sessionStart > 4000) {
      if (!depthTex) {
        warnedNoRoom = true;
        hud.show(['LIVE DEPTH NOT AVAILABLE', settings.room ? 'showing room scan only' : 'turn on ROOM SCAN in settings'], 10);
      } else if (settings.room && count === 0) {
        warnedNoRoom = true;
        const canCapture = !!frame.session.initiateRoomCapture;
        awaitingRoomCapture = canCapture;
        hud.show(['NO ROOM SCAN FOUND', canCapture ? 'pinch to scan your space' : 'run Space Setup in Quest settings'], 10);
      }
    }
    if (count > 0 && awaitingRoomCapture) awaitingRoomCapture = false;
    // Restart the reveal wave when geometry first appears.
    if (settings.room && count > 0 && roomGroup.userData.lastCount === 0) {
      scanStart = now;
      shared.uOrigin.value.copy(camPos);
    }
    roomGroup.userData.lastCount = count;
  } else {
    if (!dragging) yaw += 0.0015;
    camera.position.set(0, 1.6, 0);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    shared.uOrigin.value.set(0, 1.6, 0);
    if (shared.uScan.value > 40) scanStart = now - 40000 / 3;
    preview.visible = settings.room;   // the preview room stands in for a room scan
    simDepth.update(camera, now / 1000);
    depthUniforms.uDepth.value = simDepth.tex;
    depthMesh.visible = depthLayerWanted();
    if (depthMesh.visible && settings.edges) renderEdges(simDepth.tex, camera.near, camera.far, 1);
  }
  hud.update(now);
  renderer.render(scene, camera);
});

// ---------------------------------------------------------------------------
// Desktop settings drawer, generated from the same spec as the headset panel.
// ---------------------------------------------------------------------------
function buildDrawer() {
  const toggle = document.createElement('button');
  toggle.id = 'settings-toggle';
  toggle.textContent = 'SETTINGS';
  const box = document.createElement('div');
  box.id = 'settings';
  box.hidden = true;
  toggle.onclick = () => (box.hidden = !box.hidden);
  document.body.append(toggle, box);
  const render = () => {
    box.replaceChildren();
    for (const spec of SETTINGS_SPEC) {
      const row = document.createElement('div');
      row.className = 'row';
      const label = document.createElement('span');
      label.textContent = spec.label;
      const ctl = document.createElement('div');
      ctl.className = 'ctl';
      const btn = (text, active, fn) => {
        const b = document.createElement('button');
        b.textContent = text;
        if (active) b.className = 'on';
        b.onclick = fn;
        ctl.append(b);
      };
      if (spec.type === 'range') {
        btn('-', false, () => setSetting(spec.key, Math.max(spec.min, settings[spec.key] - spec.step)));
        const v = document.createElement('b');
        v.textContent = settings[spec.key] + (spec.unit || '');
        ctl.append(v);
        btn('+', false, () => setSetting(spec.key, Math.min(spec.max, settings[spec.key] + spec.step)));
      } else {
        const opts = spec.type === 'toggle' ? [[true, 'ON'], [false, 'OFF']] : spec.options;
        for (const [val, text] of opts) btn(text, settings[spec.key] === val, () => setSetting(spec.key, val));
      }
      row.append(label, ctl);
      box.append(row);
    }
    const reset = document.createElement('button');
    reset.className = 'reset';
    reset.textContent = 'RESET TO DEFAULTS';
    reset.onclick = () => { Object.assign(settings, DEFAULTS); lastCodeMode = 'matrix'; applySettings(); };
    box.append(reset);
  };
  settingsListeners.push(render);
  render();
}

buildDrawer();
applySettings();
init();
// Debug: ?panel shows the headset settings panel in the desktop preview.
if (new URLSearchParams(location.search).has('panel')) setTimeout(() => panel.toggle(camera), 300);
