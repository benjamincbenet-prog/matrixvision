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
};

const MATRIX_GLSL = /* glsl */ `
uniform float uTime, uGrid, uCell, uScan, uBoost;
uniform vec3 uOrigin;
uniform sampler2D uAtlas;

float h21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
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
  vec2 pad = f * 0.8 + 0.1;
  vec2 auv = vec2(mod(gi, uGrid) + pad.x, uGrid - 1.0 - floor(gi / uGrid) + pad.y) / uGrid;
  vec2 dx = dFdx(g) * 0.8 / uGrid, dy = dFdy(g) * 0.8 / uGrid;
  float glyph = textureGrad(uAtlas, auv, dx, dy).r;

  vec3 green = vec3(0.12, 1.0, 0.38);
  vec3 c = green * glyph * (lit * 1.5 + 0.06);
  c += vec3(0.8, 1.0, 0.85) * glyph * head * 1.2;
  c += green * 0.015;                          // faint surface glow so shape reads
  c *= uBoost > 1.0 ? 1.6 : 1.0;

  // Distance falloff.
  c *= mix(1.0, 0.3, smoothstep(2.5, 9.0, distance(wp, cameraPosition)));

  // Reveal wave emanating from the viewer.
  float d = distance(wp, uOrigin);
  float ring = exp(-pow((d - uScan) * 5.0, 2.0));
  c = (d < uScan ? c : vec3(0.0)) + green * ring * (0.25 + glyph);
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

      vec3 c = matrixCodeN(wp, n);

      // Glowing outline wherever depth jumps (silhouettes of people/objects).
      float jump = max(max(abs(x1.z - vp.z), abs(x0.z - vp.z)), max(abs(y1.z - vp.z), abs(y0.z - vp.z)));
      float edge = smoothstep(0.06, 0.2, jump / max(-vp.z, 0.3));
      float dist = length(vp);
      c += vec3(0.12, 1.0, 0.38) * edge * 0.35 * (distance(wp, uOrigin) < uScan ? 1.0 : 0.0)
           * mix(1.0, 0.3, smoothstep(2.5, 9.0, dist));

      // Push the depth back a little so the (cleaner) room mesh wins on static
      // surfaces and the live layer only shows what sticks out in front of it.
      vec3 pushed = vp * (1.0 + (0.05 + 0.02 * dist) / dist);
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

// Mode: 'matrix' hides reality (black void), 'overlay' adds code over passthrough.
let mode = 'matrix';
function applyMode() {
  const overlay = mode === 'overlay';
  for (const m of [roomMat, handMat, depthMat]) {
    m.transparent = overlay;
    m.blending = overlay ? THREE.AdditiveBlending : THREE.NormalBlending;
    m.needsUpdate = true;
  }
  backdrop.visible = !overlay;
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
  new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.BackSide, depthWrite: false })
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
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  hand.add(handFactory.createHandModel(hand, 'mesh'));
  scene.add(hand);
  const grip = renderer.xr.getControllerGrip(i);
  grip.add(ctrlFactory.createControllerModel(grip));
  scene.add(grip);
  bodyParts.push(hand, grip);

  const ctrl = renderer.xr.getController(i);
  ctrl.addEventListener('select', onSelect);   // trigger or pinch
  ctrl.addEventListener('squeeze', onSqueeze); // grip button
  scene.add(ctrl);
}

function codifyBodyParts() {
  for (const part of bodyParts) {
    part.traverse((o) => { if (o.isMesh && o.material !== handMat) o.material = handMat; });
  }
}

const densities = [0.04, 0.06, 0.025];
let densityIdx = 0;
let awaitingRoomCapture = false;

function onSelect() {
  const session = renderer.xr.getSession();
  if (awaitingRoomCapture && session?.initiateRoomCapture) {
    awaitingRoomCapture = false;
    session.initiateRoomCapture().catch(() => {});
    return;
  }
  mode = mode === 'matrix' ? 'overlay' : 'matrix';
  applyMode();
  hud.show(mode === 'matrix' ? 'THE MATRIX' : 'OVERLAY // REALITY + CODE', 2);
}

function onSqueeze() {
  densityIdx = (densityIdx + 1) % densities.length;
  shared.uCell.value = densities[densityIdx];
  hud.show(`GLYPH SIZE ${Math.round(densities[densityIdx] * 1000)} MM`, 2);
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
  const W = 192, H = 108;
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
        let depth = 1;
        if (t < 8) {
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
addEventListener('pointerdown', (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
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
    statusEl.textContent = 'Uses your Quest room scan. Pinch / trigger: toggle reality. Grip: glyph size.';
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
    mode = 'matrix';
    applyMode();
    sessionStart = scanStart = performance.now();
    warnedNoRoom = false;
    hud.show(['WAKE UP, NEO…', 'pinch: toggle reality   grip: glyph size'], 6);
    session.addEventListener('end', () => {
      document.getElementById('ui').style.display = '';
      preview.visible = true;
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
    const count = syncDetected(frame, refSpace);
    // Live depth: take over three.js's depth texture, disable its built-in occlusion pass.
    const depthTex = renderer.xr.getDepthTexture();
    const occluder = renderer.xr.getDepthSensingMesh();
    if (occluder) occluder.visible = false;
    depthUniforms.uDepth.value = depthTex;
    depthMesh.visible = !!depthTex;
    codifyBodyParts();
    renderer.xr.getCamera().getWorldPosition(camPos);
    if (now - scanStart < 50) shared.uOrigin.value.copy(camPos);
    backdrop.position.copy(camPos);

    if (!warnedNoRoom && count === 0 && now - sessionStart > 4000) {
      warnedNoRoom = true;
      const canCapture = !!frame.session.initiateRoomCapture;
      awaitingRoomCapture = canCapture;
      const second = canCapture ? 'pinch to scan your space' : 'run Space Setup in Quest settings';
      hud.show([depthTex ? 'NO ROOM SCAN // LIVE DEPTH ONLY' : 'NO ROOM SCAN FOUND', second], 10);
    }
    if (count > 0 && awaitingRoomCapture) awaitingRoomCapture = false;
    // Restart the reveal wave when geometry first appears.
    if (count > 0 && roomGroup.userData.lastCount === 0) {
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
    simDepth.update(camera, now / 1000);
    depthUniforms.uDepth.value = simDepth.tex;
    depthMesh.visible = true;
  }
  hud.update(now);
  renderer.render(scene, camera);
});

init();
