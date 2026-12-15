// Live 3D plant model – shared materials and procedural textures (no image files: everything is drawn on canvases,
// so the model works offline and adds nothing to the installer but code).
import * as THREE from 'three';

/** small seeded random generator (mulberry32) – the same design always gives the same trees, gravel, cracks … */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const canvas = (w, h = w) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
function tex(c, { srgb = true, repeat = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
/** tileable speckle: base colour + random dots / blotches (dots near an edge are repeated on the opposite edge) */
function speckle(g, size, palette, count, rMin, rMax, R, alpha = 1, squash = 1) {
  for (let i = 0; i < count; i++) {
    const x = R() * size,
      y = R() * size,
      r = rMin + R() * (rMax - rMin);
    g.fillStyle = palette[Math.floor(R() * palette.length)];
    g.globalAlpha = alpha * (0.35 + 0.65 * R());
    for (const dx of [-size, 0, size])
      for (const dy of [-size, 0, size]) {
        const cx = x + dx,
          cy = y + dy;
        if (cx < -r || cx > size + r || cy < -r || cy > size + r) continue;
        g.beginPath();
        g.ellipse(cx, cy, r, r * squash, 0, 0, Math.PI * 2);
        g.fill();
      }
  }
  g.globalAlpha = 1;
}
function noiseTex(size, base, palette, count, rMin, rMax, seed, blotch = null) {
  const c = canvas(size),
    g = c.getContext('2d'),
    R = rng(seed);
  g.fillStyle = base;
  g.fillRect(0, 0, size, size);
  if (blotch) speckle(g, size, blotch.palette, blotch.count, blotch.r[0], blotch.r[1], R, blotch.alpha);
  speckle(g, size, palette, count, rMin, rMax, R);
  return c;
}

function grassTex(seed, base, light) {
  const c = noiseTex(
    512,
    base,
    light
      ? ['#83b85c', '#97c76c', '#76ad52', '#a6d07a', '#6a9f48']
      : ['#6c9e48', '#80b058', '#5e9040', '#8dbb62', '#557f39'],
    16000,
    0.5,
    1.6,
    seed,
    {
      palette: light ? ['#a8d27c', '#6fa24b', '#b9d98a'] : ['#4f7a35', '#8fbf63', '#6a9a45'],
      count: 70,
      r: [18, 70],
      alpha: 0.16,
    },
  );
  return tex(c);
}
function crackTex() {
  const size = 512,
    c = noiseTex(size, '#a8875a', ['#9c7b50', '#b39468', '#8f6f47'], 9000, 0.6, 1.8, 41),
    g = c.getContext('2d'),
    R = rng(77);
  g.strokeStyle = 'rgba(70,48,28,.75)';
  g.lineCap = 'round';
  for (let i = 0; i < 70; i++) {
    let x = R() * size,
      y = R() * size,
      a = R() * Math.PI * 2;
    g.lineWidth = 0.8 + R() * 1.8;
    g.beginPath();
    g.moveTo(x, y);
    for (let k = 0; k < 7; k++) {
      a += (R() - 0.5) * 1.4;
      x += Math.cos(a) * 14;
      y += Math.sin(a) * 14;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  return tex(c);
}
function roofTileTex() {
  const c = canvas(256),
    g = c.getContext('2d'),
    R = rng(5);
  g.fillStyle = '#b8472c';
  g.fillRect(0, 0, 256, 256);
  const rows = 8,
    rh = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < 8; k++) {
      const x = k * 32 + (r % 2 ? 16 : 0),
        y = r * rh;
      const gr = g.createLinearGradient(0, y, 0, y + rh);
      const base = [196 + R() * 30, 82 + R() * 22, 50 + R() * 14].map(Math.round);
      gr.addColorStop(0, `rgb(${base[0] + 18},${base[1] + 14},${base[2] + 8})`);
      gr.addColorStop(0.75, `rgb(${base})`);
      gr.addColorStop(1, `rgb(${base[0] - 60},${base[1] - 34},${base[2] - 22})`);
      g.fillStyle = gr;
      for (const dx of [-256, 0, 256]) {
        g.beginPath();
        g.roundRect(x + dx + 1, y, 30, rh - 1, [0, 0, 8, 8]);
        g.fill();
      }
    }
  }
  return tex(c);
}
function metalRoofTex() {
  const c = canvas(128),
    g = c.getContext('2d');
  for (let x = 0; x < 128; x += 16) {
    const gr = g.createLinearGradient(x, 0, x + 16, 0);
    gr.addColorStop(0, '#9fb7d6');
    gr.addColorStop(0.45, '#ffffff');
    gr.addColorStop(0.55, '#e3ebf5');
    gr.addColorStop(1, '#8aa3c4');
    g.fillStyle = gr;
    g.fillRect(x, 0, 16, 128);
  }
  return tex(c);
}
function tubeTex() {
  const c = canvas(128),
    g = c.getContext('2d');
  g.fillStyle = '#f4f6f8';
  g.fillRect(0, 0, 128, 128);
  g.strokeStyle = '#9aa7b4';
  g.lineWidth = 2;
  const s = 8,
    hgt = s * Math.sqrt(3);
  for (let row = -1; row < 128 / hgt + 1; row++)
    for (let col = -1; col < 128 / (s * 3) + 1; col++) {
      for (const off of [0, 1]) {
        const cx = col * s * 3 + off * s * 1.5,
          cy = row * hgt + (off * hgt) / 2;
        g.beginPath();
        for (let k = 0; k <= 6; k++) {
          const a = (Math.PI / 3) * k;
          g[k ? 'lineTo' : 'moveTo'](cx + s * Math.cos(a), cy + s * Math.sin(a));
        }
        g.stroke();
      }
    }
  return tex(c);
}
/** tileable water ripples → normal map (sum of sines with integer wave numbers) */
function waterNormalTex(seed = 7) {
  const size = 256,
    R = rng(seed),
    waves = [];
  while (waves.length < 16) {
    const kx = Math.round((R() * 2 - 1) * 7),
      ky = Math.round((R() * 2 - 1) * 7);
    if (kx || ky) waves.push([kx, ky, (0.5 + R()) / Math.hypot(kx, ky), R() * Math.PI * 2]);
  }
  const hgt = new Float32Array(size * size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let s = 0;
      for (const [kx, ky, a, p] of waves) s += a * Math.sin((2 * Math.PI * (kx * x + ky * y)) / size + p);
      hgt[y * size + x] = s;
    }
  const c = canvas(size),
    g = c.getContext('2d'),
    img = g.createImageData(size, size),
    k = 3.2;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const hl = hgt[y * size + ((x - 1 + size) % size)],
        hr = hgt[y * size + ((x + 1) % size)],
        hu = hgt[((y - 1 + size) % size) * size + x],
        hd = hgt[((y + 1) % size) * size + x];
      let nx = (hl - hr) * k,
        ny = (hu - hd) * k,
        nz = 1;
      const l = Math.hypot(nx, ny, nz);
      nx /= l;
      ny /= l;
      nz /= l;
      const i = (y * size + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  return tex(c, { srgb: false });
}
function foamTex() {
  const c = canvas(256),
    g = c.getContext('2d'),
    R = rng(19);
  g.clearRect(0, 0, 256, 256);
  speckle(g, 256, ['#ffffff', '#eef6ff', '#dcefff'], 900, 1.5, 6, R, 0.85, 0.55);
  speckle(g, 256, ['#ffffff'], 300, 4, 12, R, 0.35, 0.4);
  return tex(c);
}
function swirlTex() {
  const c = canvas(256),
    g = c.getContext('2d');
  g.translate(128, 128);
  g.strokeStyle = 'rgba(255,255,255,.85)';
  g.lineCap = 'round';
  for (let arm = 0; arm < 5; arm++) {
    g.beginPath();
    for (let k = 0; k <= 60; k++) {
      const s = k / 60,
        a = arm * ((Math.PI * 2) / 5) + s * 4.2,
        r = 12 + s * 110;
      g[k ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
    }
    g.lineWidth = 7;
    g.stroke();
  }
  return tex(c, { repeat: false });
}
/** flow dash along a pipe (v = along the pipe) – used as an emissive map and scrolled */
function dashTex() {
  const c = canvas(8, 64),
    g = c.getContext('2d');
  g.fillStyle = '#000';
  g.fillRect(0, 0, 8, 64);
  const gr = g.createLinearGradient(0, 4, 0, 30);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.5, '#fff');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 4, 8, 26);
  return tex(c, { srgb: false });
}
/** chevrons pointing along +v – flow arrows painted on the ground over buried pipes */
function chevronTex() {
  const c = canvas(128),
    g = c.getContext('2d');
  g.clearRect(0, 0, 128, 128);
  g.fillStyle = '#fff';
  g.beginPath();
  g.moveTo(20, 96);
  g.lineTo(64, 52);
  g.lineTo(108, 96);
  g.lineTo(108, 70);
  g.lineTo(64, 26);
  g.lineTo(20, 70);
  g.closePath();
  g.fill();
  return tex(c);
}
function dotTex(inner = 'rgba(255,255,255,1)', mid = 'rgba(255,255,255,.55)') {
  const c = canvas(64),
    g = c.getContext('2d'),
    gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, inner);
  gr.addColorStop(0.35, mid);
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  return tex(c, { repeat: false });
}
/** soft glowing rounded-rectangle frame for the selection footprint */
function frameTex() {
  const c = canvas(256),
    g = c.getContext('2d');
  for (let i = 0; i < 18; i++) {
    g.strokeStyle = `rgba(255,255,255,${(0.08 + (i === 9 ? 0.9 : (0.05 * (9 - Math.abs(9 - i))) / 9)).toFixed(3)})`;
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(10 + i * 2, 10 + i * 2, 236 - i * 4, 236 - i * 4, 26);
    g.stroke();
  }
  const gr = g.createRadialGradient(128, 128, 20, 128, 128, 140);
  gr.addColorStop(0, 'rgba(255,255,255,.18)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
  return tex(c, { repeat: false });
}

/** colour of water by stage – keys used by the model: raw, coag, floc, settled, filtered, treated, wash, sludge */
export const PIPE_COLORS = {
  raw: '#a5713f',
  settled: '#2fa79b',
  filtered: '#2a7fe0',
  treated: '#1d5fd1',
  alum: '#f08a24',
  lime: '#cfcac0',
  chlorine: '#d8c81c',
  sludge: '#6e4b2a',
  wash: '#b58552',
  air: '#9fb3c8',
};

export function createMaterials() {
  const T = {
    grass: grassTex(3, '#6f9f49', false),
    grassSite: grassTex(9, '#7cb055', true),
    asphalt: tex(noiseTex(256, '#50555d', ['#5b6068', '#454a52', '#666b73', '#3d4249'], 9000, 0.4, 1.2, 11)),
    concrete: tex(
      noiseTex(256, '#d3d6d9', ['#c8ccd0', '#dddfe2', '#bfc4c9', '#cfd2d6', '#d8d4cc'], 2600, 0.6, 2.6, 13, {
        palette: ['#c4c9cf', '#e2e2df', '#cdc8bf'],
        count: 46,
        r: [10, 40],
        alpha: 0.3,
      }),
    ),
    sand: tex(noiseTex(256, '#e8d29d', ['#dcc18a', '#f2dfb0', '#cfb37c', '#e2cb92'], 12000, 0.5, 1.3, 17)),
    gravel: tex(noiseTex(256, '#a59885', ['#8f826f', '#bcae98', '#7b6f5f', '#c9bca6', '#9a8d79'], 2400, 1.6, 4.6, 23)),
    sludgeWet: tex(noiseTex(256, '#5b452d', ['#4d3a25', '#6a5236', '#3f2f1e'], 5000, 0.8, 2.6, 29)),
    sludgeDry: crackTex(),
    roofTile: roofTileTex(),
    roofMetal: metalRoofTex(),
    tubes: tubeTex(),
    waterA: waterNormalTex(7),
    foam: foamTex(),
    swirl: swirlTex(),
    dash: dashTex(),
    chevron: chevronTex(),
    dot: dotTex(),
    glow: dotTex('rgba(255,236,190,1)', 'rgba(255,214,140,.45)'),
    frame: frameTex(),
  };
  T.waterB = T.waterA.clone();
  T.waterB.repeat.set(0.55, 0.55);
  T.waterB.needsUpdate = true;
  T.foam2 = T.foam.clone();
  T.foam2.needsUpdate = true;
  T.roofTile.repeat.set(1, 1);
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const DS = THREE.DoubleSide;
  const M = {
    T,
    ground: std({ map: T.grass, roughness: 0.96 }),
    groundSite: std({ map: T.grassSite, roughness: 0.94 }),
    berm: std({ map: T.grassSite, roughness: 0.95, side: DS }),
    concrete: std({ map: T.concrete, roughness: 0.82 }),
    coping: std({ map: T.concrete, color: '#f1f2f3', roughness: 0.7 }),
    inner: std({ color: '#7f9fb6', roughness: 0.9 }),
    paving: std({
      map: T.concrete,
      color: '#c3c8ce',
      roughness: 0.95,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    }),
    asphalt: std({
      map: T.asphalt,
      roughness: 0.88,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4,
    }),
    marking: std({
      color: '#f4f2e8',
      roughness: 0.6,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -6,
    }),
    rail: std({ color: '#f2b705', metalness: 0.3, roughness: 0.45 }),
    steel: std({ color: '#9aa6b2', metalness: 0.65, roughness: 0.35 }),
    steelDark: std({ color: '#4a5563', metalness: 0.5, roughness: 0.5 }),
    bridge: std({ color: '#f59f1b', metalness: 0.25, roughness: 0.45 }),
    motor: std({ color: '#1f66c2', metalness: 0.45, roughness: 0.38 }),
    pump: std({ color: '#d63b3b', metalness: 0.35, roughness: 0.42 }),
    white: std({ color: '#f7f9fb', metalness: 0.15, roughness: 0.4 }),
    baffle: std({ color: '#6f8497', roughness: 0.75 }),
    timber: std({ color: '#8b6440', roughness: 0.8 }),
    launder: std({ color: '#dbe3ea', metalness: 0.35, roughness: 0.4 }),
    sand: std({ map: T.sand, roughness: 1 }),
    anth: std({ color: '#33363d', roughness: 0.75 }),
    gravel: std({ map: T.gravel, roughness: 1 }),
    gravelC: std({ map: T.gravel, color: '#8c7f6c', roughness: 1 }),
    gravelF: std({ map: T.gravel, color: '#d8cfbd', roughness: 1 }),
    sludgeDry: std({ map: T.sludgeDry, roughness: 1 }),
    sludgeWet: std({ map: T.sludgeWet, roughness: 0.32, metalness: 0.05 }),
    tubes: std({ map: T.tubes, roughness: 0.65 }),
    roofTile: std({ map: T.roofTile, roughness: 0.78, side: DS }),
    roofBlue: std({ map: T.roofMetal, color: '#3a7bd0', metalness: 0.35, roughness: 0.42, side: DS }),
    roofGrey: std({ map: T.roofMetal, color: '#9aa4ae', metalness: 0.35, roughness: 0.45, side: DS }),
    roofSlab: std({ map: T.concrete, color: '#e7eaed', roughness: 0.85 }),
    flatRoof: std({ map: T.concrete, color: '#cfd6dd', roughness: 0.9 }),
    ridge: std({ color: '#7a2e1c', roughness: 0.7 }),
    plinth: std({ color: '#6d7480', roughness: 0.85 }),
    glass: std({
      color: '#5f9fd6',
      metalness: 0.55,
      roughness: 0.1,
      emissive: '#ffd27a',
      emissiveIntensity: 0,
      envMapIntensity: 1.6,
    }),
    door: std({ color: '#6b4a32', roughness: 0.6 }),
    trunk: std({ color: '#8a6a4a', roughness: 0.92 }),
    palm: std({ color: '#ffffff', roughness: 0.8, side: DS }),
    leaf: std({ color: '#ffffff', roughness: 0.85, flatShading: true }),
    soil: std({ color: '#8f7152', roughness: 1 }),
    bank: std({ map: T.gravel, color: '#b99d78', roughness: 1, side: DS }),
    hill: std({ color: '#6f9b52', roughness: 1, flatShading: true }),
    fence: std({ color: '#2e7a4c', metalness: 0.35, roughness: 0.5 }),
    lampHead: std({ color: '#e9eef3', emissive: '#ffe3a3', emissiveIntensity: 0, roughness: 0.4 }),
    tyre: std({ color: '#22252a', roughness: 0.8 }),
    black: std({ color: '#262a30', roughness: 0.6 }),
    cylinder: std({ color: '#f2c811', metalness: 0.3, roughness: 0.4 }),
    water: new THREE.MeshPhysicalMaterial({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.3,
      metalness: 0,
      transparent: true,
      opacity: 0.92,
      normalMap: T.waterA,
      normalScale: new THREE.Vector2(0.3, 0.3),
      clearcoat: 0.35,
      clearcoatRoughness: 0.1,
      clearcoatNormalMap: T.waterB,
      clearcoatNormalScale: new THREE.Vector2(0.5, 0.5),
      envMapIntensity: 0.65,
    }),
    foam: std({
      map: T.foam,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
      roughness: 0.55,
      side: DS,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    float: std({
      map: T.foam2,
      color: '#f3efe6',
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      roughness: 0.7,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    swirl: new THREE.MeshBasicMaterial({
      map: T.swirl,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    pipe: {},
    strip: {},
    walls: {},
  };
  for (const [k, c] of Object.entries(PIPE_COLORS)) {
    M.pipe[k] = std({
      color: c,
      metalness: 0.35,
      roughness: 0.4,
      emissive: c,
      emissiveMap: T.dash,
      emissiveIntensity: 0.55,
    });
    M.strip[k] = new THREE.MeshBasicMaterial({
      map: T.chevron,
      color: c,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -8,
    });
  }
  /** plaster colour of a building (cached) */
  M.wall = (color) => M.walls[color] || (M.walls[color] = std({ map: T.concrete, color, roughness: 0.85 }));
  /** process particles: each one has its own size (aSize × size) and opacity (aAlpha) – flocs grow, settle and fade */
  M.flowParticles = new THREE.PointsMaterial({
    size: 0.9,
    map: T.dot,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    sizeAttenuation: true,
  });
  M.flowParticles.onBeforeCompile = (sh) => {
    sh.vertexShader =
      'attribute float aSize;\nattribute float aAlpha;\nvarying float vAlpha;\n' +
      sh.vertexShader.replace('gl_PointSize = size;', 'gl_PointSize = size * aSize;\n\tvAlpha = aAlpha;');
    sh.fragmentShader =
      'varying float vAlpha;\n' +
      sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n\tdiffuseColor.a *= vAlpha;');
  };
  M.bubbles = new THREE.PointsMaterial({
    size: 0.45,
    map: T.dot,
    color: '#ffffff',
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
  });
  M.lampGlow = new THREE.PointsMaterial({
    size: 9,
    map: T.glow,
    color: '#ffd896',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  M.stars = new THREE.PointsMaterial({
    size: 2.2,
    sizeAttenuation: false,
    map: T.dot,
    color: '#ffffff',
    transparent: true,
    opacity: 0,
    depthWrite: false,
    fog: false,
  });

  // a light breeze: palm fronds and tree crowns sway (instanced trees only; trunks stand still)
  const wind = { value: 0 };
  const sway = (amp, freq, reach) => (sh) => {
    sh.uniforms.uWind = wind;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uWind;').replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  float ph = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.23;
  float k = ${amp.toFixed(3)} * ${reach};
  transformed.x += sin(uWind * ${freq.toFixed(2)} + ph) * k;
  transformed.z += cos(uWind * ${(freq * 0.83).toFixed(2)} + ph * 1.3) * k * 0.7;
#endif`,
    );
  };
  M.palm.onBeforeCompile = sway(0.06, 1.6, 'length(position.xz)'); // frond tips move most
  M.leaf.onBeforeCompile = sway(0.035, 1.1, '(position.y + 1.0)'); // the top of the crown moves most

  let night = 0,
    flowOn = true;
  /** called every frame: ripples, flowing dashes and foam */
  M.tick = (t) => {
    T.waterA.offset.set(t * 0.011, t * 0.006);
    T.waterB.offset.set(-t * 0.006, t * 0.012);
    T.dash.offset.y = -t * 0.55;
    T.chevron.offset.y = -t * 0.45;
    T.foam.offset.set(t * 0.03, -t * 0.25);
    T.foam2.offset.set(t * 0.01, t * 0.004);
    wind.value = t;
  };
  const pipeGlow = () => {
    for (const m of Object.values(M.pipe)) m.emissiveIntensity = flowOn ? 0.5 + night * 0.9 : night * 0.15;
  };
  /** 0 = day … 1 = night: windows and lamps light up, flow dashes glow */
  M.setNight = (k) => {
    night = k;
    M.glass.emissiveIntensity = k * 1.25;
    M.glass.color.set(k > 0.5 ? '#c9a868' : '#5f9fd6');
    M.lampHead.emissiveIntensity = k * 3;
    M.lampGlow.opacity = k * 0.9;
    M.stars.opacity = Math.max(0, k * 1.2 - 0.2);
    M.flowParticles.blending = k > 0.5 ? THREE.AdditiveBlending : THREE.NormalBlending;
    M.water.roughness = 0.3 + k * 0.25;
    M.water.clearcoat = 0.35 * (1 - k * 0.6);
    pipeGlow();
  };
  M.setFlow = (on) => {
    flowOn = on;
    pipeGlow();
  };
  /** X-ray: roofs and walls of covered structures become see-through */
  M.xray = [M.roofTile, M.roofBlue, M.roofGrey, M.roofSlab, M.flatRoof, M.ridge, M.glass, M.berm];
  M.setXray = (on) => {
    for (const m of [...M.xray, ...Object.values(M.walls)]) {
      m.transparent = on;
      m.opacity = on ? 0.14 : 1;
      m.depthWrite = !on;
      m.needsUpdate = true;
    }
  };
  return M;
}
