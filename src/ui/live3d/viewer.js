// Live 3D plant – the interactive, animated model at the top of the dashboard.
// One WebGL viewer lives for the whole session: the dashboard is re-rendered on every change, so the same element is
// handed back each time; the model is rebuilt only when the plant itself changes (units, sizes, levels), the camera
// stays where the user left it.  Without WebGL the canvas 3D view of the drawings is shown instead.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { fmt } from '../../core/util.js';
import { h, icon } from '../dom.js';
import { navigate, store } from '../store.js';
import { saveFile } from '../results.js';
import { plant3D } from '../draw/views.js';
import { mount3D } from '../draw/view3d.js';
import { reducedMotion } from '../draw/pfd.js';
import { createMaterials } from './materials.js';
import { buildPlant, colorWaters, specOf } from './model.js';
import { processSteps, stageTurbidity, tourStops, unitInfo } from './info.js';

let viewer = null;
let noGL = false;

/** the dashboard's 3D plant (persistent element) */
export function plantHero(r) {
  if (!viewer && !noGL) {
    try {
      viewer = createViewer();
    } catch (e) {
      console.warn('WebGL not available – using the canvas 3D view', e);
      noGL = true;
    }
  }
  if (!viewer) return fallback(r);
  viewer.update(r);
  return viewer.el;
}

function fallback(r) {
  const box = h('div', { class: 'p3-fallback' });
  const dw = (() => {
    try {
      return plant3D(r);
    } catch {
      return null;
    }
  })();
  if (dw?.scene3d) requestAnimationFrame(() => mount3D(box, dw.scene3d, { height: 460, title: dw.title }));
  else box.append(h('div', { class: 'p3-msg' }, 'The 3D plant appears here once the site layout is designed.'));
  return h('div', { class: 'card p3-card-fb' }, h('div', { class: 'card-h' }, h('h3', null, 'Your plant in 3D')), box);
}

// ------------------------------------------------------------------ helpers
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/** water colour by turbidity for the 3D view: vivid log scale, brown (muddy) → olive → teal → clear blue */
const TURB = [
  [0.1, '#1f8bea'],
  [1, '#22a6c8'],
  [5, '#4fb29a'],
  [20, '#a39a5a'],
  [100, '#b4793a'],
  [1000, '#7d5228'],
].map(([n, c]) => [Math.log10(n), new THREE.Color(c)]);
function turbColor(ntu) {
  const x = Math.log10(clamp(Number.isFinite(ntu) ? ntu : 1, 0.1, 1000));
  let i = 0;
  while (i < TURB.length - 2 && x > TURB[i + 1][0]) i++;
  const [a, ca] = TURB[i],
    [b, cb] = TURB[i + 1];
  return ca.clone().lerp(cb, clamp((x - a) / (b - a), 0, 1));
}
const STATUS = { ok: 'Checks pass', warn: 'Review', fail: 'Fails a check', na: 'No checks' };
// the treatment units the opening view is framed on (inlet → chlorine contact tank)
const FOCUS = new Set(['inlet', 'floc', 'sed', 'filt', 'ct']);
/** direction from the point looked at to the camera: az = bearing from south towards east, el = height above ground */
const dirFrom = (az, el) => new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
const HOME_DIR = dirFrom(-0.75, 0.55); // three-quarter view from the south-west, 31° up: the water flows away from you
// where a framed view may reach on the canvas (−1 … 1): clear of the panel at the top and the steps at the bottom
const FRAME = { x: 0.94, top: 0.66, bot: -0.74 };
const LOST = 'The graphics card was reset. The 3D view comes back in a moment.';

const SKY_VS = `varying vec3 vDir; void main() { vDir = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`;
const SKY_FS = `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; uniform vec3 sunDir; uniform vec3 sunColor; uniform float sunAmt;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float hgt = d.y;
  vec3 c = hgt > 0.0 ? mix(horizon, top, pow(smoothstep(0.0, 0.9, hgt), 0.55)) : mix(horizon, bottom, smoothstep(0.0, -0.12, hgt));
  float s = max(dot(d, normalize(sunDir)), 0.0);
  c += sunColor * (pow(s, 900.0) * 6.0 + pow(s, 14.0) * 0.22 * sunAmt);
  gl_FragColor = vec4(c, 1.0);
  #include <colorspace_fragment>
}`;

function cloudTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 128;
  const g = c.getContext('2d');
  let seed = 11;
  const R = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 26; i++) {
    const x = 40 + R() * 176,
      y = 52 + R() * 34 - Math.abs(x - 128) * 0.12,
      r = 18 + R() * 30;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(255,255,255,.95)');
    gr.addColorStop(0.6, 'rgba(255,255,255,.55)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------ viewer
function createViewer() {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  if (!renderer.getContext()) throw new Error('no WebGL context');
  // software graphics (no working graphics card / blocked driver): every frame drawn holds up the whole program
  const softGL = (() => {
    try {
      const gl = renderer.getContext(),
        dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(
        String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
      );
    } catch {
      return false;
    }
  })();
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.98;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  let pixelRatio = 1; // set by applyQuality (Settings → Appearance → Animation quality)

  const M = createMaterials();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.5, 9000);
  camera.position.set(120, 140, 260);

  // sky dome, stars and clouds
  const skyU = {
    top: { value: new THREE.Color() },
    horizon: { value: new THREE.Color() },
    bottom: { value: new THREE.Color() },
    sunDir: { value: new THREE.Vector3(0.5, 0.6, 0.4) },
    sunColor: { value: new THREE.Color('#fff2d6') },
    sunAmt: { value: 1 },
  };
  const skyMat = new THREE.ShaderMaterial({
    uniforms: skyU,
    vertexShader: SKY_VS,
    fragmentShader: SKY_FS,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    toneMapped: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMat);
  sky.scale.setScalar(5000);
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);
  const starGeo = new THREE.BufferGeometry(),
    sp = [];
  for (let i = 0; i < 900; i++) {
    const a = Math.random() * Math.PI * 2,
      y = 0.08 + Math.random() * 0.92,
      rr = Math.sqrt(1 - y * y);
    sp.push(Math.cos(a) * rr * 4000, y * 4000, Math.sin(a) * rr * 4000);
  }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  const stars = new THREE.Points(starGeo, M.stars);
  stars.frustumCulled = false;
  stars.renderOrder = -9;
  scene.add(stars);
  const cloudMat = new THREE.SpriteMaterial({
    map: cloudTexture(),
    transparent: true,
    depthWrite: false,
    fog: false,
    opacity: 0.9,
  });
  const clouds = new THREE.Group();
  for (let i = 0; i < 16; i++) {
    const s = new THREE.Sprite(cloudMat),
      a = (i / 16) * Math.PI * 2 + Math.random() * 0.3,
      d = 500 + Math.random() * 900,
      w = 160 + Math.random() * 220;
    s.position.set(Math.cos(a) * d, 180 + Math.random() * 200, Math.sin(a) * d);
    s.scale.set(w, w / 2, 1);
    s.userData.speed = 1.5 + Math.random() * 2;
    clouds.add(s);
  }
  scene.add(clouds);

  // environment maps for reflections (day and night)
  const envScene = new THREE.Scene();
  const envSky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), skyMat);
  envSky.frustumCulled = false;
  envScene.add(envSky);
  const envMaps = {};

  // lights
  const hemi = new THREE.HemisphereLight('#d6ebff', '#5f7d3e', 0.75);
  const sun = new THREE.DirectionalLight('#fff1dc', 2.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.12;
  sun.shadow.radius = 3;
  scene.add(hemi, sun, sun.target);
  scene.fog = new THREE.Fog('#cfe3f3', 600, 3200);

  const SKY = {
    day: { top: '#3f8fe0', horizon: '#cfe6f6', bottom: '#9fb98a', fog: '#cfe3f3' },
    dusk: { top: '#2b4c8c', horizon: '#f4a76a', bottom: '#5a5a4a', fog: '#c7a991' },
    night: { top: '#06112b', horizon: '#1f3560', bottom: '#111c28', fog: '#182a48' },
  };
  const cA = new THREE.Color(),
    cB = new THREE.Color();
  const mix3 = (key, k, out) => {
    if (k < 0.5) {
      cA.set(SKY.day[key]);
      cB.set(SKY.dusk[key]);
      out.copy(cA).lerp(cB, k * 2);
    } else {
      cA.set(SKY.dusk[key]);
      cB.set(SKY.night[key]);
      out.copy(cA).lerp(cB, (k - 0.5) * 2);
    }
    return out;
  };
  const applySky = (k) => {
    mix3('top', k, skyU.top.value);
    mix3('horizon', k, skyU.horizon.value);
    mix3('bottom', k, skyU.bottom.value);
    mix3('fog', k, scene.fog.color);
    skyU.sunAmt.value = 1 - k;
    skyU.sunColor.value.set(k > 0.6 ? '#9fb7ff' : '#fff2d6').multiplyScalar(k > 0.6 ? 0.25 : 1);
  };
  const sunDirDay = new THREE.Vector3(0.55, 0.72, 0.42).normalize(),
    moonDir = new THREE.Vector3(-0.45, 0.6, -0.5).normalize();
  // rendered on the GPU only, so made again after the graphics context is restored
  function makeEnv() {
    const pmrem = new THREE.PMREMGenerator(renderer);
    for (const [name, k] of [
      ['day', 0],
      ['night', 1],
    ]) {
      applySky(k);
      skyU.sunDir.value.copy(k ? moonDir : sunDirDay);
      envMaps[name] = pmrem.fromScene(envScene, 0.02, 0.1, 200).texture;
    }
    pmrem.dispose();
  }
  makeEnv();

  // selection & hover highlights
  const frameGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const hoverFrame = new THREE.Mesh(
    frameGeo,
    new THREE.MeshBasicMaterial({
      map: M.T.frame,
      color: '#ffd84a',
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    }),
  );
  const selFrame = new THREE.Mesh(
    frameGeo,
    new THREE.MeshBasicMaterial({
      map: M.T.frame,
      color: '#3fd2ff',
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    }),
  );
  hoverFrame.renderOrder = selFrame.renderOrder = 5;
  hoverFrame.visible = selFrame.visible = false;
  const selBox = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({ color: '#46d6ff', transparent: true, opacity: 0.9, depthTest: false, fog: false }),
  );
  selBox.visible = false;
  selBox.renderOrder = 6;
  const marker = new THREE.Mesh(
    new THREE.ConeGeometry(1.1, 2.4, 20).rotateX(Math.PI),
    new THREE.MeshStandardMaterial({ color: '#2ec8ff', emissive: '#1aa8ff', emissiveIntensity: 0.9, roughness: 0.3 }),
  );
  marker.visible = false;
  scene.add(hoverFrame, selFrame, selBox, marker);

  // ---------------------------------------------------------------- DOM
  const canvas = renderer.domElement;
  canvas.className = 'p3-canvas';
  canvas.tabIndex = 0;
  const labels = h('div', { class: 'p3-labels' });
  const tip = h('div', { class: 'p3-tip' });
  const hudName = h('div', { class: 'p3-name' }),
    hudCap = h('div', { class: 'p3-cap' });
  const legend = h('div', { class: 'p3-legend' });
  const live = h('div', { class: 'p3-live' });
  const hud = h(
    'div',
    { class: 'p3-hud' },
    h('div', { class: 'p3-badge' }, h('span', { class: 'p3-pulse' }), 'Live 3D plant'),
    hudName,
    hudCap,
    legend,
    live,
  );
  const steps = h('div', { class: 'p3-steps' });
  const info = h('div', { class: 'p3-info' });
  const tour = h('div', { class: 'p3-tour' });
  const hint = h(
    'div',
    { class: 'p3-hint' },
    icon('move'),
    'Drag to turn · right-drag to move · scroll to zoom · click a structure for its design',
  );
  const needle = h('div', { class: 'p3-needle' }, h('span', null, 'N'));
  const compass = h('button', { class: 'p3-compass', title: 'Face north', onclick: () => faceNorth() }, needle);
  const msg = h('div', { class: 'p3-msg', hidden: true });
  const btn = (ic, title, fn, cls = '') =>
    h(
      'button',
      {
        class: 'p3-btn ' + cls,
        title,
        'aria-label': title,
        onclick: (e) => {
          e.stopPropagation();
          fn(e);
        },
      },
      icon(ic),
    );
  const B = {
    tour: btn('play', 'Guided tour of the plant', () => (state.tour ? stopTour() : startTour())),
    rotate: btn('reset', 'Turn slowly (auto-rotate)', () => setRotate(!controls.autoRotate)),
    night: btn('moon', 'Day / night', () => setNight(state.nightTarget ? 0 : 1)),
    season: btn('rain', 'Monsoon: show water at peak raw-water turbidity', () => setSeason(!state.peak)),
    xray: btn('eye', 'X-ray: see inside buildings and the covered reservoir', () => setXray(!state.xray)),
    labels: btn('pin', 'Labels on / off', () => setLabels(!state.labels)),
    flow: btn('droplets', 'Water flow on / off', () => setFlow(!state.flow)),
    anim: btn('pause', 'Pause / play the animation', () => setPaused(!state.paused)),
    home: btn('target', 'Back to the treatment units (Home)', () => flyHome()),
    shot: btn('image', 'Save this view as a picture (PNG)', () => snapshot()),
    full: btn('maximize', 'Full screen', () => toggleFull()),
  };
  const sep = () => h('span', { class: 'p3-sep' });
  const tools = h(
    'div',
    { class: 'p3-tools' },
    B.tour,
    sep(),
    B.rotate,
    B.night,
    B.season,
    B.xray,
    sep(),
    B.labels,
    B.flow,
    B.anim,
    sep(),
    B.home,
    B.shot,
    B.full,
  );
  // view controls: click = one step, press and hold = keep moving
  const navBtn = (ic, title, step) => {
    const b = h('button', { class: 'p3-btn', title, 'aria-label': title }, icon(ic));
    let timer = 0;
    const end = () => {
      clearTimeout(timer);
      if (state.hold) state.hold = null;
      else if (timer) startNudge(step);
      timer = 0;
    };
    b.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      b.setPointerCapture?.(e.pointerId);
      timer = setTimeout(() => {
        timer = 0;
        state.hold = step;
        state.userMoved = true;
        anim.fly = anim.nudge = null;
        start();
      }, 320);
    });
    b.addEventListener('pointerup', end);
    b.addEventListener('pointercancel', () => {
      clearTimeout(timer);
      timer = 0;
      state.hold = null;
    });
    b.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        startNudge(step);
      }
    });
    return b;
  };
  const viewsMenu = h('div', { class: 'p3-views', role: 'menu' });
  const B2 = {
    zin: navBtn('zoomIn', 'Zoom in (+)', 'in'),
    zout: navBtn('zoomOut', 'Zoom out (−)', 'out'),
    left: navBtn('reset', 'Turn left (←)', 'left'),
    right: navBtn('rotateCw', 'Turn right (→)', 'right'),
    up: navBtn('chevronUp', 'Look from higher (↑)', 'up'),
    down: navBtn('chevronDown', 'Look from lower (↓)', 'down'),
    views: btn('camera', 'Views: treatment units, whole site, plan, from each side', () => toggleViews()),
  };
  const nav = h(
    'div',
    { class: 'p3-nav' },
    B2.zin,
    B2.zout,
    h('span', { class: 'p3-hsep' }),
    B2.left,
    B2.right,
    B2.up,
    B2.down,
    h('span', { class: 'p3-hsep' }),
    B2.views,
  );
  const el = h(
    'div',
    { class: 'p3', tabIndex: -1 },
    canvas,
    labels,
    hud,
    tools,
    compass,
    nav,
    viewsMenu,
    steps,
    info,
    tour,
    tip,
    hint,
    msg,
  );

  // ---------------------------------------------------------------- controls
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.maxPolarAngle = 1.46;
  controls.minDistance = 6;
  controls.maxDistance = 1500;
  controls.screenSpacePanning = false;
  controls.zoomToCursor = true;
  controls.autoRotateSpeed = 0.45;
  // anything done in the 3D view (toolbar, steps, info panel, picking) or a camera move: draw the next frame
  const touch = () => (state.dirty = true);
  for (const ev of ['pointerdown', 'click', 'keydown', 'wheel']) el.addEventListener(ev, touch, true);
  controls.addEventListener('change', touch);
  controls.addEventListener('start', () => {
    state.userMoved = true;
    anim.fly = anim.nudge = null;
    hint.classList.add('gone');
    if (controls.autoRotate) setRotate(false);
    if (state.tour && !state.tourPaused) pauseTour(true);
  });

  // ---------------------------------------------------------------- state
  const state = {
    r: null,
    project: null,
    sig: '',
    plant: null,
    units: [],
    pickables: [],
    stepList: [],
    colors: {},
    sel: null,
    hover: null,
    night: 0,
    nightTarget: 0,
    peak: false,
    xray: false,
    labels: false,
    flow: true,
    hold: null,
    paused: false,
    tour: null,
    tourPaused: false,
    userMoved: false,
    visible: true,
    running: false,
    t: 0,
    last: 0,
    home: null,
    slow: 0,
    fast: 0,
    lowQ: 0,
    lastLive: 0,
    raf: 0,
    lost: false,
    reduced: null,
    quality: '',
    pending: false,
    dirty: true,
    needHome: '',
    focus: null,
    cost: 0,
    drawnAt: 0,
    lastDraw: 0,
    controlsMoving: false,
  };
  const anim = { fly: null, nudge: null };
  const LBL = new Map();

  // ---------------------------------------------------------------- build / update
  function update(r) {
    state.r = r;
    state.pending = true;
    state.dirty = true;
    start();
  }
  // bring the model up to date with the design (called from the next frame, so the dashboard shows first)
  function sync() {
    state.pending = false;
    const r = state.r;
    if (!r) return;
    applySettings();
    const spec = specOf(r);
    const sig = spec ? JSON.stringify(spec) : '';
    if (sig !== state.sig) {
      state.sig = sig;
      rebuild(spec);
    }
    msg.hidden = !!state.plant && !state.lost;
    msg.textContent = state.lost
      ? LOST
      : !spec
        ? 'The 3D plant appears here once the site layout is designed.'
        : 'The 3D plant could not be built for this design.';
    recolor();
    refreshHud();
    refreshSteps();
    refreshLabels();
    if (state.sel) showInfo(state.sel);
  }
  function rebuild(spec) {
    const first = !state.plant,
      selKey = state.sel?.key;
    // another project opened → back to the overview; a design change → camera and selection stay
    const su = store.project?.inputs?.setup || {},
      pk = `${store.filePath || ''}|${su.code || ''}|${su.name || ''}`;
    const newProject = !first && state.project !== pk;
    state.project = pk;
    if (state.tour) stopTour();
    if (state.plant) {
      scene.remove(state.plant.root);
      state.plant.dispose();
      state.plant = null;
    }
    state.units = [];
    state.pickables = [];
    clearSel();
    setHover(null);
    if (!spec) return;
    try {
      state.plant = buildPlant(spec, M, state.colors);
    } catch (e) {
      console.error('3D plant failed', e);
      return;
    }
    scene.add(state.plant.root);
    state.units = state.plant.units;
    const skip = new Set(['site', 'trees', 'hills', 'pipes', 'strips', 'channel']);
    state.pickables = state.plant.root.children.filter((o) => o.isGroup && !skip.has(o.name));
    if (state.xray) M.setXray(true);
    if (state.plant.flowPoints) state.plant.flowPoints.visible = state.flow;
    if (state.plant.strips) state.plant.strips.visible = state.flow;
    // shadow camera fitted to the site
    const W = spec.W,
      H = spec.H,
      R = Math.hypot(W, H) / 2 + 40;
    const sc = sun.shadow.camera;
    sc.left = -R;
    sc.right = R;
    sc.top = R;
    sc.bottom = -R;
    sc.near = 1;
    sc.far = 600 + R * 2;
    sc.updateProjectionMatrix();
    sun.shadow.needsUpdate = true;
    // the whole site sets how far out you can zoom and the fog; the home view frames the treatment units
    const bb = new THREE.Box3();
    for (const u of state.units) if (u.key !== 'tower') bb.union(u.box);
    const bs = bb.getSize(new THREE.Vector3());
    const D = Math.max(bs.x, bs.z * 1.6) * 0.9 + 24;
    const core = state.units.filter((u) => FOCUS.has(u.key));
    state.focus = corners(core.length >= 2 ? core : state.units.filter((u) => u.key !== 'tower'), 1.5);
    state.sitePts = corners(
      state.units.filter((u) => u.key !== 'tower'),
      2,
    );
    state.home = homeView();
    controls.maxDistance = D * 4;
    state.bounds = { x: W / 2 + 120, z: H / 2 + 120 };
    scene.fog.near = D * 1.7;
    scene.fog.far = D * 1.7 + 3000;
    buildLabels();
    if (first) state.needHome = 'intro';
    else if (newProject) state.needHome = 'fly';
    else if (selKey && unitBy(selKey)) select(unitBy(selKey));
  }
  function recolor() {
    const r = state.r;
    if (!r) return;
    const T = stageTurbidity(r, state.peak);
    const c = turbColor;
    const C = state.colors;
    C.raw = c(T.raw);
    C.coag = c(T.raw).lerp(new THREE.Color('#d9b884'), 0.18);
    C.floc = c(Math.sqrt(T.raw * Math.max(T.settled, 0.2)) * 1.6);
    C.settled = c(T.settled);
    C.filtered = c(T.filtered);
    C.treated = c(T.treated).lerp(new THREE.Color('#1666d8'), 0.35);
    C.wash = new THREE.Color('#9c7a4c');
    C.sludge = new THREE.Color('#6b4f33');
    if (state.plant) colorWaters(state.plant.waters, C);
    legend.replaceChildren(
      ...[
        ['Raw', T.raw, C.raw],
        [r.sed?.enabled ? 'Settled' : 'Pre-treated', T.settled, C.settled],
        ['Filtered', T.filtered, C.filtered],
        ['Treated', T.treated, C.treated],
      ].map(([l, v, col]) =>
        h(
          'span',
          { class: 'p3-chip', title: `${l} water · ${fmt(v, 2)} NTU ${state.peak ? '(monsoon peak)' : '(average)'}` },
          h('i', { style: { background: '#' + col.getHexString() } }),
          h('b', null, l),
          h('span', null, `${fmt(v, v < 1 ? 2 : v < 10 ? 1 : 0)} NTU`),
        ),
      ),
      h('span', { class: 'p3-season' }, state.peak ? 'monsoon peak' : 'average'),
    );
  }
  function refreshHud() {
    const r = state.r,
      s = store.project?.inputs?.setup || {},
      d = r?.demand || {};
    hudName.textContent = s.name || 'Untitled project';
    hudCap.textContent = d.Qd
      ? `${fmt(d.Qd / 1000, 1)} MLD · ${fmt(d.Qd, 0)} m³/d · ${d.nTrains || 1} stream${d.nTrains > 1 ? 's' : ''}`
      : '';
  }
  function refreshSteps() {
    const r = state.r;
    if (!r) return;
    state.stepList = processSteps(r, state.units);
    steps.replaceChildren(
      ...state.stepList.map((s, i) =>
        h(
          'button',
          {
            class: 'p3-step' + (state.sel?.key === s.key ? ' on' : ''),
            'data-key': s.key,
            title: `${s.n}. ${s.short} – ${STATUS[s.status]}`,
            onclick: () => {
              const u = unitBy(s.key);
              if (u) {
                if (state.tour) stopTour();
                select(u);
                flyTo(u);
              }
            },
          },
          h('span', { class: 'p3-n ' + s.status }, String(s.n)),
          h('span', { class: 'p3-sl' }, s.short),
          i < state.stepList.length - 1 ? h('span', { class: 'p3-arrow' }) : null,
        ),
      ),
    );
  }
  const unitBy = (key) => state.units.find((u) => u.key === key);

  // ---------------------------------------------------------------- labels
  function buildLabels() {
    labels.replaceChildren();
    LBL.clear();
    for (const u of state.units) {
      const isStep = ['intake', 'inlet', 'floc', 'sed', 'filt', 'ct', 'cwr', 'twp', 'tower'].includes(u.key);
      const e = h('div', {
        class: 'p3-lbl ' + (isStep ? 'step' : 'bld'),
        onclick: () => {
          select(u);
          flyTo(u);
        },
      });
      labels.append(e);
      LBL.set(u.key, { el: e, u, isStep, x: -1, y: -1, o: -1 });
    }
    refreshLabels();
  }
  function refreshLabels() {
    const r = state.r;
    if (!r) return;
    const nums = new Map(state.stepList.map((s) => [s.key, s]));
    for (const L of LBL.values()) {
      const s = nums.get(L.u.key);
      const title = L.u.key === 'twp' ? 'Pump house' : L.u.key === 'tower' ? 'Service reservoir' : shortLabel(L.u);
      L.el.replaceChildren(
        ...(s
          ? [h('span', { class: 'p3-n ' + s.status }, String(s.n)), h('span', null, s.short)]
          : [h('span', null, title)]),
      );
      L.w = 0;
    }
  }
  const shortLabel = (u) =>
    ({
      chem: 'Chemical house',
      chlor: 'Chlorination',
      admin: 'Admin & lab',
      sub: 'Substation',
      work: 'Workshop',
      guard: 'Guard house',
      quarters: 'Quarters',
      rec: 'Wash-water tank',
      thick: 'Thickener',
      beds: 'Drying beds',
    })[u.key] || u.label;
  const pv = new THREE.Vector3();
  const placed = [];
  function placeLabels(w, hh) {
    const show = state.labels && !state.tour;
    labels.style.display = show ? '' : 'none';
    if (!show) return;
    const camPos = camera.position,
      list = [];
    for (const L of LBL.values()) {
      pv.copy(L.u.anchor).project(camera);
      const vis = pv.z < 1 && pv.x > -1.1 && pv.x < 1.1 && pv.y > -1.1 && pv.y < 1.1;
      const dist = camPos.distanceTo(L.u.anchor);
      L.sel = state.sel?.key === L.u.key;
      L.o2 = vis ? (L.isStep || L.sel ? 1 : clamp(1.9 - dist / 300, 0, 1)) : 0;
      L.sx = Math.round(((pv.x + 1) / 2) * w);
      L.sy = Math.round(((1 - pv.y) / 2) * hh);
      if (!L.w && L.el.offsetWidth) {
        L.w = L.el.offsetWidth;
        L.h = L.el.offsetHeight;
      }
      list.push(L);
    }
    // steps first, then the selected one, then buildings; a label that would cover another is lifted (steps) or hidden
    list.sort((a, b) => b.sel - a.sel || b.isStep - a.isStep || b.sy - a.sy);
    placed.length = 0;
    for (const L of list) {
      let lead = 0;
      if (L.o2 > 0 && L.w) {
        const box = (dy) => [L.sx - L.w / 2 - 2, L.sy - L.h - 6 - dy, L.sx + L.w / 2 + 2, L.sy - 6 - dy];
        const hits = (r) => placed.some((p) => r[0] < p[2] && r[2] > p[0] && r[1] < p[3] && r[3] > p[1]);
        let r = box(0);
        for (let k = 0; k < 4 && hits(r); k++) {
          lead += L.h + 3;
          r = box(lead);
        }
        if (hits(r)) L.o2 = L.isStep ? L.o2 : 0;
        if (!L.isStep && lead > 0) L.o2 = Math.min(L.o2, 0.85);
        if (L.o2 > 0) placed.push(r);
      }
      if (L.sx !== L.x || L.sy !== L.y || lead !== L.lead) {
        L.el.style.transform = `translate(${L.sx}px, ${L.sy - lead}px) translate(-50%, -100%)`;
        if (lead !== L.lead) L.el.style.setProperty('--lead', lead + 'px');
        L.x = L.sx;
        L.y = L.sy;
        L.lead = lead;
      }
      const oo = Math.round(L.o2 * 20) / 20;
      if (oo !== L.o) {
        L.el.style.opacity = oo;
        L.el.style.pointerEvents = oo > 0.3 ? 'auto' : 'none';
        L.o = oo;
      }
      L.el.classList.toggle('sel', L.sel);
    }
  }

  // ---------------------------------------------------------------- picking
  const ray = new THREE.Raycaster(),
    ndc = new THREE.Vector2();
  ray.params.Points.threshold = 0.2;
  function pick(ev) {
    const rc = canvas.getBoundingClientRect();
    ndc.set(((ev.clientX - rc.left) / rc.width) * 2 - 1, -((ev.clientY - rc.top) / rc.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    // first surface hit on a structure, then the structure whose footprint holds that point
    for (const x of ray.intersectObjects(state.pickables, true)) {
      const u = unitAt(x.point);
      if (u) return u;
    }
    return null;
  }
  function unitAt(p) {
    let best = null,
      bv = Infinity;
    for (const u of state.units) {
      const b = u.box;
      if (p.x < b.min.x - 0.8 || p.x > b.max.x + 0.8 || p.z < b.min.z - 0.8 || p.z > b.max.z + 0.8 || p.y > b.max.y + 2)
        continue;
      const v = (b.max.x - b.min.x) * (b.max.z - b.min.z);
      if (v < bv) {
        bv = v;
        best = u;
      }
    }
    return best;
  }
  let down = null,
    moveQueued = null;
  canvas.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  canvas.addEventListener('pointerup', (e) => {
    if (!down) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 5 || e.button !== 0) return;
    const u = pick(e);
    if (u) select(u);
    else clearSel();
  });
  canvas.addEventListener('dblclick', (e) => {
    const u = pick(e);
    if (u) {
      select(u);
      flyTo(u);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons) {
      tip.classList.remove('on');
      return;
    }
    if (moveQueued) {
      moveQueued = e;
      return;
    }
    moveQueued = e;
    requestAnimationFrame(() => {
      const ev = moveQueued;
      moveQueued = null;
      const u = pick(ev);
      setHover(u);
      if (u) {
        const rc = el.getBoundingClientRect(),
          i = unitInfo(u.key, state.r, u.label);
        tip.replaceChildren(
          h('b', null, i.title),
          h('span', { class: 'p3-st ' + i.status }, STATUS[i.status]),
          h('em', null, 'click for details'),
        );
        tip.style.transform = `translate(${ev.clientX - rc.left + 14}px, ${ev.clientY - rc.top + 14}px)`;
        tip.classList.add('on');
      } else tip.classList.remove('on');
    });
  });
  canvas.addEventListener('pointerleave', () => {
    setHover(null);
    tip.classList.remove('on');
  });
  // Esc anywhere in the 3D view (canvas, toolbar, info panel): end the tour, else clear the selection
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (state.tour || state.sel)) {
      e.stopPropagation();
      if (state.tour) stopTour();
      else clearSel();
    }
  });

  function frameTo(mesh, u, pad) {
    const b = u.box,
      sx = b.max.x - b.min.x + pad,
      sz = b.max.z - b.min.z + pad;
    mesh.scale.set(sx, 1, sz);
    mesh.position.set((b.min.x + b.max.x) / 2, Math.max(0.2, b.min.y + 0.2), (b.min.z + b.max.z) / 2);
  }
  function setHover(u) {
    if (u !== state.hover) state.dirty = true;
    state.hover = u;
    canvas.style.cursor = u ? 'pointer' : '';
    hoverFrame.visible = !!u && u !== state.sel;
    if (u) frameTo(hoverFrame, u, 4);
  }
  function select(u) {
    state.sel = u;
    frameTo(selFrame, u, 5);
    selFrame.visible = true;
    const b = u.box,
      sz = new THREE.Vector3();
    b.getSize(sz);
    selBox.scale.set(sz.x + 0.6, sz.y + 0.6, sz.z + 0.6);
    b.getCenter(selBox.position);
    selBox.visible = true;
    marker.visible = true;
    hoverFrame.visible = false;
    if (!state.tour) showInfo(u);
    for (const b2 of steps.children) b2.classList.toggle('on', b2.dataset.key === u.key);
  }
  function clearSel() {
    state.sel = null;
    selFrame.visible = selBox.visible = marker.visible = false;
    info.classList.remove('on');
    for (const b2 of steps.children) b2.classList.remove('on');
  }
  function showInfo(u) {
    const r = state.r;
    if (!r) return;
    const i = unitInfo(u.key, r, u.label);
    info.replaceChildren(
      h(
        'div',
        { class: 'p3-ih' },
        h('span', { class: 'p3-st ' + i.status }, STATUS[i.status]),
        h('button', { class: 'p3-x', title: 'Close', onclick: () => clearSel() }, icon('x')),
      ),
      h('div', { class: 'p3-it' }, i.title),
      i.text ? h('div', { class: 'p3-itx' }, i.text) : null,
      i.rows.length
        ? h(
            'dl',
            { class: 'p3-rows' },
            i.rows.flatMap(([l, v]) => [h('dt', null, l), h('dd', null, v)]),
          )
        : null,
      h(
        'div',
        { class: 'p3-ia' },
        h('button', { class: 'btn sm primary', onclick: () => navigate(i.page) }, icon('arrowRight'), 'Open design'),
        h('button', { class: 'btn sm', onclick: () => flyTo(u) }, icon('crosshair'), 'Fly to'),
      ),
    );
    info.classList.add('on');
  }

  // ---------------------------------------------------------------- camera moves
  function flyCam(pos, target, dur = 1.6) {
    // reduced motion: jump to the view instead of flying
    if (state.reduced) {
      anim.fly = null;
      camera.position.copy(pos);
      controls.target.copy(target);
      return;
    }
    anim.fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: target, s: 0, dur };
  }
  function flyTo(u, dur = 1.6) {
    const b = u.box,
      c = new THREE.Vector3(),
      sz = new THREE.Vector3();
    b.getCenter(c);
    b.getSize(sz);
    const span = Math.max(sz.x, sz.z, sz.y * 1.5),
      dist = clamp(span * 1.25 + 18, 22, 260);
    const dir = camera.position.clone().sub(controls.target);
    dir.y = 0;
    if (dir.lengthSq() < 1) dir.set(0.3, 0, 1);
    dir.normalize();
    const pol = 0.95; // ~54° from vertical
    const pos = c.clone().addScaledVector(dir, Math.sin(pol) * dist);
    pos.y = c.y + Math.cos(pol) * dist + 4;
    const tgt = c.clone();
    tgt.y = b.min.y + sz.y * 0.3;
    flyCam(pos, tgt, dur);
  }
  /** the 8 corners of each unit's box (grown by pad m) – what a framed view must show */
  function corners(units, pad = 0) {
    const pts = [];
    for (const u of units) {
      const b = u.box.clone().expandByScalar(pad);
      for (const x of [b.min.x, b.max.x])
        for (const y of [Math.max(0, b.min.y), b.max.y])
          for (const z of [b.min.z, b.max.z]) pts.push(new THREE.Vector3(x, y, z));
    }
    return pts;
  }
  /** the closest view along dir (point looked at → camera) that shows every point inside FRAME, centred in it */
  function fitView(pts, dir, fr = FRAME) {
    if (!pts?.length) return null;
    const cam = camera.clone();
    if (W && H) cam.aspect = W / H;
    cam.updateProjectionMatrix();
    const c = new THREE.Vector3();
    for (const p of pts) c.add(p);
    c.divideScalar(pts.length);
    c.y = Math.min(c.y, 2);
    const v = new THREE.Vector3(),
      ext = [0, 0, 0, 0];
    const place = (d) => {
      cam.position.copy(c).addScaledVector(dir, d);
      cam.up.set(0, 1, 0);
      cam.lookAt(c);
      cam.updateMatrixWorld();
    };
    const measure = () => {
      ext[0] = ext[2] = Infinity;
      ext[1] = ext[3] = -Infinity;
      for (const p of pts) {
        v.copy(p).project(cam);
        if (v.z >= 1) return false;
        ext[0] = Math.min(ext[0], v.x);
        ext[1] = Math.max(ext[1], v.x);
        ext[2] = Math.min(ext[2], v.y);
        ext[3] = Math.max(ext[3], v.y);
      }
      return true;
    };
    const fits = (d) => {
      place(d);
      return measure() && ext[0] > -fr.x && ext[1] < fr.x && ext[2] > fr.bot && ext[3] < fr.top;
    };
    let d = 0;
    const right = new THREE.Vector3(),
      up = new THREE.Vector3();
    // fit the distance, then move the point looked at so the plant sits in the middle of the free area; twice
    for (let pass = 0; pass < 3; pass++) {
      let lo = 4,
        hi = 6000;
      for (let i = 0; i < 28; i++) {
        const m = (lo + hi) / 2;
        if (fits(m)) hi = m;
        else lo = m;
      }
      d = hi;
      if (pass === 2) break;
      place(d);
      if (!measure()) break;
      const hh = d * Math.tan((cam.fov * Math.PI) / 360),
        hw = hh * cam.aspect;
      right.setFromMatrixColumn(cam.matrixWorld, 0);
      up.setFromMatrixColumn(cam.matrixWorld, 1);
      c.addScaledVector(right, ((ext[0] + ext[1]) / 2) * hw);
      c.addScaledVector(up, ((ext[2] + ext[3]) / 2 - (fr.top + fr.bot) / 2) * hh);
    }
    return { pos: c.clone().addScaledVector(dir, d), target: c.clone() };
  }
  // home view: the treatment units seen from the south-south-east, as close as the 3D view's shape allows
  const homeView = () => fitView(state.focus, HOME_DIR) || state.home;
  /** preset views (Views menu) */
  const VIEWS = [
    ['units', 'focus', 'Treatment units', 'Home'],
    ['site', 'scan', 'Whole site'],
    ['plan', 'map', 'Plan – from above'],
    ['south', 'camera', 'From the south'],
    ['east', 'camera', 'From the east'],
    ['north', 'camera', 'From the north'],
    ['west', 'camera', 'From the west'],
    ['bird', 'eye', 'Bird’s-eye – treatment units'],
  ];
  function goView(key) {
    toggleViews(false);
    if (state.tour) stopTour();
    setRotate(false);
    state.userMoved = true;
    if (key === 'units') return flyHome(1.4);
    const F = state.focus,
      S = state.sitePts || F;
    const v =
      key === 'site'
        ? fitView(S, dirFrom(0.3, 0.68))
        : key === 'plan'
          ? fitView(S, new THREE.Vector3(0, 1, 0.012).normalize(), { x: 0.95, top: 0.8, bot: -0.8 })
          : key === 'bird'
            ? fitView(F, dirFrom(-0.35, 1.08))
            : fitView(F, dirFrom({ south: 0, east: Math.PI / 2, north: Math.PI, west: -Math.PI / 2 }[key], 0.52));
    if (v) flyCam(v.pos, v.target, 1.4);
  }
  function toggleViews(on = !viewsMenu.classList.contains('on')) {
    if (on)
      viewsMenu.replaceChildren(
        h('div', { class: 'p3-vh' }, 'Views'),
        ...VIEWS.map(([k, ic, label, key]) =>
          h(
            'button',
            { class: 'p3-vi', role: 'menuitem', onclick: () => goView(k) },
            icon(ic),
            h('span', null, label),
            key ? h('kbd', null, key) : null,
          ),
        ),
      );
    viewsMenu.classList.toggle('on', on);
    B2.views.classList.toggle('on', on);
  }
  el.addEventListener('pointerdown', (e) => {
    if (viewsMenu.classList.contains('on') && !viewsMenu.contains(e.target) && !B2.views.contains(e.target))
      toggleViews(false);
  });
  // turn (around the vertical), tilt and zoom about the point looked at
  const orbit = new THREE.Spherical(),
    offs = new THREE.Vector3();
  function nudge(dAz, dPol, kZoom) {
    offs.copy(camera.position).sub(controls.target);
    orbit.setFromVector3(offs);
    orbit.theta += dAz;
    orbit.phi = clamp(orbit.phi + dPol, 0.03, controls.maxPolarAngle);
    orbit.radius = clamp(orbit.radius * kZoom, controls.minDistance, controls.maxDistance);
    camera.position.copy(controls.target).add(offs.setFromSpherical(orbit));
  }
  // one click: [turn rad, tilt rad, zoom factor]; held down: the same per second
  const STEP = {
    left: [-Math.PI / 6, 0, 1],
    right: [Math.PI / 6, 0, 1],
    up: [0, -0.2, 1],
    down: [0, 0.2, 1],
    in: [0, 0, 0.7],
    out: [0, 0, 1 / 0.7],
  };
  const RATE = {
    left: [-0.9, 0, 1],
    right: [0.9, 0, 1],
    up: [0, -0.5, 1],
    down: [0, 0.5, 1],
    in: [0, 0, 0.4],
    out: [0, 0, 2.5],
  };
  function startNudge(key) {
    const [a, p, z] = STEP[key];
    state.userMoved = true;
    anim.fly = null;
    if (controls.autoRotate) setRotate(false);
    if (state.reduced) nudge(a, p, z);
    else {
      // a step still running (keys pressed quickly): finish it at once, then start the new one
      const n = anim.nudge;
      if (n) nudge(n.a * (1 - ease(n.s)), n.p * (1 - ease(n.s)), Math.pow(n.z, 1 - ease(n.s)));
      anim.nudge = { a, p, z, s: 0, dur: 0.45 };
    }
    state.dirty = true;
    start();
  }
  /** shift the view sideways or forwards along the ground by a share of the viewing distance */
  function pan(dx, dz) {
    const d = camera.position.distanceTo(controls.target) * 0.12;
    const fwd = controls.target.clone().sub(camera.position).setY(0).normalize(),
      right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const m = right.multiplyScalar(dx * d).addScaledVector(fwd, dz * d);
    flyCam(camera.position.clone().add(m), controls.target.clone().add(m), 0.4);
  }
  // keys in the 3D view: arrows turn and tilt (with Shift: move), + / − zoom, Home: treatment units
  el.addEventListener('keydown', (e) => {
    if (e.target.closest?.('.p3-info, .p3-tour') || e.ctrlKey || e.altKey || e.metaKey) return;
    const k = e.key;
    const act = e.shiftKey
      ? {
          ArrowLeft: () => pan(-1, 0),
          ArrowRight: () => pan(1, 0),
          ArrowUp: () => pan(0, 1),
          ArrowDown: () => pan(0, -1),
        }[k]
      : {
          ArrowLeft: () => startNudge('left'),
          ArrowRight: () => startNudge('right'),
          ArrowUp: () => startNudge('up'),
          ArrowDown: () => startNudge('down'),
          '+': () => startNudge('in'),
          '=': () => startNudge('in'),
          '-': () => startNudge('out'),
          _: () => startNudge('out'),
          Home: () => goView('units'),
        }[k];
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      act();
    }
  });
  function flyHome(dur = 1.8) {
    if (state.home) flyCam(state.home.pos.clone(), state.home.target.clone(), dur);
    clearSel();
  }
  function faceNorth() {
    const d = camera.position.clone().sub(controls.target),
      r = Math.hypot(d.x, d.z);
    flyCam(controls.target.clone().add(new THREE.Vector3(0, d.y, r)), controls.target.clone(), 1);
  }
  function intro() {
    if (!state.home) return;
    const { pos, target } = state.home;
    if (state.reduced) {
      camera.position.copy(pos);
      controls.target.copy(target);
      return;
    }
    // a short glide in from a little further out and to the side
    const off = pos.clone().sub(target);
    camera.position.copy(target).add(off.multiplyScalar(1.5).applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.35));
    controls.target.copy(target);
    flyCam(pos.clone(), target.clone(), 2.4);
  }

  // ---------------------------------------------------------------- toolbar actions
  function setRotate(on) {
    controls.autoRotate = on;
    B.rotate.classList.toggle('on', on);
  }
  function setNight(k) {
    state.nightTarget = k;
    B.night.replaceChildren(icon(k ? 'sun' : 'moon'));
    B.night.classList.toggle('on', !!k);
  }
  function setSeason(on) {
    state.peak = on;
    B.season.classList.toggle('on', on);
    recolor();
  }
  function setXray(on) {
    state.xray = on;
    M.setXray(on);
    B.xray.classList.toggle('on', on);
  }
  function setLabels(on) {
    state.labels = on;
    B.labels.classList.toggle('on', on);
    state.dirty = true;
  }
  function setFlow(on) {
    state.flow = on;
    M.setFlow(on);
    B.flow.classList.toggle('on', on);
    if (state.plant?.flowPoints) state.plant.flowPoints.visible = on;
    if (state.plant?.strips) state.plant.strips.visible = on;
  }
  function setPaused(on) {
    state.paused = on;
    B.anim.replaceChildren(icon(on ? 'play' : 'pause'));
    B.anim.classList.toggle('on', on);
  }
  function toggleFull() {
    if (document.fullscreenElement === el) document.exitFullscreen?.();
    else el.requestFullscreen?.().catch(() => el.classList.toggle('p3-max'));
  }
  document.addEventListener('fullscreenchange', () => {
    el.classList.toggle('p3-full', document.fullscreenElement === el);
    B.full.classList.toggle('on', document.fullscreenElement === el);
  });
  function snapshot() {
    const w = canvas.width,
      hh = canvas.height;
    if (!w || !hh) return;
    hoverFrame.visible = false;
    renderer.render(scene, camera);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const code = (store.project?.inputs?.setup?.code || 'WTP').replace(/[^\w-]+/g, '-');
      saveFile(`${code}-3D-plant.png`, blob, 'image/png');
    }, 'image/png');
  }

  // ---------------------------------------------------------------- guided tour
  function startTour() {
    const stops = tourStops(state.r, state.units);
    if (!stops.length) return;
    clearSel();
    setRotate(false);
    state.tour = { stops, i: -1, next: 0 };
    state.tourPaused = false;
    B.tour.classList.add('on');
    B.tour.replaceChildren(icon('x'));
    hint.classList.add('gone');
    tourGo(0);
  }
  function tourGo(i) {
    const T = state.tour;
    if (!T) return;
    if (i >= T.stops.length) {
      stopTour();
      flyHome(2.2);
      return;
    }
    T.i = clamp(i, 0, T.stops.length - 1);
    const s = T.stops[T.i],
      u = unitBy(s.key);
    if (u) {
      select(u);
      flyTo(u, 2.0);
    }
    T.next = performance.now() + 7000;
    renderTour();
  }
  function renderTour() {
    const T = state.tour;
    if (!T) {
      tour.classList.remove('on');
      return;
    }
    const s = T.stops[T.i];
    tour.replaceChildren(
      h('div', { class: 'p3-tn' }, `${T.i + 1} / ${T.stops.length}`),
      h('div', { class: 'p3-tb' }, h('b', null, s.title), h('span', null, s.text)),
      h(
        'div',
        { class: 'p3-tc' },
        h(
          'button',
          { class: 'p3-btn', title: 'Previous', onclick: () => tourGo(T.i - 1) },
          icon('chevronRight', 'flip'),
        ),
        h(
          'button',
          {
            class: 'p3-btn',
            title: state.tourPaused ? 'Continue' : 'Pause',
            onclick: () => pauseTour(!state.tourPaused),
          },
          icon(state.tourPaused ? 'play' : 'pause'),
        ),
        h('button', { class: 'p3-btn', title: 'Next', onclick: () => tourGo(T.i + 1) }, icon('chevronRight')),
        h(
          'button',
          {
            class: 'p3-btn',
            title: 'Open the design of this unit',
            onclick: () => navigate(unitInfo(s.key, state.r).page),
          },
          icon('arrowRight'),
        ),
        h('button', { class: 'p3-btn', title: 'End the tour', onclick: () => stopTour() }, icon('x')),
      ),
      h('div', { class: 'p3-tp' }, h('i', { style: { width: `${((T.i + 1) / T.stops.length) * 100}%` } })),
    );
    tour.classList.add('on');
  }
  function pauseTour(on) {
    if (!state.tour) return;
    state.tourPaused = on;
    if (!on) state.tour.next = performance.now() + 4000;
    renderTour();
  }
  function stopTour() {
    state.tour = null;
    state.tourPaused = false;
    tour.classList.remove('on');
    B.tour.classList.remove('on');
    B.tour.replaceChildren(icon('play'));
    if (state.sel) showInfo(state.sel);
  }

  // ---------------------------------------------------------------- render loop
  const io = new IntersectionObserver(
    (en) => {
      state.visible = en.some((x) => x.isIntersecting);
      if (state.visible) start();
    },
    { threshold: 0.01 },
  );
  io.observe(el);
  let W = 0,
    H = 0;
  const resize = () => {
    const w = el.clientWidth,
      hh = el.clientHeight;
    if (!w || !hh || (w === W && hh === H)) return;
    W = w;
    H = hh;
    renderer.setSize(w, hh, false);
    camera.aspect = w / hh;
    camera.updateProjectionMatrix();
    if (state.focus) state.home = homeView();
    state.dirty = true;
    el.classList.toggle('p3-narrow', w < 760);
    el.classList.toggle('p3-mid', w < 1180);
  };
  new ResizeObserver(resize).observe(el);
  function start() {
    if (state.running || state.lost) return;
    state.running = true;
    state.last = performance.now();
    cancelAnimationFrame(state.raf);
    state.raf = requestAnimationFrame(frame);
  }
  const tmp = new THREE.Vector3();
  function frame() {
    if (!state.running || !el.isConnected || !state.visible) {
      state.running = false;
      return;
    }
    state.raf = requestAnimationFrame(frame);
    const now = performance.now();
    // how long the last drawn frame held things up (on software graphics the screen copy waits for the drawing)
    if (state.drawnAt) {
      const c = now - state.drawnAt;
      if (c < 1000) state.cost = state.cost ? state.cost * 0.7 + c * 0.3 : c;
      state.drawnAt = 0;
    }
    // a report, export or other long job is running: leave the computer to it
    if (document.querySelector('.busy-bg')) return;
    // slow graphics: after a frame, wait twice as long as it held things up before drawing the next one, so the rest
    // of the program (typing, calculations, exports) always gets half the time or more
    if (state.cost > 50 && now - state.lastDraw < 2 * state.cost) return;
    resize();
    if (!W || !H) return;
    if (state.pending) sync();
    if (state.needHome && state.home) {
      if (state.needHome === 'intro') intro();
      else flyHome(1.6);
      state.needHome = '';
    }
    if (now - state.lastLive > 400) {
      state.lastLive = now;
      liveText();
    }
    // nothing moves and nothing changed: keep the picture on screen without drawing it again
    const moving =
      !state.paused ||
      controls.autoRotate ||
      anim.fly ||
      anim.nudge ||
      state.hold ||
      state.tour ||
      Math.abs(state.night - state.nightTarget) > 1e-3 ||
      state.dirty;
    if (!moving && !state.controlsMoving) {
      state.last = now;
      return;
    }
    state.dirty = false;
    const dt = Math.min((now - state.last) / 1000, 0.1);
    // camera moves keep to real time, also when slow graphics draw few frames
    const dtc = Math.min((now - state.last) / 1000, 0.5);
    state.last = now;
    if (!state.paused) state.t += dt;
    const t = state.t;
    // camera flight
    if (anim.fly) {
      const f = anim.fly;
      f.s = Math.min(1, f.s + dtc / f.dur);
      const k = ease(f.s);
      camera.position.lerpVectors(f.p0, f.p1, k);
      if (f.s < 1) {
        const lift = Math.sin(Math.PI * k) * f.p0.distanceTo(f.p1) * 0.12;
        camera.position.y += lift;
      }
      controls.target.lerpVectors(f.t0, f.t1, k);
      if (f.s >= 1) anim.fly = null;
    }
    // view buttons: one smooth step, or keep moving while a button is held down
    if (anim.nudge) {
      const n = anim.nudge,
        s0 = n.s;
      n.s = Math.min(1, n.s + dtc / n.dur);
      const f = ease(n.s) - ease(s0);
      nudge(n.a * f, n.p * f, Math.pow(n.z, f));
      if (n.s >= 1) anim.nudge = null;
    } else if (state.hold) {
      const [a, p, z] = RATE[state.hold];
      nudge(a * dtc, p * dtc, Math.pow(z, dtc));
    }
    // keep the target on the site
    if (state.bounds) {
      const tg = controls.target;
      tg.x = clamp(tg.x, -state.bounds.x, state.bounds.x);
      tg.z = clamp(tg.z, -state.bounds.z, state.bounds.z);
      tg.y = clamp(tg.y, -2, 30);
    }
    state.controlsMoving = controls.update(dt); // still gliding after a drag or zoom
    // day / night
    if (Math.abs(state.night - state.nightTarget) > 1e-3) {
      state.night +=
        Math.sign(state.nightTarget - state.night) *
        Math.min(Math.abs(state.nightTarget - state.night), state.reduced ? 1 : dt / 2.2);
      applyLight(state.night);
    }
    // tour timing
    if (state.tour && !state.tourPaused && !anim.fly && now > state.tour.next) tourGo(state.tour.i + 1);
    // animations
    if (!state.paused) {
      M.tick(t);
      if (state.plant) for (const a of state.plant.anims) a(t, dt);
      for (const c of clouds.children) {
        c.position.x += c.userData.speed * dt;
        if (c.position.x > 1500) c.position.x = -1500;
      }
    }
    const still = state.reduced || state.paused;
    if (marker.visible && state.sel) {
      const b = state.sel.box;
      marker.position.set(
        (b.min.x + b.max.x) / 2,
        b.max.y + 3.2 + (still ? 0 : Math.sin(now / 300) * 0.5),
        (b.min.z + b.max.z) / 2,
      );
      if (!still) marker.rotation.y = now / 600;
    }
    selFrame.material.opacity = still ? 0.9 : 0.75 + Math.sin(now / 250) * 0.25;
    // sky follows the camera
    sky.position.copy(camera.position);
    stars.position.copy(camera.position);
    clouds.position.set(camera.position.x * 0.6, 0, camera.position.z * 0.6);
    // compass
    tmp.copy(controls.target).sub(camera.position);
    needle.style.transform = `rotate(${(-Math.atan2(tmp.x, -tmp.z) * 180) / Math.PI}deg)`;
    renderer.render(scene, camera);
    state.lastDraw = state.drawnAt = now;
    placeLabels(W, H);
    quality();
  }
  function applyLight(k) {
    applySky(k);
    skyU.sunDir.value.copy(sunDirDay).lerp(moonDir, k).normalize();
    const dir = k > 0.5 ? moonDir : sunDirDay;
    sun.position.copy(dir).multiplyScalar(600);
    sun.target.position.set(0, 0, 0);
    sun.intensity = k < 0.5 ? 2.7 * (1 - k * 1.6) : 0.54 + 0.36 * (k - 0.5) * 2;
    sun.color.set(k < 0.35 ? '#fff1dc' : k < 0.6 ? '#ffb27a' : '#9fb6ff');
    hemi.intensity = 0.75 - k * 0.27;
    hemi.color.set(k > 0.5 ? '#7e98d6' : '#d6ebff');
    hemi.groundColor.set(k > 0.5 ? '#2c3b30' : '#5f7d3e');
    scene.environment = k < 0.5 ? envMaps.day : envMaps.night;
    scene.environmentIntensity = k < 0.5 ? 1 - k * 0.8 : 0.6;
    renderer.toneMappingExposure = 0.98 + k * 0.1;
    cloudMat.opacity = 0.9 - k * 0.75;
    cloudMat.color.set(k > 0.5 ? '#5d6b85' : k > 0.25 ? '#ffd2b0' : '#ffffff');
    M.setNight(k);
  }
  function liveText() {
    const bw = state.plant?.backwash;
    const parts = [];
    if (bw?.phase && !state.paused) parts.push(`Filter ${bw.filter}: ${bw.phase}`);
    if (state.tour) parts.push('Guided tour');
    if (state.paused) parts.push('Animation paused');
    live.textContent = parts.join(' · ');
    live.hidden = !parts.length;
  }
  // Settings → Appearance: Motion (reduced → the plant stands still and the camera jumps) and Animation quality
  // (low: standard resolution, no shadows; medium: up to 1.5 × on sharp screens; high: up to 2 ×)
  function applySettings() {
    const red = reducedMotion();
    if (red !== state.reduced) {
      state.reduced = red;
      setPaused(red);
      if (red) {
        setRotate(false);
        anim.fly = null;
      }
    }
    // software graphics: always the low setting (standard resolution, no shadows), so the program stays responsive
    const q = softGL
      ? 'low'
      : ['low', 'medium', 'high'].includes(store.settings?.animQuality)
        ? store.settings.animQuality
        : 'medium';
    if (q !== state.quality) {
      const shadowsBefore = renderer.shadowMap.enabled;
      state.quality = q;
      state.slow = 0;
      pixelRatio = q === 'low' ? 1 : Math.min(window.devicePixelRatio || 1, q === 'high' ? 2 : 1.5);
      state.lowQ = q === 'low' ? 2 : 0;
      renderer.setPixelRatio(pixelRatio);
      W = 0;
      renderer.shadowMap.enabled = q !== 'low';
      if (renderer.shadowMap.enabled !== shadowsBefore)
        scene.traverse((o) => {
          if (o.material) o.material.needsUpdate = true;
        });
    }
  }
  // lower the resolution (and then the shadows) when the computer cannot keep up
  function quality() {
    if (state.cost > 45) state.slow++;
    else if (state.cost < 25) state.slow = Math.max(0, state.slow - 1);
    if (state.slow > 30) {
      state.slow = 0;
      if (pixelRatio > 1) {
        pixelRatio = 1;
        renderer.setPixelRatio(1);
        W = 0;
        resize();
      } else if (state.lowQ === 0) {
        state.lowQ = 1;
        renderer.setPixelRatio(0.75);
        pixelRatio = 0.75;
        W = 0;
        resize();
      } else if (state.lowQ === 1) {
        state.lowQ = 2;
        renderer.shadowMap.enabled = false;
        scene.traverse((o) => {
          if (o.material) o.material.needsUpdate = true;
        });
      }
    }
  }

  applyLight(0);
  setTimeout(() => hint.classList.add('gone'), 15000); // the mouse hint goes after a while, for a clean picture
  setLabels(false); // a clean view to start with; the pin button shows the labels
  setFlow(true);
  // the graphics driver can reset (driver update, sleep, graphics fault): pause, then make again what lived only on the GPU
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    state.running = false;
    cancelAnimationFrame(state.raf);
    state.lost = true;
    msg.hidden = false;
    msg.textContent = LOST;
    labels.style.display = 'none'; // shown again by the next frame
  });
  canvas.addEventListener('webglcontextrestored', () => {
    state.lost = false;
    makeEnv();
    applyLight(state.night);
    update(state.r);
  });
  return { el, update };
}
