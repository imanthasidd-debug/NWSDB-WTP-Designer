// Live 3D plant model – geometry built from the design results.
// The site layout (r.layout) places every structure; the unit designs give what is inside: number of streams,
// tanks, filters, baffles, passes and pumps; water levels come from the hydraulic profile.  Plan coordinates are used
// throughout: x east, z south (= layout y), y up, metres; the whole plant is centred on the origin at the end.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng } from './materials.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const num = (v, d = 0) => (Number.isFinite(+v) && +v > 0 ? +v : d);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const lerp = (a, b, t) => a + (b - a) * t;

// ------------------------------------------------------------------ spec: the numbers the model is built from
/** compact description of the plant; when it does not change the model is not rebuilt */
export function specOf(r) {
  const lay = r?.layout;
  if (!lay?.items?.length) return null;
  const GL = r.hyd?.GL ?? 0;
  const hyd = {};
  for (const u of r.hyd?.units || [])
    if (Number.isFinite(u.top))
      hyd[u.key] = {
        top: +(u.top - GL).toFixed(2),
        wl: +((Number.isFinite(u.wl) ? u.wl : u.top - 0.5) - GL).toFixed(2),
      };
  const has = r.process?.has || {};
  const fl = r.floc && r.floc.enabled !== false && has.floc !== false ? r.floc : null;
  const sd = r.sed?.enabled ? r.sed : null;
  const fi = r.filt || null;
  const st = r.storage || null;
  return {
    W: lay.siteW,
    H: lay.siteH,
    road: lay.inputs?.road || 6,
    setback: lay.inputs?.setback || 10,
    items: lay.items.map((b) => ({
      key: b.key,
      label: b.label,
      kind: b.kind,
      x: b.x,
      y: b.y,
      w: b.w,
      h: b.h,
      n: b.n || 0,
      trains: b.trains || 0,
      D: b.D || 0,
      circ: !!b.circ,
    })),
    hyd,
    intake: {
      type: r.intake?.type || 'riverWell',
      Dw: clamp(num(r.intake?.Dw, 8), 4, 16),
      dn: num(r.intake?.pumps?.dn, 500),
    },
    aer:
      has.aeration && r.aeration && r.aeration.enabled !== false
        ? { type: r.aeration.type, L: num(r.aeration.L, 3), H: num(r.aeration.totalH, 2) }
        : null,
    rm:
      has.rapidmix && r.rapidmix && r.rapidmix.enabled !== false
        ? { type: r.rapidmix.type, Lj: num(r.rapidmix.Lj, 5), B: num(r.rapidmix.B, 3) }
        : null,
    floc: fl
      ? {
          type: fl.type,
          nT: fl.nT || r.demand?.nTrains || 1,
          stages: (fl.stages || []).map((s) => ({
            L: num(s.L, 10),
            n: Math.round(num(s.nInt ?? s.nb, 10)),
            gap: num(s.gap, 1),
            G: num(s.Gt ?? s.Ga, 30),
          })),
        }
      : null,
    sed: sd ? { type: sd.type, N: sd.N || 1, D: num(sd.D, 15), nL: sd.nL || 3, Ll: num(sd.Llaund, 0) } : null,
    filt: fi ? { type: fi.type, N: fi.N || 2, beds: fi.beds || 1, nTr: clamp(fi.nTr || 3, 1, 8) } : null,
    ct: r.dis?.footprint ? { np: clamp(r.dis.nPasses || 5, 2, 16) } : null,
    dis: r.dis ? r.dis.key : null,
    cwr: st ? { comp: st.inputs?.cwrCompartments || 2 } : null,
    twpPumps: st?.pumps ? st.pumps.nDuty + st.pumps.nStandby : 3,
    mainDn: num(st?.pumps?.dn, 500),
    coag: !!(r.coag && has.coag !== false),
    lime: !!((r.stab?.apply && r.stab.lime > 0) || r.coag?.limeDose > 0),
    postLime: !!(r.stab?.apply && r.stab.lime > 0),
    nTanks: clamp(r.coag?.inputs?.nTanks || 2, 1, 4),
  };
}

// ------------------------------------------------------------------ geometry helpers (world-scaled UVs)
function scaleUV(g, su, sv) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv);
  return g;
}
function boxGeo(w, h, d, S = 4) {
  const g = new THREE.BoxGeometry(w, h, d),
    uv = g.attributes.uv;
  const dims = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ]; // +x −x +y −y +z −z
  for (let f = 0; f < 6; f++)
    for (let i = 0; i < 4; i++) {
      const k = f * 4 + i;
      uv.setXY(k, (uv.getX(k) * dims[f][0]) / S, (uv.getY(k) * dims[f][1]) / S);
    }
  return g;
}
function polyGeo(pts, S = 4) {
  if (pts.length < 3) return null;
  const v = pts.map((p) => V(...p));
  const n = new THREE.Vector3().crossVectors(v[1].clone().sub(v[0]), v[2].clone().sub(v[0]));
  if (n.lengthSq() < 1e-12) return null;
  n.normalize();
  const u = v[1].clone().sub(v[0]).normalize(),
    w = new THREE.Vector3().crossVectors(n, u);
  const pos = [],
    nor = [],
    uv = [],
    idx = [];
  for (const p of v) {
    pos.push(p.x, p.y, p.z);
    nor.push(n.x, n.y, n.z);
    const d = p.clone().sub(v[0]);
    uv.push(d.dot(u) / S, d.dot(w) / S);
  }
  for (let i = 1; i < v.length - 1; i++) idx.push(0, i, i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}
function flipGeo(g) {
  const idx = g.index.array;
  for (let i = 0; i < idx.length; i += 3) {
    const t = idx[i];
    idx[i] = idx[i + 2];
    idx[i + 2] = t;
  }
  const n = g.attributes.normal;
  for (let i = 0; i < n.count; i++) n.setXYZ(i, -n.getX(i), -n.getY(i), -n.getZ(i));
  return g;
}
/** horizontal quad with world UVs (x/S, −z/S) */
function hplaneGeo(x0, z0, x1, z1, y, S = 4) {
  const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0);
  g.rotateX(-Math.PI / 2);
  g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
  const p = g.attributes.position,
    uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / S, -p.getZ(i) / S);
  return g;
}

/** collects geometry per material and merges it into one mesh per material (few draw calls) */
class Batch {
  constructor() {
    this.m = new Map();
  }
  add(mat, g) {
    let a = this.m.get(mat);
    if (!a) this.m.set(mat, (a = []));
    a.push(g);
    return g;
  }
  box(x0, y0, z0, x1, y1, z1, mat, S = 4) {
    const w = Math.abs(x1 - x0),
      h = Math.abs(y1 - y0),
      d = Math.abs(z1 - z0);
    if (w < 1e-3 || h < 1e-3 || d < 1e-3) return;
    const g = boxGeo(w, h, d, S);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    this.add(mat, g);
  }
  cyl(cx, cz, y0, y1, r, mat, seg = 20, rTop = r, S = 4) {
    const h = y1 - y0;
    if (h <= 1e-3) return;
    const g = new THREE.CylinderGeometry(rTop, r, h, seg);
    scaleUV(g, (2 * Math.PI * r) / S, h / S);
    g.translate(cx, (y0 + y1) / 2, cz);
    this.add(mat, g);
  }
  /** cylinder between two points (pipes, rails, motors); v of the UVs runs from a to b in units of `dash` metres */
  rod(a, b, r, mat, seg = 8, open = true, dash = 3) {
    const dir = new THREE.Vector3().subVectors(b, a),
      len = dir.length();
    if (len < 1e-3) return;
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, open);
    scaleUV(g, 1, len / dash);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, dir.normalize()));
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    this.add(mat, g);
  }
  sphere(x, y, z, r, mat, seg = 10) {
    const g = new THREE.SphereGeometry(r, seg, Math.max(4, (seg / 2) | 0));
    g.translate(x, y, z);
    this.add(mat, g);
  }
  poly(pts, mat, S = 4) {
    const g = polyGeo(pts, S);
    if (g) this.add(mat, g);
  }
  hplane(x0, z0, x1, z1, y, mat, S = 4) {
    if (x1 - x0 > 1e-3 && z1 - z0 > 1e-3) this.add(mat, hplaneGeo(x0, z0, x1, z1, y, S));
  }
  ring(cx, cz, r, t, y0, y1, mat, seg = 48) {
    const h = y1 - y0;
    if (h <= 1e-3) return;
    const o = new THREE.CylinderGeometry(r, r, h, seg, 1, true);
    scaleUV(o, (2 * Math.PI * r) / 4, h / 4);
    o.translate(cx, y0 + h / 2, cz);
    this.add(mat, o);
    const i = flipGeo(new THREE.CylinderGeometry(r - t, r - t, h, seg, 1, true));
    scaleUV(i, (2 * Math.PI * r) / 4, h / 4);
    i.translate(cx, y0 + h / 2, cz);
    this.add(mat, i);
    const top = new THREE.RingGeometry(r - t, r, seg, 1);
    top.rotateX(-Math.PI / 2);
    top.translate(cx, y1, cz);
    this.add(mat, top);
  }
  disc(cx, cz, r, y, mat, seg = 40) {
    const g = new THREE.CircleGeometry(r, seg);
    g.rotateX(-Math.PI / 2);
    g.translate(cx, y, cz);
    this.add(mat, g);
  }
  build(parent, { cast = true, receive = true } = {}) {
    for (const [mat, list] of this.m) {
      const g = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (list.length > 1) list.forEach((x) => x.dispose());
      if (!g) continue;
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = cast && !mat.transparent;
      mesh.receiveShadow = receive;
      parent.add(mesh);
    }
    this.m.clear();
    return parent;
  }
}

/** offset of an axis-parallel polyline in plan ([x, z] points) by d to the left of the direction of travel */
function offsetPath(pts, d) {
  const lines = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i],
      [bx, bz] = pts[i + 1];
    if (Math.abs(bz - az) < Math.abs(bx - ax)) lines.push({ h: true, v: az - Math.sign(bx - ax) * d });
    else lines.push({ h: false, v: ax + Math.sign(bz - az) * d });
  }
  const out = [];
  const first = lines[0],
    last = lines[lines.length - 1];
  out.push(first.h ? [pts[0][0], first.v] : [first.v, pts[0][1]]);
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1],
      b = lines[i];
    if (a.h === b.h) out.push(a.h ? [pts[i][0], a.v] : [a.v, pts[i][1]]);
    else out.push(a.h ? [b.v, a.v] : [a.v, b.v]);
  }
  const e = pts[pts.length - 1];
  out.push(last.h ? [e[0], last.v] : [last.v, e[1]]);
  return out;
}
const lPath = (ax, az, bx, bz, xm = (ax + bx) / 2) =>
  Math.abs(az - bz) < 0.3
    ? [
        [ax, az],
        [bx, bz],
      ]
    : [
        [ax, az],
        [xm, az],
        [xm, bz],
        [bx, bz],
      ];

const FLOW_COLORS = {
  raw: '#f0b46a',
  coag: '#f5c47e',
  settled: '#7fe8d8',
  filtered: '#9ad2ff',
  treated: '#c4e6ff',
  wash: '#e8b47a',
  sludge: '#b98049',
};

const DOSE_COLORS = { alum: '#ffd36e', lime: '#f6f6ef', chlorine: '#c8ff70' };
const RING_GEO = new THREE.RingGeometry(0.74, 1, 32).rotateX(-Math.PI / 2);
const FLOC_A = new THREE.Color('#ead09a'),
  FLOC_B = new THREE.Color('#5e3a1b'),
  SETTLE_COL = '#7a4f26';
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------ the plant
class Plant {
  constructor(spec, M, colors) {
    this.s = spec;
    this.M = M;
    this.colors = colors;
    this.root = new THREE.Group();
    this.root.name = 'plant';
    this.root.position.set(-spec.W / 2, 0, -spec.H / 2);
    this.units = [];
    this.anims = [];
    this.waters = [];
    this.flows = [];
    this.ownMats = []; // materials made for this model only (disposed with it)
    this.lamps = [];
    this.item = Object.fromEntries(spec.items.map((b) => [b.key, b]));
    this.R = rng(1234 + Math.round(spec.W * 7 + spec.H * 13));
    this.pipes = new Batch();
    this.strips = {};
    this.ports = {};
    this.blocked = []; // plan rectangles where no tree may stand
  }
  group(name) {
    const g = new THREE.Group();
    g.name = name;
    this.root.add(g);
    return g;
  }
  hy(k, minTop) {
    const u = this.s.hyd[k];
    const top = Math.max(minTop, u ? u.top : minTop + 0.5);
    return { top, wl: clamp(u ? u.wl : top - 0.5, 0.4, top - 0.25) };
  }
  /** pickable unit: plan box [x0, y0, z0, x1, y1, z1] */
  unit(key, label, kind, b, extra = {}) {
    const o = this.root.position;
    const box = new THREE.Box3(V(b[0] + o.x, b[1], b[2] + o.z), V(b[3] + o.x, b[4], b[5] + o.z));
    this.units.push({
      key,
      label,
      kind,
      box,
      anchor: V((b[0] + b[3]) / 2 + o.x, b[4] + 1.2, (b[2] + b[5]) / 2 + o.z),
      ...extra,
    });
  }
  // ---- water, foam, flow
  water(x0, z0, x1, z1, y, from, to = from, axis = 'x', seg = 6, parent = this.root) {
    const w = x1 - x0,
      d = z1 - z0;
    if (w < 0.05 || d < 0.05) return null;
    const g = new THREE.PlaneGeometry(w, d, axis === 'x' ? seg : 1, axis === 'z' ? seg : 1);
    g.rotateX(-Math.PI / 2);
    g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
    const p = g.attributes.position,
      uv = g.attributes.uv,
      t = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      uv.setXY(i, p.getX(i) / 7, p.getZ(i) / 7);
      t[i] = axis === 'x' ? (p.getX(i) - x0) / w : (p.getZ(i) - z0) / d;
    }
    return this.addWater(g, from, to, t, parent);
  }
  waterDisc(cx, cz, r, y, from, to = from, parent = this.root) {
    const g = new THREE.CircleGeometry(r, 40);
    g.rotateX(-Math.PI / 2);
    g.translate(cx, y, cz);
    const p = g.attributes.position,
      uv = g.attributes.uv,
      t = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      uv.setXY(i, p.getX(i) / 7, p.getZ(i) / 7);
      t[i] = Math.hypot(p.getX(i) - cx, p.getZ(i) - cz) / r;
    }
    return this.addWater(g, from, to, t, parent);
  }
  addWater(g, from, to, t, parent) {
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3));
    const m = new THREE.Mesh(g, this.M.water);
    m.receiveShadow = true;
    m.userData.water = { from, to, t };
    parent.add(m);
    this.waters.push(m);
    return m;
  }
  sheet(parent, mat, pts, uvs) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs.flat(), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = 2;
    parent.add(m);
    return m;
  }
  /** white water on a horizontal surface, streaming towards +x */
  foamH(parent, x0, z0, x1, z1, y, mat = this.M.foam) {
    const u = (z) => z / 3,
      v = (x) => x / 3;
    return this.sheet(
      parent,
      mat,
      [
        [x0, y, z0],
        [x0, y, z1],
        [x1, y, z1],
        [x1, y, z0],
      ],
      [
        [u(z0), v(x0)],
        [u(z1), v(x0)],
        [u(z1), v(x1)],
        [u(z0), v(x1)],
      ],
    );
  }
  /** white water falling over an edge at x */
  foamV(parent, x, z0, z1, y0, y1) {
    return this.sheet(
      parent,
      this.M.foam,
      [
        [x, y0, z0],
        [x, y0, z1],
        [x, y1, z1],
        [x, y1, z0],
      ],
      [
        [z0 / 3, -y0 / 3],
        [z1 / 3, -y0 / 3],
        [z1 / 3, -y1 / 3],
        [z0 / 3, -y1 / 3],
      ],
    );
  }
  /** particles moving along pts; look: 'floc' (grow and darken), 'settle' (fade as they sink), else plain dots;
   *  band: spread over this half-width (m) across the path */
  flow(pts, key, { speed = 1, spacing = 2.5, look = '', band = 0 } = {}) {
    if (pts.length > 1) this.flows.push({ pts: pts.map((p) => V(...p)), key, speed, spacing, look, band });
  }
  // ---- structural helpers
  tank(B, x0, z0, x1, z1, top, { t = 0.3, rail = true, floor = 0 } = {}) {
    const M = this.M;
    B.box(x0, 0, z0, x1, top, z0 + t, M.concrete);
    B.box(x0, 0, z1 - t, x1, top, z1, M.concrete);
    B.box(x0, 0, z0 + t, x0 + t, top, z1 - t, M.concrete);
    B.box(x1 - t, 0, z0 + t, x1, top, z1 - t, M.concrete);
    B.box(x0 + t, 0, z0 + t, x1 - t, floor + 0.06, z1 - t, M.inner);
    const ct = top + 0.07;
    B.box(x0, top, z0, x1, ct, z0 + t, M.coping);
    B.box(x0, top, z1 - t, x1, ct, z1, M.coping);
    B.box(x0, top, z0 + t, x0 + t, ct, z1 - t, M.coping);
    B.box(x1 - t, top, z0 + t, x1, ct, z1 - t, M.coping);
    if (rail)
      this.rails(
        B,
        [
          [x0 + 0.1, z0 + 0.1],
          [x1 - 0.1, z0 + 0.1],
          [x1 - 0.1, z1 - 0.1],
          [x0 + 0.1, z1 - 0.1],
        ],
        ct,
        true,
      );
  }
  rails(B, pts, y, closed = false) {
    const M = this.M,
      n = pts.length,
      segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const [ax, az] = pts[i],
        [bx, bz] = pts[(i + 1) % n],
        L = Math.hypot(bx - ax, bz - az);
      if (L < 0.3) continue;
      const k = Math.max(1, Math.round(L / 2.4));
      for (let j = 0; j < k; j++) {
        const f = j / k,
          px = ax + (bx - ax) * f,
          pz = az + (bz - az) * f;
        B.box(px - 0.03, y, pz - 0.03, px + 0.03, y + 1.05, pz + 0.03, M.rail);
      }
      for (const dy of [0.55, 1.05]) {
        if (Math.abs(bz - az) < 1e-6)
          B.box(Math.min(ax, bx), y + dy - 0.025, az - 0.025, Math.max(ax, bx), y + dy + 0.025, az + 0.025, M.rail);
        else if (Math.abs(bx - ax) < 1e-6)
          B.box(ax - 0.025, y + dy - 0.025, Math.min(az, bz), ax + 0.025, y + dy + 0.025, Math.max(az, bz), M.rail);
        else B.rod(V(ax, y + dy, az), V(bx, y + dy, bz), 0.025, M.rail, 5, false);
      }
    }
    if (!closed) {
      const [lx, lz] = pts[n - 1];
      B.box(lx - 0.03, y, lz - 0.03, lx + 0.03, y + 1.05, lz + 0.03, M.rail);
    }
  }
  circleRails(B, cx, cz, r, y) {
    const n = Math.max(12, Math.round((2 * Math.PI * r) / 2.4));
    this.rails(
      B,
      Array.from({ length: n }, (_, i) => [
        cx + r * Math.cos((2 * Math.PI * i) / n),
        cz + r * Math.sin((2 * Math.PI * i) / n),
      ]),
      y,
      true,
    );
  }
  ladder(B, x, z, top) {
    const M = this.M;
    B.box(x - 0.25, 0, z, x - 0.21, top + 1, z + 0.06, M.steel);
    B.box(x + 0.21, 0, z, x + 0.25, top + 1, z + 0.06, M.steel);
    for (let y = 0.3; y < top; y += 0.3) B.box(x - 0.21, y, z + 0.02, x + 0.21, y + 0.03, z + 0.05, M.steel);
  }
  /** building with walls, plinth, windows, door and gable / hip / flat roof (door: n | s | e | w) */
  building(B, x0, z0, x1, z1, hw, o = {}) {
    const M = this.M,
      wall = o.wall || M.wall('#efe8da'),
      roofMat = o.roofMat || M.roofTile,
      roof = o.roof || 'gable';
    const w = x1 - x0,
      d = z1 - z0;
    B.box(x0, 0, z0, x1, hw, z1, wall);
    B.box(x0 - 0.06, 0, z0 - 0.06, x1 + 0.06, 0.45, z1 + 0.06, M.plinth);
    const door = o.door === undefined ? 'n' : o.door,
      dw = o.doorW || 1.6;
    const dc = door === 'n' || door === 's' ? (x0 + x1) / 2 : (z0 + z1) / 2;
    const storeys = o.storeys || 1,
      wy0 = o.winY ?? 0.95,
      st = (hw - wy0) / storeys,
      wh = Math.min(1.35, st - 0.75);
    if (o.windows !== false && wh > 0.35) {
      for (let s = 0; s < storeys; s++) {
        const sy = wy0 + s * st;
        const row = (face, a0, a1) => {
          const L = a1 - a0,
            n = Math.floor((L - 0.8) / 3.1);
          for (let i = 0; i < n; i++) {
            const c = a0 + (L * (i + 0.5)) / n;
            if (s === 0 && face === door && Math.abs(c - dc) < dw / 2 + 0.9) continue;
            if (face === 'n') B.box(c - 0.65, sy, z0 - 0.05, c + 0.65, sy + wh, z0 + 0.02, M.glass);
            else if (face === 's') B.box(c - 0.65, sy, z1 - 0.02, c + 0.65, sy + wh, z1 + 0.05, M.glass);
            else if (face === 'w') B.box(x0 - 0.05, sy, c - 0.65, x0 + 0.02, sy + wh, c + 0.65, M.glass);
            else B.box(x1 - 0.02, sy, c - 0.65, x1 + 0.05, sy + wh, c + 0.65, M.glass);
          }
        };
        row('n', x0, x1);
        row('s', x0, x1);
        if (d > 5) {
          row('w', z0, z1);
          row('e', z0, z1);
        }
      }
    }
    if (door) {
      const dh = Math.min(2.4, hw - 0.4);
      if (door === 'n') {
        B.box(dc - dw / 2, 0, z0 - 0.06, dc + dw / 2, dh, z0 + 0.02, o.doorMat || M.door);
        B.box(dc - dw / 2 - 0.6, dh + 0.25, z0 - 1.2, dc + dw / 2 + 0.6, dh + 0.4, z0, M.coping);
      } else if (door === 's') {
        B.box(dc - dw / 2, 0, z1 - 0.02, dc + dw / 2, dh, z1 + 0.06, o.doorMat || M.door);
        B.box(dc - dw / 2 - 0.6, dh + 0.25, z1, dc + dw / 2 + 0.6, dh + 0.4, z1 + 1.2, M.coping);
      } else if (door === 'w') B.box(x0 - 0.06, 0, dc - dw / 2, x0 + 0.02, dh, dc + dw / 2, o.doorMat || M.door);
      else B.box(x1 - 0.02, 0, dc - dw / 2, x1 + 0.06, dh, dc + dw / 2, o.doorMat || M.door);
    }
    if (o.band) B.box(x0 - 0.04, o.band, z0 - 0.04, x1 + 0.04, o.band + 0.35, z1 + 0.04, o.bandMat || M.motor);
    const ov = 0.45,
      rise = Math.min(2.4, Math.min(w, d) * 0.3),
      e = hw - 0.1;
    if (roof === 'flat') {
      B.box(x0 - 0.12, hw, z0 - 0.12, x1 + 0.12, hw + 0.2, z1 + 0.12, M.flatRoof);
      B.box(x0 - 0.12, hw + 0.2, z0 - 0.12, x1 + 0.12, hw + 0.8, z0 + 0.05, wall);
      B.box(x0 - 0.12, hw + 0.2, z1 - 0.05, x1 + 0.12, hw + 0.8, z1 + 0.12, wall);
      B.box(x0 - 0.12, hw + 0.2, z0 + 0.05, x0 + 0.05, hw + 0.8, z1 - 0.05, wall);
      B.box(x1 - 0.05, hw + 0.2, z0 + 0.05, x1 + 0.12, hw + 0.8, z1 - 0.05, wall);
      return hw + 0.8;
    }
    const yr = hw + rise;
    if (roof === 'hip') {
      if (w >= d) {
        const zc = (z0 + z1) / 2,
          r0 = Math.min(x0 + d / 2, (x0 + x1) / 2),
          r1 = Math.max(x1 - d / 2, (x0 + x1) / 2);
        B.poly(
          [
            [x0 - ov, e, z0 - ov],
            [x1 + ov, e, z0 - ov],
            [r1, yr, zc],
            [r0, yr, zc],
          ],
          roofMat,
        );
        B.poly(
          [
            [x1 + ov, e, z1 + ov],
            [x0 - ov, e, z1 + ov],
            [r0, yr, zc],
            [r1, yr, zc],
          ],
          roofMat,
        );
        B.poly(
          [
            [x0 - ov, e, z1 + ov],
            [x0 - ov, e, z0 - ov],
            [r0, yr, zc],
          ],
          roofMat,
        );
        B.poly(
          [
            [x1 + ov, e, z0 - ov],
            [x1 + ov, e, z1 + ov],
            [r1, yr, zc],
          ],
          roofMat,
        );
        if (r1 - r0 > 0.1) B.box(r0, yr - 0.06, zc - 0.12, r1, yr + 0.08, zc + 0.12, M.ridge);
      } else {
        const xc = (x0 + x1) / 2,
          r0 = Math.min(z0 + w / 2, (z0 + z1) / 2),
          r1 = Math.max(z1 - w / 2, (z0 + z1) / 2);
        B.poly(
          [
            [x0 - ov, e, z1 + ov],
            [x0 - ov, e, z0 - ov],
            [xc, yr, r0],
            [xc, yr, r1],
          ],
          roofMat,
        );
        B.poly(
          [
            [x1 + ov, e, z0 - ov],
            [x1 + ov, e, z1 + ov],
            [xc, yr, r1],
            [xc, yr, r0],
          ],
          roofMat,
        );
        B.poly(
          [
            [x0 - ov, e, z0 - ov],
            [x1 + ov, e, z0 - ov],
            [xc, yr, r0],
          ],
          roofMat,
        );
        B.poly(
          [
            [x1 + ov, e, z1 + ov],
            [x0 - ov, e, z1 + ov],
            [xc, yr, r1],
          ],
          roofMat,
        );
        if (r1 - r0 > 0.1) B.box(xc - 0.12, yr - 0.06, r0, xc + 0.12, yr + 0.08, r1, M.ridge);
      }
      return yr;
    }
    if (w >= d) {
      const zc = (z0 + z1) / 2;
      B.poly(
        [
          [x0 - ov, e, z0 - ov],
          [x1 + ov, e, z0 - ov],
          [x1 + ov, yr, zc],
          [x0 - ov, yr, zc],
        ],
        roofMat,
      );
      B.poly(
        [
          [x0 - ov, e, z1 + ov],
          [x0 - ov, yr, zc],
          [x1 + ov, yr, zc],
          [x1 + ov, e, z1 + ov],
        ],
        roofMat,
      );
      B.poly(
        [
          [x0, hw, z0],
          [x0, hw, z1],
          [x0, yr - 0.05, zc],
        ],
        wall,
      );
      B.poly(
        [
          [x1, hw, z1],
          [x1, hw, z0],
          [x1, yr - 0.05, zc],
        ],
        wall,
      );
      B.box(x0 - ov, yr - 0.08, zc - 0.14, x1 + ov, yr + 0.1, zc + 0.14, M.ridge);
    } else {
      const xc = (x0 + x1) / 2;
      B.poly(
        [
          [x0 - ov, e, z1 + ov],
          [x0 - ov, e, z0 - ov],
          [xc, yr, z0 - ov],
          [xc, yr, z1 + ov],
        ],
        roofMat,
      );
      B.poly(
        [
          [x1 + ov, e, z0 - ov],
          [x1 + ov, e, z1 + ov],
          [xc, yr, z1 + ov],
          [xc, yr, z0 - ov],
        ],
        roofMat,
      );
      B.poly(
        [
          [x1, hw, z0],
          [x0, hw, z0],
          [xc, yr - 0.05, z0],
        ],
        wall,
      );
      B.poly(
        [
          [x0, hw, z1],
          [x1, hw, z1],
          [xc, yr - 0.05, z1],
        ],
        wall,
      );
      B.box(xc - 0.14, yr - 0.08, z0 - ov, xc + 0.14, yr + 0.1, z1 + ov, M.ridge);
    }
    return yr;
  }
  pipe(pts, key, r = 0.2, { supports = true, B = this.pipes } = {}) {
    const M = this.M,
      mat = M.pipe[key] || M.pipe.treated,
      P = pts.map((p) => V(...p));
    for (let i = 0; i < P.length - 1; i++) {
      B.rod(P[i], P[i + 1], r, mat, 10);
      const a = P[i],
        b = P[i + 1];
      if (supports && Math.abs(a.y - b.y) < 0.05 && a.y < 2.5 && a.y > r + 0.1) {
        const L = a.distanceTo(b),
          n = Math.floor(L / 6);
        for (let k = 1; k <= n; k++) {
          const p = a.clone().lerp(b, k / (n + 1));
          B.box(p.x - 0.28, 0, p.z - 0.28, p.x + 0.28, p.y - r, p.z + 0.28, M.concrete);
        }
      }
    }
    for (let i = 1; i < P.length - 1; i++) B.sphere(P[i].x, P[i].y, P[i].z, r * 1.08, mat, 10);
  }
  /** flow arrows on the ground over a buried pipe */
  strip(pts, key, width = 0.9) {
    const s = this.strips[key] || (this.strips[key] = { pos: [], uv: [], idx: [] });
    let L = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i],
        [bx, bz] = pts[i + 1],
        len = Math.hypot(bx - ax, bz - az);
      if (len < 0.1) continue;
      const nx = ((-(bz - az) / len) * width) / 2,
        nz = (((bx - ax) / len) * width) / 2,
        b0 = s.pos.length / 3,
        y = 0.07;
      s.pos.push(ax + nx, y, az + nz, ax - nx, y, az - nz, bx - nx, y, bz - nz, bx + nx, y, bz + nz);
      s.uv.push(0, L / 1.6, 1, L / 1.6, 1, (L + len) / 1.6, 0, (L + len) / 1.6);
      s.idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3);
      L += len;
    }
  }

  // ================================================================ build
  build() {
    this.site();
    this.source();
    for (const b of this.s.items) {
      const fn = this['u_' + b.key];
      try {
        if (fn) fn.call(this, b);
        else this.u_generic(b);
      } catch (e) {
        console.error('3D unit failed', b.key, e);
      }
    }
    for (const step of [
      () => this.connections(),
      () => this.chemicals(),
      () => this.buried(),
      () => this.offsite(),
      () => this.trees(),
    ]) {
      try {
        step();
      } catch (e) {
        console.error('3D part failed', e);
      }
    }
    this.pipes.build(this.group('pipes'));
    this.finishStrips();
    this.finishFlows();
    this.finishLamps();
    return this;
  }

  // ---------------------------------------------------------------- site: ground, roads, fence, lamps
  roads() {
    const s = this.s,
      R = s.road,
      it = s.items;
    const proc = it.filter((b) => b.kind === 'process' || b.key === 'twp'),
      bld = it.filter((b) => b.kind === 'building' && b.key !== 'twp'),
      slg = it.filter((b) => b.kind === 'sludge');
    const bottom = (l) => Math.max(...l.map((b) => b.y + b.h)),
      topOf = (l) => Math.min(...l.map((b) => b.y));
    const out = { R };
    if (proc.length && bld.length) out.zA = (bottom(proc) + topOf(bld)) / 2;
    if (bld.length && slg.length) out.zB = (bottom(bld) + topOf(slg)) / 2;
    if (out.zA === undefined) out.zA = proc.length ? bottom(proc) + R : s.H / 2;
    out.xa = s.setback / 2;
    out.xb = s.W - s.setback / 2;
    // gate on the south boundary below the guard house, else at the east end
    const guard = this.item.guard;
    let gx = guard ? guard.x + guard.w / 2 : out.xb;
    if (slg.some((b) => gx > b.x - R && gx < b.x + b.w + R)) gx = out.xb;
    out.gx = gx;
    return (this.rd = out);
  }
  site() {
    const s = this.s,
      M = this.M,
      W = s.W,
      H = s.H,
      g = this.group('site'),
      B = new Batch(),
      F = new Batch();
    const rd = this.roads(),
      R = rd.R,
      EXT = 1700;
    const riv = (this.river =
      this.s.intake.type === 'wells'
        ? null
        : this.s.intake.type === 'tower'
          ? { bankE: -14, waterE: -21, waterW: -240, bankW: -248, y: -1.4, lake: true }
          : { bankE: -12, waterE: -19, waterW: -46, bankW: -53, y: -1.3 });
    // ground (around the river), site lawn, aprons
    if (riv) {
      F.hplane(riv.bankE, -EXT, W + EXT, H + EXT, 0, M.ground, 30);
      F.hplane(-EXT, -EXT, riv.bankW, H + EXT, 0, M.ground, 30);
      F.poly(
        [
          [riv.bankE, 0, H + EXT],
          [riv.bankE, 0, -EXT],
          [riv.waterE, riv.y - 0.3, -EXT],
          [riv.waterE, riv.y - 0.3, H + EXT],
        ],
        M.bank,
        6,
      );
      F.poly(
        [
          [riv.bankW, 0, -EXT],
          [riv.bankW, 0, H + EXT],
          [riv.waterW, riv.y - 0.3, H + EXT],
          [riv.waterW, riv.y - 0.3, -EXT],
        ],
        M.bank,
        6,
      );
      F.hplane(riv.waterW, -EXT, riv.waterE, H + EXT, riv.y - 1.4, M.soil, 10);
      this.water(riv.waterW - 0.5, -EXT, riv.waterE + 0.5, H + EXT, riv.y, 'raw', 'raw', 'x', 1, g);
      const xc = (riv.waterW + riv.waterE) / 2,
        hw = (riv.waterE - riv.waterW) / 2;
      for (const f of [-0.55, 0, 0.5])
        this.flow(
          [
            [xc + f * hw, riv.y + 0.05, -260],
            [xc + f * hw, riv.y + 0.05, H + 260],
          ],
          'raw',
          { speed: 1.6 + f * 0.3, spacing: 9 },
        );
      this.blocked.push([riv.bankW - 2, -EXT, riv.bankE + 1.5, H + EXT]);
    } else F.hplane(-EXT, -EXT, W + EXT, H + EXT, 0, M.ground, 30);
    F.hplane(0, 0, W, H, 0.012, M.groundSite, 24);
    for (const b of s.items)
      if (b.kind !== 'building' || b.key === 'twp')
        F.hplane(b.x - 1.2, b.y - 1.2, b.x + b.w + 1.2, b.y + b.h + 1.2, 0.03, M.paving, 4);
    // roads
    const road = (x0, z0, x1, z1) => {
      F.hplane(Math.min(x0, x1), Math.min(z0, z1), Math.max(x0, x1), Math.max(z0, z1), 0.05, M.asphalt, 8);
      this.blocked.push([
        Math.min(x0, x1) - 1.5,
        Math.min(z0, z1) - 1.5,
        Math.max(x0, x1) + 1.5,
        Math.max(z0, z1) + 1.5,
      ]);
    };
    const zEnd = rd.zB ?? rd.zA;
    road(rd.xa - R / 2, rd.zA - R / 2, rd.xb + R / 2, rd.zA + R / 2);
    if (rd.zB !== undefined) road(rd.xa - R / 2, rd.zB - R / 2, rd.xb + R / 2, rd.zB + R / 2);
    road(rd.xa - R / 2, rd.zA, rd.xa + R / 2, zEnd);
    road(rd.xb - R / 2, rd.zA, rd.xb + R / 2, zEnd);
    road(rd.gx - R / 2, zEnd, rd.gx + R / 2, H + 9);
    const pub = H + 12;
    road(riv ? riv.bankE : -EXT, pub - 3.5, W + EXT, pub + 3.5);
    if (riv) {
      road(-EXT, pub - 3.5, riv.bankW, pub + 3.5);
      // road bridge over the river
      B.box(riv.bankW - 1, -0.2, pub - 4, riv.bankE + 1, 0.45, pub + 4, M.concrete);
      B.box(riv.bankW - 1, 0.45, pub - 4, riv.bankE + 1, 1.25, pub - 3.6, M.coping);
      B.box(riv.bankW - 1, 0.45, pub + 3.6, riv.bankE + 1, 1.25, pub + 4, M.coping);
      for (const f of [0.33, 0.66]) {
        const px = lerp(riv.waterW, riv.waterE, f);
        B.box(px - 0.6, riv.y - 1.5, pub - 3.5, px + 0.6, -0.2, pub + 3.5, M.concrete);
      }
      F.hplane(riv.bankW - 1, pub - 3.5, riv.bankE + 1, pub + 3.5, 0.47, M.asphalt, 8);
    }
    // centre-line dashes
    const dashes = (x0, x1, z) => {
      for (let x = x0; x < x1 - 2; x += 7) F.hplane(x, z - 0.08, x + 3, z + 0.08, 0.065, M.marking, 4);
    };
    dashes(rd.xa + R, rd.xb - R, rd.zA);
    if (rd.zB !== undefined) dashes(rd.xa + R, rd.xb - R, rd.zB);
    dashes(riv ? riv.bankE + 2 : -300, W + 300, pub);
    // fence with gate on the south side
    const post = (x, z) => B.box(x - 0.05, 0, z - 0.05, x + 0.05, 2.1, z + 0.05, M.fence);
    const run = (x0, z0, x1, z1) => {
      const L = Math.hypot(x1 - x0, z1 - z0),
        n = Math.max(1, Math.round(L / 3));
      for (let i = 0; i <= n; i++) post(lerp(x0, x1, i / n), lerp(z0, z1, i / n));
      for (const y of [0.7, 1.35, 2.0])
        B.box(
          Math.min(x0, x1) - 0.015,
          y,
          Math.min(z0, z1) - 0.015,
          Math.max(x0, x1) + 0.015,
          y + 0.03,
          Math.max(z0, z1) + 0.015,
          M.fence,
        );
    };
    const g0 = rd.gx - 4.5,
      g1 = rd.gx + 4.5;
    run(0, 0, W, 0);
    run(0, 0, 0, H);
    run(W, 0, W, H);
    run(0, H, g0, H);
    run(g1, H, W, H);
    for (const x of [g0, g1]) B.box(x - 0.35, 0, H - 0.35, x + 0.35, 2.6, H + 0.35, M.coping);
    B.box(g0 - 3.6, 0.1, H + 0.4, g0 - 0.4, 1.9, H + 0.48, M.steelDark);
    // street lamps along the internal roads
    const lampRow = (z, side) => {
      for (let x = rd.xa + 8; x < rd.xb - 4; x += 24) this.lamp(B, x, z + side * (R / 2 + 0.7), -side);
    };
    lampRow(rd.zA, 1);
    if (rd.zB !== undefined) lampRow(rd.zB, -1);
    F.build(g, { cast: false });
    B.build(g);
  }
  lamp(B, x, z, dir) {
    const M = this.M;
    B.cyl(x, z, 0, 7, 0.09, M.steel, 8, 0.07);
    B.box(x - 0.05, 6.88, Math.min(z, z + dir * 1.5), x + 0.05, 6.98, Math.max(z, z + dir * 1.5), M.steel);
    B.box(x - 0.28, 6.72, z + dir * 1.25 - 0.32, x + 0.28, 6.9, z + dir * 1.25 + 0.32, M.lampHead);
    this.lamps.push([x, 6.6, z + dir * 1.25]);
  }

  // ---------------------------------------------------------------- raw water source and intake
  source() {
    const s = this.s,
      M = this.M,
      g = this.group('intake'),
      B = new Batch(),
      riv = this.river;
    const inlet = this.item.inlet,
      zc = inlet ? inlet.y + inlet.h / 2 : s.H / 2;
    const inTop = this.hy('inlet', 3).top;
    const r = clamp(s.intake.dn / 2000, 0.2, 0.5);
    const inX = inlet ? inlet.x : 10;
    const toInlet = (x, y) => [
      [x, y, zc],
      [inX - 0.7, y, zc],
      [inX - 0.7, inTop + 0.6, zc],
      [inX + 0.9, inTop + 0.6, zc],
      [inX + 0.9, inTop - 0.4, zc],
    ];
    if (!riv) {
      // tube wells
      const xs = -26;
      for (const dz of [-24, 0, 24]) {
        const z = zc + dz;
        B.box(xs - 1.5, 0, z - 1.5, xs + 1.5, 0.3, z + 1.5, M.concrete);
        this.building(B, xs - 1.1, z - 1.1, xs + 1.1, z + 1.1, 2.3, {
          wall: M.wall('#e8eef4'),
          roof: 'hip',
          door: 'e',
          doorW: 0.9,
          windows: false,
        });
        this.pipe(
          [
            [xs + 1.2, 0.6, z],
            [xs + 4, 0.6, z],
            [xs + 4, 0.6, zc],
          ],
          'raw',
          0.16,
        );
      }
      this.pipe(toInlet(xs + 4, 0.6), 'raw', r);
      B.build(g);
      this.unit('intake', 'Tube wells & borehole pumps', 'source', [xs - 2, 0, zc - 26, xs + 2, 3.5, zc + 26]);
      this.blocked.push([xs - 6, zc - 30, inX, zc + 30]);
      return;
    }
    const deck = 4.5,
      R0 = s.intake.Dw / 2;
    if (riv.lake || s.intake.type === 'tower') {
      // tower in the reservoir with an access bridge
      const tx = riv.waterE - 32,
        rt = 3.2;
      B.cyl(tx, zc, riv.y - 1.6, deck + 4, rt, M.concrete, 28);
      B.cyl(tx, zc, deck + 4, deck + 4.3, rt + 0.6, M.coping, 28);
      // lift the pump room onto the tower top
      const room = new Batch();
      this.building(room, tx - 2.2, zc - 2.2, tx + 2.2, zc + 2.2, 2.6, {
        wall: M.wall('#e6eef6'),
        roof: 'hip',
        roofMat: M.roofBlue,
        door: 'e',
        doorW: 1,
        windows: false,
      });
      const rg = new THREE.Group();
      rg.position.y = deck + 4.3;
      room.build(rg);
      g.add(rg);
      B.box(tx + rt, deck + 3.6, zc - 1, riv.bankE + 2, deck + 4.1, zc + 1, M.concrete);
      this.rails(
        B,
        [
          [tx + rt, zc - 0.9],
          [riv.bankE + 2, zc - 0.9],
        ],
        deck + 4.1,
      );
      this.rails(
        B,
        [
          [tx + rt, zc + 0.9],
          [riv.bankE + 2, zc + 0.9],
        ],
        deck + 4.1,
      );
      for (let x = tx + 12; x < riv.waterE; x += 12)
        B.box(x - 0.4, riv.y - 1.5, zc - 0.6, x + 0.4, deck + 3.6, zc + 0.6, M.concrete);
      B.box(riv.bankE + 1, 0, zc - 1.6, riv.bankE + 4, deck + 4.1, zc + 1.6, M.concrete);
      this.pipe(
        [
          [tx + rt, deck + 3.3, zc + 1.3],
          [riv.bankE + 4.5, deck + 3.3, zc + 1.3],
          [riv.bankE + 4.5, 0.7, zc + 1.3],
          [riv.bankE + 8, 0.7, zc + 1.3],
          [riv.bankE + 8, 0.7, zc],
          ...toInlet(riv.bankE + 8, 0.7).slice(1),
        ],
        'raw',
        r,
      );
      B.build(g);
      this.unit('intake', 'Reservoir intake tower & raw-water pumps', 'source', [
        tx - rt,
        riv.y,
        zc - rt,
        tx + rt,
        deck + 8,
        zc + rt,
      ]);
      return;
    }
    // river-bank intake well with footbridge
    const wx = riv.waterE - R0 + 1.5;
    B.ring(wx, zc, R0, 0.5, riv.y - 1.6, deck, M.concrete, 40);
    B.disc(wx, zc, R0 - 0.5, deck - 0.02, M.concrete, 40);
    B.cyl(wx, zc, deck, deck + 0.25, R0 + 0.4, M.coping, 40);
    const rs = R0 * 0.62;
    const room = new Batch();
    this.building(room, wx - rs, zc - rs, wx + rs, zc + rs, 3.2, {
      wall: M.wall('#e6eef6'),
      roof: 'hip',
      roofMat: M.roofBlue,
      door: 'e',
      doorW: 1.2,
    });
    const rg = new THREE.Group();
    rg.position.y = deck + 0.25;
    room.build(rg);
    g.add(rg);
    // trash rack on the river side
    for (let a = -0.9; a <= 0.9; a += 0.15) {
      const x = wx + (R0 + 0.05) * Math.cos(Math.PI + a),
        z = zc + (R0 + 0.05) * Math.sin(Math.PI + a);
      B.box(x - 0.04, riv.y - 0.8, z - 0.04, x + 0.04, riv.y + 1.4, z + 0.04, M.steelDark);
    }
    B.box(wx + R0 - 0.2, deck - 0.4, zc - 1, riv.bankE + 3, deck - 0.05, zc + 1, M.concrete);
    this.rails(
      B,
      [
        [wx + R0, zc - 0.9],
        [riv.bankE + 3, zc - 0.9],
      ],
      deck - 0.05,
    );
    this.rails(
      B,
      [
        [wx + R0, zc + 0.9],
        [riv.bankE + 3, zc + 0.9],
      ],
      deck - 0.05,
    );
    B.box(riv.bankE, 0, zc - 1.8, riv.bankE + 3.5, deck - 0.05, zc + 1.8, M.concrete);
    this.ladder(B, riv.bankE + 3.8, zc + 1.8, deck - 0.4);
    if (s.intake.type === 'weir') {
      const zw = zc + 28;
      B.box(riv.waterW - 1, riv.y - 1.6, zw - 1.2, riv.waterE + 1, riv.y + 0.45, zw + 1.2, M.concrete);
      this.foamH(g, riv.waterW, zw + 1.2, riv.waterE, zw + 6, riv.y + 0.05);
    }
    this.pipe(
      [
        [wx + R0 * 0.4, deck - 0.6, zc + 1.4],
        [riv.bankE + 4, deck - 0.6, zc + 1.4],
        [riv.bankE + 4, 0.7, zc + 1.4],
        [riv.bankE + 7, 0.7, zc + 1.4],
        [riv.bankE + 7, 0.7, zc],
        ...toInlet(riv.bankE + 7, 0.7).slice(1),
      ],
      'raw',
      r,
    );
    B.build(g);
    this.unit(
      'intake',
      s.intake.type === 'weir' ? 'Weir intake & raw-water pumps' : 'Intake well & raw-water pumps',
      'source',
      [wx - R0, riv.y, zc - R0, wx + R0, deck + 4.5, zc + R0],
    );
  }

  // ---------------------------------------------------------------- inlet works / aerator
  u_inlet(b) {
    const M = this.M,
      g = this.group('inlet'),
      B = new Batch();
    const x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h;
    const { top, wl } = this.hy('inlet', 3);
    let outY = wl;
    const aer = this.s.aer;
    if (aer && aer.type === 'tray') {
      const xs = x0 + 2.5;
      this.tank(B, x0, z0, xs, z1, top, { floor: top - 1.6 });
      this.water(x0 + 0.3, z0 + 0.3, xs - 0.3, z1 - 0.3, wl, 'raw', 'raw', 'x', 2, g);
      this.tank(B, xs, z0, x1, z1, 1.2, { rail: false });
      this.water(xs + 0.3, z0 + 0.3, x1 - 0.3, z1 - 0.3, 0.9, 'raw', 'raw', 'x', 2, g);
      const nT = 4,
        ty0 = 1.9,
        dy = Math.max(0.5, (top - 0.8 - ty0) / (nT - 1));
      for (const [px, pz] of [
        [xs + 0.5, z0 + 0.5],
        [x1 - 0.5, z0 + 0.5],
        [xs + 0.5, z1 - 0.5],
        [x1 - 0.5, z1 - 0.5],
      ])
        B.box(px - 0.15, 0, pz - 0.15, px + 0.15, ty0 + dy * (nT - 1) + 0.2, pz + 0.15, M.concrete);
      for (let i = 0; i < nT; i++)
        B.box(xs + 0.6, ty0 + i * dy, z0 + 0.6, x1 - 0.6, ty0 + i * dy + 0.18, z1 - 0.6, M.gravel);
      this.rain(g, xs + 0.7, z0 + 0.7, x1 - 0.7, z1 - 0.7, ty0 + dy * (nT - 1), 0.95, 180, -1);
      outY = 0.9;
    } else if (aer) {
      const xs = x0 + 2.5,
        L = clamp(aer.L || 3, 1.5, b.w - 3.5),
        xe = xs + L,
        drop = clamp(aer.H || 2, 0.8, top - 1.2);
      this.tank(B, x0, z0, xs, z1, top, { floor: top - 1.6 });
      this.water(x0 + 0.3, z0 + 0.3, xs - 0.3, z1 - 0.3, wl, 'raw', 'raw', 'x', 2, g);
      const nS = clamp(Math.round(drop / 0.4), 3, 8),
        sl = L / nS,
        sh = drop / nS;
      for (let i = 0; i < nS; i++) {
        const sx0 = xs + i * sl,
          y = top - 0.3 - (i + 1) * sh;
        B.box(sx0, 0, z0 + 0.3, sx0 + sl, y, z1 - 0.3, M.concrete);
        this.foamH(g, sx0, z0 + 0.35, sx0 + sl, z1 - 0.35, y + 0.04);
        this.foamV(g, sx0 + 0.01, z0 + 0.35, z1 - 0.35, y + sh + 0.04, y + 0.02);
      }
      B.box(xs, 0, z0, xe, top, z0 + 0.3, M.concrete);
      B.box(xs, 0, z1 - 0.3, xe, top, z1, M.concrete);
      const yc = top - 0.3 - drop;
      this.tank(B, xe, z0, x1, z1, Math.max(1, yc + 0.35), { rail: false });
      this.water(xe + 0.3, z0 + 0.3, x1 - 0.3, z1 - 0.3, yc - 0.05, 'raw', 'raw', 'x', 2, g);
      outY = yc - 0.05;
    } else {
      this.tank(B, x0, z0, x1, z1, top, { floor: top - 2 });
      this.water(x0 + 0.3, z0 + 0.3, x1 - 0.3, z1 - 0.3, wl, 'raw', 'raw', 'x', 2, g);
      const xb = x0 + b.w * 0.58;
      B.box(xb, top - 2, z0 + 0.3, xb + 0.2, wl - 0.12, z1 - 0.3, M.concrete);
      this.foamH(g, xb + 0.2, z0 + 0.35, xb + 1.4, z1 - 0.35, wl + 0.02);
      this.ladder(B, x0 + b.w * 0.25, z1, top);
    }
    B.build(g);
    this.ports.inlet = { out: { x: x1, y: outY, z: (z0 + z1) / 2 }, top };
    this.unit('inlet', aer ? 'Inlet & aerator' : 'Inlet works', 'process', [x0, 0, z0, x1, top + 1.1, z1]);
  }

  // ---------------------------------------------------------------- rapid mixing and flocculation
  u_floc(b) {
    const s = this.s,
      f = s.floc,
      M = this.M,
      g = this.group('floc'),
      B = new Batch();
    const x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.3;
    const { top, wl } = this.hy('floc', 2.5);
    const mech = s.rm?.type === 'mechanical';
    const rmLen = clamp(s.rm ? (mech ? s.rm.B + 1 : s.rm.Lj + 2) : 7, 3, b.w * 0.4),
      xa = x0 + rmLen;
    this.tank(B, x0, z0, x1, z1, top);
    B.box(xa - 0.15, 0, z0 + t, xa + 0.15, top, z1 - t, M.concrete);
    const nT = Math.max(1, f?.nT || b.trains || 1),
      tw = (b.h - 0.3) / nT - 0.3,
      trains = [];
    for (let k = 0; k < nT; k++) {
      const za = z0 + 0.3 + k * (tw + 0.3);
      trains.push([za, za + tw]);
      if (k) B.box(mech ? x0 + t : xa + 0.15, 0, za - 0.3, x1 - t, top, za, M.concrete);
    }
    this.rapidMix(B, g, x0 + t, z0 + t, xa - 0.15, z1 - t, top, wl + 0.25, trains, mech);
    for (const [za, zb] of trains) this.flocTrain(B, g, xa + 0.15, za, x1 - t, zb, top, wl, f);
    B.build(g);
    this.ports.floc = { in: { x: x0, y: wl + 0.25, z: (z0 + z1) / 2 }, out: { x: x1, y: wl, z: (z0 + z1) / 2 }, top };
    this.unit('floc', 'Rapid mixing & flocculation', 'process', [x0, 0, z0, x1, top + 1.3, z1]);
  }
  rapidMix(B, g, xa0, za0, xa1, za1, top, wl, trains, mech) {
    const M = this.M,
      len = xa1 - xa0;
    if (mech) {
      for (const [za, zb] of trains) {
        const cx = (xa0 + xa1) / 2,
          cz = (za + zb) / 2,
          side = Math.min(len, zb - za);
        this.water(xa0, za, xa1, zb, wl, 'coag', 'coag', 'x', 2, g);
        const disc = new THREE.Mesh(new THREE.CircleGeometry(side * 0.42, 32).rotateX(-Math.PI / 2), M.swirl);
        disc.position.set(cx, wl + 0.03, cz);
        disc.renderOrder = 2;
        g.add(disc);
        this.anims.push((tt) => {
          disc.rotation.y = -tt * 2.6;
        });
        B.box(cx - 0.35, top + 0.07, za - 0.25, cx + 0.35, top + 0.3, zb + 0.25, M.steel);
        B.cyl(cx, cz, top + 0.3, top + 1.05, 0.42, M.motor, 16);
        B.cyl(cx, cz, top + 1.05, top + 1.3, 0.3, M.steelDark, 12);
        B.cyl(cx, cz, wl - 1.4, top + 0.3, 0.06, M.steel, 6);
      }
      this.ports.dose = [xa0 + len * 0.5, top + 0.4, (trains[0][0] + trains[0][1]) / 2];
      this.ports.doseWL = wl;
    } else {
      const xw = xa0 + len * 0.35;
      this.water(xa0, za0, xw, za1, wl + 0.3, 'raw', 'raw', 'x', 2, g);
      this.water(xw + 0.25, za0, xa1, za1, wl, 'coag', 'coag', 'x', 2, g);
      B.box(xw, 0, za0, xw + 0.25, wl + 0.25, za1, M.concrete);
      this.foamV(g, xw + 0.26, za0 + 0.05, za1 - 0.05, wl + 0.3, wl + 0.01);
      this.foamH(g, xw + 0.25, za0 + 0.05, xw + 0.25 + (xa1 - xw) * 0.75, za1 - 0.05, wl + 0.03);
      B.rod(V(xw - 0.4, top + 0.25, za0), V(xw - 0.4, top + 0.25, za1), 0.08, M.pipe.alum, 8);
      this.ports.dose = [xw - 0.4, top + 0.25, (za0 + za1) / 2];
      this.ports.doseWL = wl + 0.3;
      this.ports.doseBar = [za0 + 0.5, za1 - 0.5];
    }
  }
  flocTrain(B, g, xs, za, xe, zb, top, wl, f) {
    const M = this.M,
      type = f?.type || 'hbaffle';
    const st = f?.stages?.length
      ? f.stages
      : [
          { L: 10, n: 12, gap: 1, G: 50 },
          { L: 10, n: 10, gap: 1, G: 30 },
        ];
    if (type === 'vbaffle') {
      const ns = st.length,
        cw = (zb - za - (ns - 1) * 0.25) / ns,
        path = [];
      for (let i = 0; i < ns; i++) {
        const c0 = za + i * (cw + 0.25),
          c1 = c0 + cw,
          cz = (c0 + c1) / 2;
        if (i) B.box(xs, 0, c0 - 0.25, xe, top, c0, M.concrete);
        const n = clamp(st[i].n || 10, 2, 70),
          sp = (xe - xs) / (n + 1);
        for (let j = 1; j <= n; j++) {
          const x = xs + j * sp;
          if (j % 2) B.box(x - 0.04, 0.45, c0, x + 0.04, top - 0.05, c1, M.baffle);
          else B.box(x - 0.04, 0.05, c0, x + 0.04, wl - 0.35, c1, M.baffle);
        }
        if (i % 2 === 0) path.push([xs + 0.3, cz], [xe - 0.3, cz]);
        else path.push([xe - 0.3, cz], [xs + 0.3, cz]);
      }
      this.water(xs, za, xe, zb, wl, 'coag', 'floc', 'z', 6, g);
      this.flow(
        path.map(([x, z]) => [x, wl + 0.08, z]),
        'coag',
        { speed: 0.9, spacing: 1.8, look: 'floc' },
      );
    } else if (type === 'paddle') {
      const tot = st.reduce((a, s) => a + s.L, 0) || 1;
      let x = xs;
      for (let i = 0; i < st.length; i++) {
        const L = ((xe - xs) * st[i].L) / tot,
          cx = x + L / 2,
          cz = (za + zb) / 2;
        if (i) B.box(x - 0.1, 0, za, x + 0.1, wl - 0.25, zb, M.concrete);
        const rw = clamp(Math.min(wl * 0.42, L * 0.38), 0.4, 2.2);
        const wheel = this.paddleWheel(rw, zb - za - 0.6);
        wheel.position.set(cx, wl * 0.5, cz);
        g.add(wheel);
        const w = 0.35 + 0.5 * (st[i].G / 60);
        this.anims.push((tt) => {
          wheel.rotation.z = -tt * w;
        });
        B.box(cx - 0.45, top + 0.07, zb - 0.2, cx + 0.45, top + 0.7, zb + 0.35, M.motor);
        x += L;
      }
      this.water(xs, za, xe, zb, wl, 'coag', 'floc', 'x', 8, g);
      this.flow(
        [
          [xs + 0.3, wl + 0.08, (za + zb) / 2],
          [xe - 0.3, wl + 0.08, (za + zb) / 2],
        ],
        'coag',
        { speed: 0.5, spacing: 2.2, look: 'floc', band: Math.max(0, (zb - za) / 2 - 0.8) },
      );
    } else {
      const tot = st.reduce((a, s) => a + s.L, 0) || 1;
      let x = xs,
        side = 0,
        prev = (za + zb) / 2;
      const path = [[xs + 0.1, prev]];
      for (let i = 0; i < st.length; i++) {
        const L = ((xe - xs) * st[i].L) / tot,
          n = clamp(st[i].n || 10, 2, 60),
          sp = L / (n + 1),
          gap = clamp(st[i].gap || 1, 0.4, (zb - za) * 0.4);
        for (let j = 1; j <= n; j++) {
          const bx = x + j * sp,
            gz = side % 2 ? za + gap / 2 : zb - gap / 2;
          if (side % 2) B.box(bx - 0.04, 0.05, za + gap, bx + 0.04, top - 0.1, zb, M.baffle);
          else B.box(bx - 0.04, 0.05, za, bx + 0.04, top - 0.1, zb - gap, M.baffle);
          path.push([bx - sp / 2, prev], [bx - sp / 2, gz]);
          prev = gz;
          side++;
        }
        x += L;
      }
      path.push([xe - 0.1, prev]);
      this.water(xs, za, xe, zb, wl, 'coag', 'floc', 'x', 8, g);
      this.flow(
        path.map(([px, pz]) => [px, wl + 0.08, pz]),
        'coag',
        { speed: 0.8, spacing: 1.3, look: 'floc' },
      );
    }
  }
  paddleWheel(r, len) {
    const M = this.M,
      B = new Batch(),
      g = new THREE.Group();
    B.rod(V(0, 0, -len / 2 - 0.3), V(0, 0, len / 2 + 0.3), 0.08, M.steel, 8, false);
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      const bd = boxGeo(0.3, 0.06, len);
      bd.rotateZ(a);
      bd.translate(r * 0.85 * Math.cos(a), r * 0.85 * Math.sin(a), 0);
      B.add(M.timber, bd);
      for (const zz of [-len / 2 + 0.2, 0, len / 2 - 0.2]) {
        const sp = boxGeo(r, 0.07, 0.07);
        sp.translate(r / 2, 0, 0);
        sp.rotateZ(a);
        sp.translate(0, 0, zz);
        B.add(M.steel, sp);
      }
    }
    return B.build(g, { receive: false });
  }

  // ---------------------------------------------------------------- clarification
  u_sed(b) {
    const s = this.s.sed || { type: 'rect', N: b.n || 1, nL: 3 },
      g = this.group('sed'),
      B = new Batch();
    const { top, wl } = this.hy('sed', 2.5);
    if (s.type === 'circ' || b.circ) this.clarifiers(B, g, b, s, top, wl);
    else if (s.type === 'hrf') this.roughing(B, g, b, s, top, wl);
    else this.rectSed(B, g, b, s, top, wl);
    B.build(g);
    this.ports.sed = {
      in: { x: b.x, y: wl + 0.05, z: b.y + b.h / 2 },
      out: { x: b.x + b.w, y: wl - 0.2, z: b.y + b.h / 2 },
      top,
    };
    this.unit('sed', b.label, 'process', [b.x, 0, b.y, b.x + b.w, top + 1.4, b.y + b.h]);
  }
  rectSed(B, g, b, s, top, wl) {
    const M = this.M,
      x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.3,
      N = Math.max(1, s.N || b.n || 1);
    this.tank(B, x0, z0, x1, z1, top);
    const xi = x0 + 1.5,
      xo = x1 - 1.5;
    B.box(xi - 0.15, 0, z0 + t, xi + 0.15, top, z1 - t, M.concrete);
    B.box(xo - 0.15, 0, z0 + t, xo + 0.15, top, z1 - t, M.concrete);
    this.water(x0 + t, z0 + t, xi - 0.15, z1 - t, wl + 0.05, 'coag', 'coag', 'z', 2, g);
    this.water(xo + 0.15, z0 + t, x1 - t, z1 - t, wl - 0.2, 'settled', 'settled', 'z', 2, g);
    const tw = (b.h - 0.3) / N - 0.3,
      len = xo - xi - 0.3;
    for (let k = 0; k < N; k++) {
      const za = z0 + 0.3 + k * (tw + 0.3),
        zb = za + tw,
        zc = (za + zb) / 2;
      if (k) B.box(xi + 0.15, 0, za - 0.3, xo - 0.15, top, za, M.concrete);
      this.water(xi + 0.15, za, xo - 0.15, zb, wl, 'coag', 'settled', 'x', 16, g);
      this.flow(
        [
          [xi + 0.6, wl + 0.08, zc],
          [xo - 0.6, wl + 0.08, zc],
        ],
        'settled',
        s.type === 'daf'
          ? { speed: 0.4, spacing: 3.2 }
          : { speed: 0.45, spacing: 1.8, look: 'settle', band: Math.max(0, tw / 2 - 0.6) },
      );
      if (s.type === 'daf') {
        const fx = xi + 0.15 + len * 0.42;
        this.foamH(g, fx, za + 0.05, xo - 0.2, zb - 0.05, wl + 0.035, M.float);
        const sk = new Batch(),
          sg = new THREE.Group();
        sk.box(-0.2, top + 0.15, za - 0.25, 0.2, top + 0.42, zb + 0.25, M.bridge);
        for (let z = za + 0.4; z < zb - 0.3; z += 0.9)
          sk.box(-0.03, wl - 0.05, z, 0.03, top + 0.15, z + 0.6, M.steelDark);
        sk.build(sg);
        g.add(sg);
        const ph = k * 3;
        this.anims.push((tt) => {
          sg.position.x = fx + 0.5 + (((tt + ph) / 16) % 1) * (xo - fx - 1.2);
        });
        if (k === 0)
          for (const dx of [3, 6.5]) {
            B.cyl(x0 + dx, z0 - 2.6, 0, 4.2, 0.9, M.white, 20);
            B.sphere(x0 + dx, 4.2, z0 - 2.6, 0.9, M.white, 16);
            B.box(x0 + 9, 0, z0 - 3.4, x0 + 11.5, 1.4, z0 - 1.8, M.motor);
          }
      } else {
        const Ll = clamp(s.Ll || len * 0.3, 2, len * (s.type === 'tube' ? 0.75 : 0.45)),
          nL = clamp(s.nL || 3, 1, 8);
        for (let j = 0; j < nL; j++) {
          const lz = za + (tw * (j + 0.5)) / nL;
          B.box(xo - 0.15 - Ll, wl - 0.45, lz - 0.22, xo - 0.15, wl + 0.14, lz + 0.22, M.launder);
        }
        if (s.type === 'tube')
          B.box(xi + 0.15 + len * 0.22, wl - 1.25, za + 0.15, xo - 0.3, wl - 0.1, zb - 0.15, M.tubes);
        else {
          const br = this.bridge(tw, top);
          br.position.z = za;
          g.add(br);
          const xA = xi + 2.2,
            xB = Math.max(xA + 1, xo - 0.15 - Ll - 1.4),
            ph = k * 1.9;
          this.anims.push((tt) => {
            br.position.x = xA + (xB - xA) * (0.5 - 0.5 * Math.cos(tt / 9 + ph));
          });
        }
      }
    }
  }
  bridge(span, top) {
    const M = this.M,
      B = new Batch(),
      g = new THREE.Group();
    B.box(-0.45, top + 0.3, -0.35, 0.45, top + 0.62, span + 0.35, M.bridge);
    B.box(-0.6, top + 0.07, -0.45, 0.6, top + 0.55, 0.15, M.bridge);
    B.box(-0.6, top + 0.07, span - 0.15, 0.6, top + 0.55, span + 0.45, M.bridge);
    B.box(-0.3, top + 0.62, span - 1, 0.3, top + 1.25, span - 0.2, M.motor);
    this.rails(
      B,
      [
        [-0.42, -0.3],
        [-0.42, span + 0.3],
      ],
      top + 0.62,
    );
    this.rails(
      B,
      [
        [0.42, -0.3],
        [0.42, span + 0.3],
      ],
      top + 0.62,
    );
    B.box(-0.04, 0.3, 0.2, 0.04, top + 0.3, span - 0.2, M.steelDark);
    return B.build(g, { receive: false });
  }
  clarifiers(B, g, b, s, top, wl) {
    const M = this.M,
      N = Math.max(1, s.N || b.n || 1),
      D = clamp(s.D || b.D || 15, 4, 60),
      rr = D / 2;
    for (let k = 0; k < N; k++) {
      const cx = b.x + b.w / 2,
        cz = b.y + 1.5 + rr + k * (D + 3);
      B.ring(cx, cz, rr, 0.35, 0, top, M.concrete, 56);
      B.disc(cx, cz, rr - 0.35, 0.06, M.inner, 40);
      this.waterDisc(cx, cz, rr - 0.36, wl, 'coag', 'settled', g);
      B.ring(cx, cz, rr - 0.55, 0.1, wl - 0.45, wl + 0.15, M.launder, 56);
      B.ring(cx, cz, rr - 1.1, 0.1, wl - 0.45, wl + 0.12, M.launder, 56);
      const fw = Math.max(1, D * 0.1);
      B.ring(cx, cz, fw, 0.15, wl - 1.2, top + 0.25, M.concrete, 28);
      this.waterDisc(cx, cz, fw - 0.16, wl + 0.06, 'coag', 'coag', g);
      // flocs spread out from the feed well and settle before they reach the launders
      const spokes = clamp(Math.round(D * 0.9), 8, 28);
      for (let j = 0; j < spokes; j++) {
        const a = ((j + 0.5) / spokes) * Math.PI * 2,
          ca = Math.cos(a),
          sa = Math.sin(a);
        this.flow(
          [
            [cx + ca * (fw + 0.25), wl + 0.08, cz + sa * (fw + 0.25)],
            [cx + ca * (rr - 1.3), wl + 0.08, cz + sa * (rr - 1.3)],
          ],
          'settled',
          { speed: 0.35, spacing: 1.4, look: 'settle' },
        );
      }
      B.cyl(cx, cz, top + 0.25, top + 0.5, Math.min(fw * 0.55, 1.6), M.steel, 24);
      B.cyl(cx, cz, top + 0.5, top + 1.3, 0.55, M.motor, 16);
      this.circleRails(B, cx, cz, rr - 0.12, top);
      const br = new Batch(),
        bg = new THREE.Group();
      br.box(fw + 0.3, top + 0.3, -0.5, rr + 0.25, top + 0.6, 0.5, M.bridge);
      br.box(rr - 0.6, top + 0.07, -0.65, rr + 0.35, top + 0.55, 0.65, M.bridge);
      br.box(rr - 0.45, top + 0.6, -0.35, rr + 0.15, top + 1.15, 0.35, M.motor);
      this.rails(
        br,
        [
          [fw + 0.4, -0.45],
          [rr + 0.2, -0.45],
        ],
        top + 0.6,
      );
      this.rails(
        br,
        [
          [fw + 0.4, 0.45],
          [rr + 0.2, 0.45],
        ],
        top + 0.6,
      );
      br.box(fw, 0.3, -0.04, rr - 0.6, 1.0, 0.04, M.steelDark);
      br.build(bg, { receive: false });
      bg.position.set(cx, 0, cz);
      g.add(bg);
      const ph = k * 2.1;
      this.anims.push((tt) => {
        bg.rotation.y = -(tt / 7 + ph);
      });
    }
  }
  roughing(B, g, b, s, top, wl) {
    const M = this.M,
      x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.3,
      N = clamp(s.N || b.n || 3, 1, 30);
    this.tank(B, x0, z0, x1, z1, top);
    const xi = x0 + 1,
      xo = x1 - 1,
      len = xo - xi - 0.3;
    B.box(xi - 0.15, 0, z0 + t, xi + 0.15, top, z1 - t, M.concrete);
    B.box(xo - 0.15, 0, z0 + t, xo + 0.15, top, z1 - t, M.concrete);
    this.water(x0 + t, z0 + t, xi - 0.15, z1 - t, wl + 0.05, 'raw', 'raw', 'z', 2, g);
    this.water(xo + 0.15, z0 + t, x1 - t, z1 - t, wl - 0.15, 'settled', 'settled', 'z', 2, g);
    const tw = (b.h - 0.3) / N - 0.3,
      zones = [
        [0, 0.42, M.gravelC],
        [0.42, 0.75, M.gravel],
        [0.75, 1, M.gravelF],
      ];
    for (let k = 0; k < N; k++) {
      const za = z0 + 0.3 + k * (tw + 0.3),
        zb = za + tw;
      if (k) B.box(xi + 0.15, 0, za - 0.3, xo - 0.15, top, za, M.concrete);
      // gravel coarse → fine, its surface just above the water flowing through it
      for (const [a, c, mat] of zones) B.box(xi + 0.15 + len * a, 0.06, za, xi + 0.15 + len * c, wl + 0.05, zb, mat);
      for (const a of [0.42, 0.75])
        B.box(xi + 0.15 + len * a - 0.06, 0.06, za, xi + 0.15 + len * a + 0.06, wl + 0.18, zb, M.concrete);
    }
  }

  // ---------------------------------------------------------------- filtration
  u_filt(b) {
    const f = this.s.filt || { type: 'rsf', N: b.n || 4, beds: 1, nTr: 3 },
      g = this.group('filt'),
      B = new Batch(),
      M = this.M;
    const { top, wl } = this.hy('filt', 2.6);
    if (f.type === 'ssf') {
      this.ssf(B, g, b, f, top, wl);
      B.build(g);
      this.ports.filt = {
        in: { x: b.x, y: wl + 0.1, z: b.y + b.h / 2 },
        out: { x: b.x + b.w, y: 0.9, z: b.y + b.h / 2 },
        top,
      };
      this.unit('filt', 'Slow sand filters', 'process', [b.x, 0, b.y, b.x + b.w, top + 1.2, b.y + b.h]);
      return;
    }
    const x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.3;
    const N = Math.max(1, f.N),
      rows = N > 1 ? 2 : 1,
      perRow = Math.ceil(N / rows);
    const ctlW = clamp(b.w * 0.22, 4, 6),
      xF1 = x1 - ctlW;
    const gal = rows === 2 ? clamp(b.h * 0.2, 2.5, 4) : 0,
      fl = (b.h - gal) / rows,
      fw = (xF1 - x0) / perRow;
    const yb = Math.max(0.6, top * 0.4),
      list = [];
    let idx = 0;
    for (let row = 0; row < rows; row++) {
      const zr0 = row === 0 ? z0 : z0 + fl + gal,
        zr1 = zr0 + fl;
      for (let i = 0; i < perRow && idx < N; i++, idx++) {
        const fx0 = x0 + i * fw,
          fx1 = fx0 + fw;
        this.tank(B, fx0, zr0, fx1, zr1, top, { rail: false });
        if (f.type === 'dual') {
          B.box(fx0 + t, 0.06, zr0 + t, fx1 - t, yb - 0.3, zr1 - t, M.sand);
          B.box(fx0 + t, yb - 0.3, zr0 + t, fx1 - t, yb, zr1 - t, M.anth);
        } else B.box(fx0 + t, 0.06, zr0 + t, fx1 - t, yb, zr1 - t, M.sand);
        const twin = f.beds >= 2 && fw > 3,
          gx = (fx0 + fx1) / 2;
        const beds = twin
          ? [
              [fx0 + t, gx - 0.45],
              [gx + 0.45, fx1 - t],
            ]
          : [[fx0 + t, fx1 - t - 0.9]];
        if (twin) {
          B.box(gx - 0.45, 0, zr0 + t, gx - 0.3, top - 0.05, zr1 - t, M.concrete);
          B.box(gx + 0.3, 0, zr0 + t, gx + 0.45, top - 0.05, zr1 - t, M.concrete);
          B.box(gx - 0.3, 0.06, zr0 + t, gx + 0.3, yb - 0.5, zr1 - t, M.inner);
        } else {
          B.box(fx1 - t - 0.9, 0, zr0 + t, fx1 - t - 0.75, top - 0.05, zr1 - t, M.concrete);
        }
        const nTr = clamp(f.nTr, 1, 8);
        for (const [ba, bb] of beds)
          for (let j = 0; j < nTr; j++) {
            const tz = zr0 + t + ((zr1 - zr0 - 2 * t) * (j + 0.5)) / nTr;
            B.box(ba, yb + 0.5, tz - 0.2, bb, yb + 0.9, tz + 0.2, M.launder);
          }
        const wm = this.water(fx0 + t, zr0 + t, fx1 - t, zr1 - t, wl, 'settled', 'settled', 'x', 2, g);
        list.push({ mesh: wm, x0: fx0 + t, x1: fx1 - t, z0: zr0 + t, z1: zr1 - t, yb, wl });
      }
    }
    // outer handrail of the battery
    if (rows === 2) {
      this.rails(
        B,
        [
          [x0 + 0.1, z0 + fl - 0.1],
          [x0 + 0.1, z0 + 0.1],
          [xF1 - 0.1, z0 + 0.1],
          [xF1 - 0.1, z0 + fl - 0.1],
        ],
        top + 0.07,
      );
      this.rails(
        B,
        [
          [x0 + 0.1, z0 + fl + gal + 0.1],
          [x0 + 0.1, z1 - 0.1],
          [xF1 - 0.1, z1 - 0.1],
          [xF1 - 0.1, z0 + fl + gal + 0.1],
        ],
        top + 0.07,
      );
      const gb = new Batch();
      this.building(gb, x0, z0 + fl, xF1, z0 + fl + gal, top + 3.2, {
        wall: M.wall('#e3edf8'),
        roofMat: M.roofBlue,
        door: 'w',
        winY: top + 0.6,
        doorW: 1.4,
      });
      // pipe gallery inside (seen in X-ray): wash-water and filtered-water headers with a valve per filter
      gb.rod(
        V(x0 + 0.5, 1.0, z0 + fl + gal * 0.3),
        V(xF1 - 0.3, 1.0, z0 + fl + gal * 0.3),
        0.22,
        M.pipe.filtered,
        12,
        false,
      );
      gb.rod(
        V(x0 + 0.5, 1.8, z0 + fl + gal * 0.7),
        V(xF1 - 0.3, 1.8, z0 + fl + gal * 0.7),
        0.18,
        M.pipe.wash,
        12,
        false,
      );
      for (let i = 0; i < perRow; i++) {
        const vx = x0 + (i + 0.5) * fw;
        gb.cyl(vx, z0 + fl + gal * 0.3, 1.2, 1.9, 0.05, M.steel, 6);
        gb.cyl(vx, z0 + fl + gal * 0.3, 1.9, 1.96, 0.28, M.pump, 14);
      }
      gb.build(g);
    } else
      this.rails(
        B,
        [
          [x0 + 0.1, z0 + 0.1],
          [xF1 - 0.1, z0 + 0.1],
          [xF1 - 0.1, z1 - 0.1],
          [x0 + 0.1, z1 - 0.1],
        ],
        top + 0.07,
        true,
      );
    // filter control & blower room at the outlet end
    const cb = new Batch();
    this.building(cb, xF1 + 0.3, z0, x1, z1, top + 3.2, {
      wall: M.wall('#e3edf8'),
      roofMat: M.roofBlue,
      door: 'e',
      doorW: 2.2,
    });
    for (let i = 0; i < 2; i++) {
      const bz = z0 + b.h * (0.3 + i * 0.4);
      cb.box(xF1 + 1, 0, bz - 0.6, xF1 + 1 + Math.min(2, ctlW - 1.6), 1.2, bz + 0.6, M.motor);
      cb.cyl(xF1 + 1.5, bz, 1.2, 1.9, 0.3, M.steel, 12);
    }
    cb.build(g);
    B.build(g);
    this.backwash(g, list);
    const zg = rows === 2 ? z0 + fl + gal / 2 : z0 + b.h / 2;
    this.ports.filt = { in: { x: x0, y: wl + 0.1, z: zg }, out: { x: x1, y: 0.9, z: zg }, top };
    this.unit('filt', `Rapid gravity filters (${N})`, 'process', [x0, 0, z0, x1, top + 4.5, z1]);
  }
  backwash(g, list) {
    if (!list.length) return;
    const M = this.M,
      n = 260,
      pos = new Float32Array(n * 3),
      seeds = Array.from({ length: n }, () => [this.R(), this.R(), this.R()]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, M.bubbles);
    pts.frustumCulled = false;
    pts.visible = false;
    g.add(pts);
    let cur = -1;
    const P = 18;
    this.backwashing = { filter: 0, phase: '' };
    this.anims.push((t) => {
      const k = Math.floor(t / P) % list.length,
        ph = (t % P) / P,
        f = list[k];
      if (cur !== k) {
        if (cur >= 0) {
          list[cur].mesh.position.y = 0;
          this.paint(list[cur].mesh, 'settled', 'settled', 0);
        }
        cur = k;
      }
      let y, mix, bub, phase;
      if (ph < 0.12) {
        y = lerp(f.wl, f.yb + 0.3, ph / 0.12);
        mix = 0;
        bub = 0;
        phase = 'draining';
      } else if (ph < 0.38) {
        y = f.yb + 0.3 + Math.sin(t * 9) * 0.02;
        mix = ((ph - 0.12) / 0.26) * 0.45;
        bub = 1;
        phase = 'air scour';
      } else if (ph < 0.78) {
        y = Math.min(f.yb + 0.95, f.yb + 0.3 + (ph - 0.38) * 5);
        mix = 0.45 + 0.55 * Math.min(1, (ph - 0.38) / 0.12);
        bub = 0.45;
        phase = 'water wash';
      } else {
        y = lerp(f.yb + 0.95, f.wl, (ph - 0.78) / 0.22);
        mix = 1 - (ph - 0.78) / 0.22;
        bub = 0;
        phase = 'refilling';
      }
      this.backwashing.filter = k + 1;
      this.backwashing.phase = phase;
      f.mesh.position.y = y - f.wl;
      this.paint(f.mesh, 'settled', 'wash', mix);
      pts.visible = bub > 0;
      if (bub > 0) {
        const m = Math.round(n * bub);
        for (let i = 0; i < n; i++) {
          const [a, c, d] = seeds[i],
            life = (t * (0.7 + d) + d * 7) % 1;
          pos[i * 3] = f.x0 + a * (f.x1 - f.x0);
          pos[i * 3 + 1] = i < m ? f.yb + 0.1 + life * (y - f.yb - 0.1) : -50;
          pos[i * 3 + 2] = f.z0 + c * (f.z1 - f.z0);
        }
        geo.attributes.position.needsUpdate = true;
      }
    });
  }
  /** set the whole water surface to a mix of two stage colours */
  paint(mesh, a, b, f) {
    const ca = this.colors[a],
      cb = this.colors[b] || ca,
      col = mesh.geometry.attributes.color;
    const r = lerp(ca.r, cb.r, f),
      gg = lerp(ca.g, cb.g, f),
      bb = lerp(ca.b, cb.b, f);
    for (let i = 0; i < col.count; i++) col.setXYZ(i, r, gg, bb);
    col.needsUpdate = true;
  }
  ssf(B, g, b, f, top, wl) {
    const M = this.M,
      x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.3,
      N = clamp(f.N || b.n || 2, 1, 20);
    const bw = (b.h - 1 - (N - 1) * 0.4) / N,
      xa = x0 + 1.2,
      xb = x1 - 1.2,
      yb = Math.max(0.5, top * 0.42);
    this.tank(B, x0, z0, xa, z1, top, { rail: false });
    this.water(x0 + t, z0 + t, xa - t, z1 - t, wl + 0.05, 'settled', 'settled', 'z', 2, g);
    this.tank(B, xb, z0, x1, z1, top, { rail: false });
    this.water(xb + t, z0 + t, x1 - t, z1 - t, wl - 0.3, 'filtered', 'filtered', 'z', 2, g);
    for (let k = 0; k < N; k++) {
      const za = z0 + 0.5 + k * (bw + 0.4),
        zb = za + bw,
        cleaning = N >= 3 && k === N - 1;
      this.tank(B, xa, za, xb, zb, top);
      B.box(xa + t, 0.06, za + t, xb - t, yb, zb - t, M.sand);
      if (!cleaning) this.water(xa + t, za + t, xb - t, zb - t, wl, 'settled', 'filtered', 'x', 4, g);
      else B.box(xa + t, yb, za + t, lerp(xa, xb, 0.35), yb + 0.02, zb - t, M.gravelF);
    }
  }

  // ---------------------------------------------------------------- disinfection, storage and pumping
  u_ct(b) {
    const M = this.M,
      g = this.group('ct'),
      B = new Batch();
    const x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.3;
    const { top, wl } = this.hy('ct', 1.4);
    this.tank(B, x0, z0, x1, z1, top);
    const np = this.s.ct?.np || 5,
      bt = 0.2,
      pw = (b.h - 2 * t - (np - 1) * bt) / np,
      path = [];
    const gap = Math.min(pw * 1.2, b.w * 0.2);
    for (let k = 0; k < np; k++) {
      const za = z0 + t + k * (pw + bt),
        zc = za + pw / 2;
      if (k < np - 1) {
        if (k % 2 === 0) B.box(x0 + t, 0, za + pw, x1 - t - gap, top, za + pw + bt, M.concrete);
        else B.box(x0 + t + gap, 0, za + pw, x1 - t, top, za + pw + bt, M.concrete);
      }
      const xa = x0 + t + 0.6,
        xb = x1 - t - 0.6;
      path.push(k % 2 === 0 ? [xa, zc] : [xb, zc], k % 2 === 0 ? [xb, zc] : [xa, zc]);
    }
    this.water(x0 + t, z0 + t, x1 - t, z1 - t, wl, 'filtered', 'treated', 'z', 8, g);
    this.flow(
      path.map(([x, z]) => [x, wl + 0.07, z]),
      'treated',
      { speed: 1.1, spacing: 2.2 },
    );
    B.build(g);
    const last = z0 + t + (np - 1) * (pw + bt) + pw / 2;
    this.ports.ct = {
      in: { x: x0, y: wl, z: z0 + t + pw / 2, open: true },
      out: { x: np % 2 ? x1 : x0, y: 0.8, z: last, west: !(np % 2) },
      top,
    };
    this.unit('ct', 'Chlorine contact tank', 'process', [x0, 0, z0, x1, top + 1.1, z1]);
  }
  u_cwr(b) {
    const M = this.M,
      g = this.group('cwr'),
      B = new Batch();
    const x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h,
      t = 0.35;
    const { top } = this.hy('cwr', 1);
    const h = clamp(top + 0.35, 1.4, 6),
      comp = clamp(this.s.cwr?.comp || 2, 1, 4);
    B.box(x0, 0, z0, x1, h - 0.25, z0 + t, M.concrete);
    B.box(x0, 0, z1 - t, x1, h - 0.25, z1, M.concrete);
    B.box(x0, 0, z0 + t, x0 + t, h - 0.25, z1 - t, M.concrete);
    B.box(x1 - t, 0, z0 + t, x1, h - 0.25, z1 - t, M.concrete);
    B.box(x0 + t, 0, z0 + t, x1 - t, 0.06, z1 - t, M.inner);
    for (let j = 1; j < comp; j++) {
      if (b.h >= b.w) {
        const zj = z0 + (b.h * j) / comp;
        B.box(x0 + t, 0, zj - 0.15, x1 - t, h - 0.25, zj + 0.15, M.concrete);
      } else {
        const xj = x0 + (b.w * j) / comp;
        B.box(xj - 0.15, 0, z0 + t, xj + 0.15, h - 0.25, z1 - t, M.concrete);
      }
    }
    this.water(x0 + t, z0 + t, x1 - t, z1 - t, h - 0.8, 'treated', 'treated', 'x', 2, g);
    B.box(x0 - 0.15, h - 0.25, z0 - 0.15, x1 + 0.15, h, z1 + 0.15, M.roofSlab);
    const nx = Math.max(1, Math.round(b.w / 9)),
      nz = Math.max(1, Math.round(b.h / 9));
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) {
        const vx = x0 + (b.w * (i + 0.5)) / nx,
          vz = z0 + (b.h * (j + 0.5)) / nz;
        if ((i + j) % 2) {
          B.cyl(vx, vz, h, h + 0.9, 0.16, M.white, 10);
          B.cyl(vx, vz, h + 0.9, h + 1.15, 0.45, M.white, 14, 0.18);
        } else B.box(vx - 0.5, h, vz - 0.5, vx + 0.5, h + 0.12, vz + 0.5, M.steelDark);
      }
    B.box(x1 - 1.2, h, z1 - 0.7, x1 - 1.05, h + 2.2, z1 - 0.55, M.motor);
    const e = 2.6,
      yh = h - 0.3,
      a0 = x0 - 0.15,
      a1 = x1 + 0.15,
      c0 = z0 - 0.15,
      c1 = z1 + 0.15;
    B.poly(
      [
        [a0, yh, c0],
        [a1, yh, c0],
        [a1 + e, 0.03, c0 - e],
        [a0 - e, 0.03, c0 - e],
      ],
      M.berm,
    );
    B.poly(
      [
        [a1, yh, c1],
        [a0, yh, c1],
        [a0 - e, 0.03, c1 + e],
        [a1 + e, 0.03, c1 + e],
      ],
      M.berm,
    );
    B.poly(
      [
        [a0, yh, c1],
        [a0, yh, c0],
        [a0 - e, 0.03, c0 - e],
        [a0 - e, 0.03, c1 + e],
      ],
      M.berm,
    );
    B.poly(
      [
        [a1, yh, c0],
        [a1, yh, c1],
        [a1 + e, 0.03, c1 + e],
        [a1 + e, 0.03, c0 - e],
      ],
      M.berm,
    );
    B.build(g);
    this.ports.cwr = {
      in: { x: x0 - e, y: 0.8, z: (z0 + z1) / 2 },
      out: { x: x1 + e, y: 0.8, z: (z0 + z1) / 2 },
      top: h,
    };
    this.unit('cwr', 'Clear water reservoir', 'process', [x0, 0, z0, x1, h + 1.2, z1]);
  }
  u_twp(b) {
    const M = this.M,
      g = this.group('twp'),
      B = new Batch(),
      x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h;
    const top = this.building(B, x0, z0, x1, z1, 5.4, {
      wall: M.wall('#dce9f6'),
      roofMat: M.roofBlue,
      door: 's',
      doorW: 2.4,
    });
    const n = clamp(this.s.twpPumps, 2, 6),
      sp = (b.w - 2) / n,
      pz = z0 + b.h * 0.45;
    for (let i = 0; i < n; i++) {
      const px = x0 + 1 + sp * (i + 0.5);
      B.box(px - 0.6, 0, pz - 1.3, px + 0.6, 0.35, pz + 1.1, M.concrete);
      B.rod(V(px, 0.85, pz - 0.1), V(px, 0.85, pz + 1.0), 0.36, M.motor, 14, false);
      B.cyl(px, pz - 0.65, 0.35, 1.3, 0.45, M.pump, 16);
      B.rod(V(px, 1.0, pz - 1.1), V(px, 2.0, z0 + 0.9), 0.14, M.pipe.treated, 8, false);
    }
    B.rod(V(x0 + 0.6, 2.0, z0 + 0.9), V(x1 + 0.3, 2.0, z0 + 0.9), 0.24, M.pipe.treated, 12, false);
    B.build(g);
    this.ports.twp = {
      in: { x: x0, y: 0.8, z: (z0 + z1) / 2, wall: true },
      out: { x: x1, y: 1.0, z: (z0 + z1) / 2 },
      top,
    };
    this.unit('twp', 'Treated-water pump house', 'process', [x0, 0, z0, x1, top + 0.5, z1]);
  }

  // ---------------------------------------------------------------- support buildings
  u_chem(b) {
    const M = this.M,
      g = this.group('chem'),
      B = new Batch(),
      x0 = b.x,
      z0 = b.y,
      z1 = b.y + b.h;
    const xe = x0 + b.w * (this.s.lime ? 0.74 : 0.9);
    const top = this.building(B, x0, z0, xe, z1, 5, { wall: M.wall('#e1edf8'), roofMat: M.roofBlue, doorW: 2.4 });
    const n = this.s.nTanks,
      sp = (xe - x0 - 2) / n;
    for (let i = 0; i < n; i++) {
      const cx = x0 + 1 + sp * (i + 0.5),
        cz = z0 + b.h * 0.55;
      B.cyl(cx, cz, 0, 1.9, Math.min(1.1, sp * 0.35), M.white, 18);
      B.cyl(cx, cz, 1.9, 2.4, 0.22, M.motor, 10);
    }
    for (let i = 0; i < 3; i++) B.box(x0 + 1 + i * 1.1, 0, z1 - 1.3, x0 + 1.7 + i * 1.1, 0.7, z1 - 0.7, M.pump);
    let hgt = top;
    if (this.s.lime) {
      const sx = x0 + b.w * 0.87,
        sz = z0 + b.h / 2,
        rs = clamp(b.w * 0.07, 1.2, 1.9);
      for (const [dx, dz] of [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ])
        B.box(
          sx + dx * rs * 0.7 - 0.08,
          0,
          sz + dz * rs * 0.7 - 0.08,
          sx + dx * rs * 0.7 + 0.08,
          3.2,
          sz + dz * rs * 0.7 + 0.08,
          M.steel,
        );
      B.cyl(sx, sz, 3.0, 4.6, rs, M.white, 24, rs);
      B.cyl(sx, sz, 2.2, 3.0, 0.25, M.white, 16, rs);
      B.cyl(sx, sz, 4.6, 11, rs, M.white, 24);
      B.cyl(sx, sz, 8.6, 9.3, rs + 0.03, M.motor, 24);
      B.cyl(sx, sz, 11, 11.7, rs, M.white, 24, 0.4);
      this.ladder(B, sx, sz + rs, 11);
      hgt = 11.7;
    }
    B.build(g);
    this.unit('chem', 'Chemical house', 'building', [x0, 0, z0, b.x + b.w, hgt, z1]);
  }
  u_chlor(b) {
    const M = this.M,
      g = this.group('chlor'),
      B = new Batch(),
      x0 = b.x,
      z0 = b.y,
      z1 = b.y + b.h,
      x1 = b.x + b.w;
    const xe = x0 + b.w * 0.66;
    const top = this.building(B, x0, z0, xe, z1, 4.2, { wall: M.wall('#f5ecd0'), roofMat: M.roofBlue, doorW: 1.8 });
    for (let i = 0; i < 2; i++) B.box(x0 + 1 + i * 1.6, 1, z1 - 0.5, x0 + 2.1 + i * 1.6, 2.2, z1 - 0.15, M.white);
    const cx0 = xe + 0.6,
      cx1 = x1 - 0.2;
    if (this.s.dis === 'gas') {
      for (const [px, pz] of [
        [cx0, z0 + 0.4],
        [cx1, z0 + 0.4],
        [cx0, z1 - 0.4],
        [cx1, z1 - 0.4],
      ])
        B.box(px - 0.07, 0, pz - 0.07, px + 0.07, 3.2, pz + 0.07, M.steel);
      B.poly(
        [
          [cx0 - 0.3, 3.4, z0],
          [cx1 + 0.3, 3.4, z0],
          [cx1 + 0.3, 3.0, z1],
          [cx0 - 0.3, 3.0, z1],
        ],
        M.roofBlue,
      );
      const nc = clamp(Math.floor((b.h - 1) / 1.2), 1, 4);
      for (let i = 0; i < nc; i++) {
        const cz = z0 + 0.9 + i * 1.2;
        B.rod(V(cx0 + 0.3, 0.75, cz), V(cx1 - 0.3, 0.75, cz), 0.4, M.cylinder, 16, false);
        B.sphere(cx0 + 0.3, 0.75, cz, 0.4, M.cylinder, 12);
        B.sphere(cx1 - 0.3, 0.75, cz, 0.4, M.cylinder, 12);
        B.box(cx0 + 0.2, 0, cz - 0.35, cx1 - 0.2, 0.35, cz + 0.35, M.steelDark);
      }
    } else if (this.s.dis === 'naocl') {
      for (const f of [0.3, 0.72]) {
        const cz = lerp(z0, z1, f);
        B.cyl((cx0 + cx1) / 2, cz, 0, 2.6, Math.min(1.1, b.h * 0.18), M.white, 20);
        B.cyl((cx0 + cx1) / 2, cz, 1.7, 2.0, Math.min(1.1, b.h * 0.18) + 0.02, M.cylinder, 20);
      }
    } else {
      for (let i = 0; i < 6; i++)
        B.cyl(cx0 + 0.5 + (i % 3) * 0.75, z0 + 1 + Math.floor(i / 3) * 0.8, 0, 0.9, 0.3, M.motor, 12);
    }
    B.build(g);
    this.unit('chlor', 'Chlorination building', 'building', [x0, 0, z0, x1, top, z1]);
  }
  u_admin(b) {
    const M = this.M,
      g = this.group('admin'),
      B = new Batch(),
      x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h;
    const top = this.building(B, x0, z0, x1, z1, 7.2, {
      wall: M.wall('#f5ecd9'),
      roof: 'flat',
      storeys: 2,
      band: 3.4,
      doorW: 2.2,
    });
    B.cyl(x1 - 2.5, z1 - 2.5, 7.4, 8.9, 0.75, M.black, 16);
    B.cyl(x1 - 2.5, z1 - 2.5, 8.9, 9.1, 0.5, M.black, 16);
    for (let i = 0; i < 3; i++) B.box(x0 + 2 + i * 1.6, 7.4, z1 - 2, x0 + 3 + i * 1.6, 8.1, z1 - 1.3, M.white);
    B.build(g);
    this.unit('admin', 'Administration & laboratory', 'building', [x0, 0, z0, x1, top + 1.5, z1]);
  }
  u_sub(b) {
    const M = this.M,
      g = this.group('sub'),
      B = new Batch(),
      x0 = b.x,
      z0 = b.y,
      x1 = b.x + b.w,
      z1 = b.y + b.h;
    const xe = x0 + b.w * 0.6;
    const top = this.building(B, x0, z0, xe, z1, 4.5, { wall: M.wall('#e4e7eb'), roofMat: M.roofGrey, doorW: 2.4 });
    B.box(x0 + 1, 0, z0 + 1.2, xe - 1, 2.2, z0 + 1.8, M.white);
    const tx0 = xe + 1,
      tx1 = x1 - 0.4,
      tz = (z0 + z1) / 2;
    B.box(tx0, 0, tz - 1.8, tx1, 0.3, tz + 1.8, M.concrete);
    B.box(tx0 + 0.6, 0.3, tz - 1, tx1 - 0.6, 2.4, tz + 1, M.steel);
    for (let i = 0; i < 6; i++) {
      const fx = tx0 + 0.8 + i * ((tx1 - tx0 - 1.6) / 5);
      B.box(fx - 0.05, 0.5, tz - 1.35, fx + 0.05, 2.2, tz + 1.35, M.steel);
    }
    for (let i = 0; i < 3; i++) B.cyl(tx0 + 1 + i * ((tx1 - tx0 - 2) / 2), tz, 2.4, 3.3, 0.1, M.white, 8);
    this.rails(
      B,
      [
        [xe + 0.3, z0 + 0.3],
        [x1 - 0.1, z0 + 0.3],
        [x1 - 0.1, z1 - 0.3],
        [xe + 0.3, z1 - 0.3],
      ],
      0,
    );
    B.build(g);
    this.unit('sub', 'Substation & standby generator', 'building', [x0, 0, z0, x1, top, z1]);
  }
  u_work(b) {
    const M = this.M,
      g = this.group('work'),
      B = new Batch();
    const top = this.building(B, b.x, b.y, b.x + b.w, b.y + b.h, 5.4, {
      wall: M.wall('#e1eddc'),
      roofMat: M.roofGrey,
      doorW: 3.4,
      doorMat: M.steelDark,
    });
    B.build(g);
    this.unit('work', 'Workshop & stores', 'building', [b.x, 0, b.y, b.x + b.w, top, b.y + b.h]);
  }
  u_guard(b) {
    const M = this.M,
      g = this.group('guard'),
      B = new Batch();
    const top = this.building(B, b.x, b.y, b.x + b.w, b.y + b.h, 2.8, {
      wall: M.wall('#f5e2c4'),
      roof: 'hip',
      doorW: 1,
    });
    B.build(g);
    this.unit('guard', 'Guard house', 'building', [b.x, 0, b.y, b.x + b.w, top, b.y + b.h]);
  }
  u_quarters(b) {
    const M = this.M,
      g = this.group('quarters'),
      B = new Batch();
    const n = Math.max(1, Math.round(b.w / 10)),
      w = b.w / n;
    let top = 0;
    for (let i = 0; i < n; i++)
      top = this.building(B, b.x + i * w + 0.8, b.y + 0.6, b.x + (i + 1) * w - 0.8, b.y + b.h - 0.6, 3.2, {
        wall: M.wall(i % 2 ? '#e8efd6' : '#f7dcc3'),
        roof: 'hip',
        doorW: 1.1,
      });
    B.build(g);
    this.unit('quarters', 'Staff quarters', 'building', [b.x, 0, b.y, b.x + b.w, top, b.y + b.h]);
  }
  u_generic(b) {
    const M = this.M,
      g = this.group(b.key),
      B = new Batch();
    const top =
      b.kind === 'building'
        ? this.building(B, b.x, b.y, b.x + b.w, b.y + b.h, 4, { wall: M.wall('#eeeae2') })
        : (this.tank(B, b.x, b.y, b.x + b.w, b.y + b.h, 2), 2);
    if (b.kind !== 'building')
      this.water(b.x + 0.3, b.y + 0.3, b.x + b.w - 0.3, b.y + b.h - 0.3, 1.6, 'treated', 'treated', 'x', 2, g);
    B.build(g);
    this.unit(b.key, b.label, b.kind, [b.x, 0, b.y, b.x + b.w, top, b.y + b.h]);
  }

  // ---------------------------------------------------------------- residuals
  u_rec(b) {
    const g = this.group('rec'),
      B = new Batch(),
      top = 2.4;
    this.tank(B, b.x, b.y, b.x + b.w, b.y + b.h, top);
    this.water(b.x + 0.3, b.y + 0.3, b.x + b.w - 0.3, b.y + b.h - 0.3, top - 0.6, 'wash', 'wash', 'x', 2, g);
    B.cyl(b.x + 1.2, b.y + 1.2, top + 0.07, top + 0.8, 0.35, this.M.motor, 12);
    B.build(g);
    this.unit('rec', 'Wash-water recovery tank', 'sludge', [b.x, 0, b.y, b.x + b.w, top + 1.1, b.y + b.h]);
  }
  u_thick(b) {
    const M = this.M,
      g = this.group('thick'),
      B = new Batch(),
      n = Math.max(1, b.n || 1),
      D = clamp(b.D || Math.min(b.w, b.h) - 2, 3, 40),
      rr = D / 2,
      top = 2.6;
    for (let k = 0; k < n; k++) {
      const cx = b.w >= b.h ? b.x + 1 + rr + k * (D + 1) : b.x + b.w / 2,
        cz = b.w >= b.h ? b.y + b.h / 2 : b.y + 1 + rr + k * (D + 1);
      B.ring(cx, cz, rr, 0.3, 0, top, M.concrete, 48);
      this.waterDisc(cx, cz, rr - 0.31, top - 0.45, 'sludge', 'wash', g);
      B.ring(cx, cz, rr - 0.5, 0.08, top - 0.85, top - 0.3, M.launder, 48);
      B.cyl(cx, cz, top - 0.6, top + 0.3, 0.9, M.concrete, 20);
      B.cyl(cx, cz, top + 0.3, top + 1.1, 0.5, M.motor, 14);
      this.circleRails(B, cx, cz, rr - 0.1, top);
      const br = new Batch(),
        bg = new THREE.Group();
      br.box(-rr - 0.2, top + 0.3, -0.45, rr + 0.2, top + 0.6, 0.45, M.bridge);
      this.rails(
        br,
        [
          [-rr, -0.4],
          [rr, -0.4],
        ],
        top + 0.6,
      );
      this.rails(
        br,
        [
          [-rr, 0.4],
          [rr, 0.4],
        ],
        top + 0.6,
      );
      br.box(-rr + 0.6, 0.25, -0.04, rr - 0.6, 0.9, 0.04, M.steelDark);
      br.build(bg, { receive: false });
      bg.position.set(cx, 0, cz);
      g.add(bg);
      this.anims.push((t) => {
        bg.rotation.y = -(t / 11 + k);
      });
    }
    B.build(g);
    this.unit('thick', 'Sludge thickener', 'sludge', [b.x, 0, b.y, b.x + b.w, top + 1.4, b.y + b.h]);
  }
  u_beds(b) {
    const M = this.M,
      g = this.group('beds'),
      B = new Batch(),
      n = Math.max(1, b.n || 2),
      bw = (b.w - 0.3 * (n - 1)) / n;
    for (let k = 0; k < n; k++) {
      const x0 = b.x + k * (bw + 0.3),
        x1 = x0 + bw;
      this.tank(B, x0, b.y, x1, b.y + b.h, 1.0, { rail: false, t: 0.25 });
      const kind = k % 3;
      B.box(
        x0 + 0.25,
        0.06,
        b.y + 0.25,
        x1 - 0.25,
        kind === 0 ? 0.55 : kind === 1 ? 0.42 : 0.3,
        b.y + b.h - 0.25,
        kind === 0 ? M.sludgeWet : kind === 1 ? M.sludgeDry : M.sand,
      );
    }
    B.build(g);
    this.unit('beds', `Sludge drying beds (${n})`, 'sludge', [b.x, 0, b.y, b.x + b.w, 1.6, b.y + b.h]);
  }
  /** falling (dir −1) or rising (dir +1) drops in a box */
  rain(g, x0, z0, x1, z1, yTop, yBot, n, dir = -1) {
    const pos = new Float32Array(n * 3),
      seeds = Array.from({ length: n }, () => [this.R(), this.R(), this.R()]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, this.M.bubbles);
    pts.frustumCulled = false;
    g.add(pts);
    this.anims.push((t) => {
      for (let i = 0; i < n; i++) {
        const [a, c, d] = seeds[i],
          life = (t * (0.9 + d * 0.6) + d * 5) % 1;
        pos[i * 3] = lerp(x0, x1, a);
        pos[i * 3 + 1] = dir < 0 ? lerp(yTop, yBot, life) : lerp(yBot, yTop, life);
        pos[i * 3 + 2] = lerp(z0, z1, c);
      }
      geo.attributes.position.needsUpdate = true;
    });
  }

  // ---------------------------------------------------------------- connections between the units
  port(key, side) {
    return this.ports[key]?.[side];
  }
  connections() {
    const order = ['inlet', 'floc', 'sed', 'filt', 'ct', 'cwr', 'twp'].filter((k) => this.ports[k]);
    const stageOut = { inlet: 'raw', floc: 'coag', sed: 'settled' };
    for (let i = 0; i < order.length - 1; i++) {
      const a = order[i],
        b = order[i + 1],
        pa = this.port(a, 'out'),
        pb = this.port(b, 'in');
      if (!pa || !pb) continue;
      if (['inlet', 'floc', 'sed'].includes(a) && ['floc', 'sed', 'filt'].includes(b))
        this.channel(pa, pb, stageOut[a]);
      else {
        const key = a === 'filt' ? 'filtered' : 'treated',
          r = clamp(this.s.mainDn / 2000, 0.18, 0.45);
        const xm = pa.west ? pa.x - 1.5 : (pa.x + pb.x) / 2;
        const path = pa.west
          ? [
              [pa.x, pa.z],
              [xm, pa.z],
              [xm, this.item[a].y - 1.6],
              [(this.item[a].x + this.item[a].w + pb.x) / 2, this.item[a].y - 1.6],
              [(this.item[a].x + this.item[a].w + pb.x) / 2, pb.z],
              [pb.x, pb.z],
            ]
          : lPath(pa.x, pa.z, pb.x, pb.z, xm);
        const pts = path.map(([x, z]) => [x, pa.y, z]);
        if (pb.open) {
          const top = this.ports[b].top;
          pts[pts.length - 1][0] = pb.x - 0.6;
          pts.push([pb.x - 0.6, top + 0.5, pb.z], [pb.x + 0.8, top + 0.5, pb.z], [pb.x + 0.8, pb.y - 0.1, pb.z]);
        }
        this.pipe(pts, key, r);
      }
    }
  }
  channel(pa, pb, stage) {
    const M = this.M,
      B = new Batch(),
      g = this.group('channel'),
      y = Math.min(pa.y, pb.y + 0.4),
      wc = 1.2,
      h2 = wc / 2;
    const pts = lPath(pa.x, pa.z, pb.x + 0.5, pb.z);
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i],
        [bx, bz] = pts[i + 1],
        horiz = Math.abs(bz - az) < Math.abs(bx - ax);
      const eA = i > 0 ? h2 : 0,
        eB = i < pts.length - 2 ? h2 : 0;
      let x0, z0, x1, z1;
      if (horiz) {
        const s = Math.sign(bx - ax) || 1;
        x0 = Math.min(ax - s * eA, bx + s * eB);
        x1 = Math.max(ax - s * eA, bx + s * eB);
        z0 = az - h2;
        z1 = az + h2;
      } else {
        const s = Math.sign(bz - az) || 1;
        z0 = Math.min(az - s * eA, bz + s * eB);
        z1 = Math.max(az - s * eA, bz + s * eB);
        x0 = ax - h2;
        x1 = ax + h2;
      }
      B.box(x0, y - 0.6, z0, x1, y - 0.45, z1, M.concrete);
      this.water(x0, z0, x1, z1, y, stage, stage, 'x', 1, g);
      const L = horiz ? x1 - x0 : z1 - z0,
        np = Math.floor(L / 5);
      for (let k = 1; k <= np; k++) {
        const f = k / (np + 1),
          px = horiz ? lerp(x0, x1, f) : ax,
          pz = horiz ? az : lerp(z0, z1, f);
        B.box(px - 0.25, 0, pz - 0.25, px + 0.25, y - 0.6, pz + 0.25, M.concrete);
      }
    }
    for (const d of [h2 + 0.07, -h2 - 0.07]) {
      const op = offsetPath(pts, d);
      for (let i = 0; i < op.length - 1; i++) {
        const [ax, az] = op[i],
          [bx, bz] = op[i + 1];
        B.box(
          Math.min(ax, bx) - 0.07,
          y - 0.6,
          Math.min(az, bz) - 0.07,
          Math.max(ax, bx) + 0.07,
          y + 0.3,
          Math.max(az, bz) + 0.07,
          M.concrete,
        );
      }
    }
    B.build(g);
    this.flow(
      pts.map(([x, z]) => [x, y + 0.07, z]),
      stage,
      { speed: 1.3, spacing: 1.6 },
    );
  }
  chemicals() {
    const rd = this.rd,
      it = this.item,
      R = rd.R;
    if (!it.floc && !it.ct) return;
    const rackZ = rd.zA - R / 2 - 0.9,
      rackY = 6.2,
      lines = [];
    const from = (b, f) => (b ? { x: b.x + b.w * f, z: b.y, h: 4.4 } : null);
    if (this.s.coag && it.chem && this.ports.dose)
      lines.push({ key: 'alum', a: from(it.chem, 0.3), to: this.ports.dose, wl: this.ports.doseWL });
    if (this.s.lime && it.chem) {
      if (this.s.postLime && it.cwr)
        lines.push({
          key: 'lime',
          a: from(it.chem, 0.45),
          to: [it.cwr.x + 1.2, this.ports.cwr?.top + 0.3 || 1.8, it.cwr.y + 1.2],
        });
      else if (this.ports.dose)
        lines.push({
          key: 'lime',
          a: from(it.chem, 0.45),
          to: [this.ports.dose[0] + 0.6, this.ports.dose[1], this.ports.dose[2] + 0.6],
          wl: this.ports.doseWL,
        });
    }
    if (this.s.dis && it.chlor && this.ports.ct)
      lines.push({
        key: 'chlorine',
        a: from(it.chlor, 0.35),
        to: [this.ports.ct.in.x + 1.2, this.ports.ct.top + 0.35, this.ports.ct.in.z],
        wl: this.ports.ct.in.y,
      });
    if (!lines.length) return;
    let xmin = Infinity,
      xmax = -Infinity;
    lines.forEach((l, i) => {
      const zr = rackZ - i * 0.35,
        yr = rackY + i * 0.02;
      const [tx, ty, tz] = l.to;
      this.pipe(
        [
          [l.a.x, l.a.h, l.a.z - 0.15],
          [l.a.x, yr, l.a.z - 0.15],
          [l.a.x, yr, zr],
          [tx, yr, zr],
          [tx, yr, tz],
          [tx, ty, tz],
        ],
        l.key,
        0.09,
        { supports: false },
      );
      xmin = Math.min(xmin, l.a.x, tx);
      xmax = Math.max(xmax, l.a.x, tx);
      if (Number.isFinite(l.wl) && ty - l.wl > 0.15) {
        const bar = l.key === 'alum' && this.ports.doseBar;
        if (bar) for (const f of [0.15, 0.5, 0.85]) this.dose(l.key, tx, ty, lerp(bar[0], bar[1], f), l.wl, i + f * 2);
        else this.dose(l.key, tx, ty, tz, l.wl, i);
      }
    });
    const M = this.M,
      B = this.pipes,
      z0 = rackZ - (lines.length - 1) * 0.35 - 0.3,
      z1 = rackZ + 0.3;
    for (const z of [z0, z1]) B.box(xmin - 0.3, rackY - 0.32, z - 0.07, xmax + 0.3, rackY - 0.2, z + 0.07, M.steelDark);
    for (let x = xmin; x <= xmax + 0.1; x += Math.max(6, (xmax - xmin) / Math.ceil((xmax - xmin) / 9 || 1))) {
      for (const z of [z0, z1]) B.box(x - 0.08, 0, z - 0.08, x + 0.08, rackY - 0.12, z + 0.08, M.steelDark);
      B.box(x - 0.08, rackY - 0.2, z0 - 0.1, x + 0.08, rackY - 0.1, z1 + 0.1, M.steelDark);
    }
  }
  /** chemical dropping from the end of a dosing line into open water, with rings spreading on the surface */
  dose(key, x, yTop, z, yWater, k) {
    const col = new THREE.Color(DOSE_COLORS[key] || '#ffffff'),
      n = 7,
      pos = new Float32Array(n * 3),
      colA = new Float32Array(n * 3),
      size = new Float32Array(n),
      alpha = new Float32Array(n),
      geo = new THREE.BufferGeometry(),
      drop = yTop - yWater;
    for (let i = 0; i < n; i++) colA.set([col.r, col.g, col.b], i * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colA, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    const pts = new THREE.Points(geo, this.M.flowParticles);
    pts.frustumCulled = false;
    pts.renderOrder = 4;
    this.root.add(pts);
    const rings = [0, 1, 2].map(() => {
      const mat = new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.ownMats.push(mat);
      const m = new THREE.Mesh(RING_GEO, mat);
      m.position.set(x, yWater + 0.03, z);
      m.renderOrder = 3;
      this.root.add(m);
      return m;
    });
    const ph0 = k * 0.37;
    const update = (t) => {
      for (let i = 0; i < n; i++) {
        const ph = (t * 1.5 + i / n + ph0) % 1;
        pos[i * 3] = x;
        pos[i * 3 + 1] = yTop - drop * ph * ph; // falls under gravity
        pos[i * 3 + 2] = z;
        size[i] = 0.5;
        alpha[i] = ph > 0.92 ? (1 - ph) / 0.08 : 1;
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
      geo.attributes.aAlpha.needsUpdate = true;
      rings.forEach((m, j) => {
        const ph = (t * 0.55 + j / 3 + ph0) % 1,
          r = 0.15 + 1.05 * ph;
        m.scale.set(r, 1, r);
        m.material.opacity = 0.85 * (1 - ph) * (1 - ph);
      });
    };
    update(0);
    this.anims.push(update);
  }
  buried() {
    const it = this.item,
      c = (b) => [b.x + b.w / 2, b.y + b.h / 2];
    if (it.sed && it.thick) {
      const [sx] = c(it.sed),
        [tx] = c(it.thick);
      const zt = it.thick.y - 2;
      this.strip(
        [
          [sx, it.sed.y + it.sed.h + 1.3],
          [sx, zt],
          [tx, zt],
          [tx, it.thick.y],
        ],
        'sludge',
      );
    }
    if (it.filt && it.rec) {
      const [fx] = c(it.filt),
        [rx] = c(it.rec);
      const zr = it.rec.y - 3.2;
      this.strip(
        [
          [fx, it.filt.y + it.filt.h + 1.3],
          [fx, zr],
          [rx + 1.2, zr],
          [rx + 1.2, it.rec.y],
        ],
        'wash',
      );
    }
    if (it.rec && it.inlet) {
      const ix = it.inlet.x + it.inlet.w / 2,
        x = it.rec.x + 1;
      this.strip(
        [
          [x, it.rec.y],
          [x, it.inlet.y + it.inlet.h + 4],
          [ix, it.inlet.y + it.inlet.h + 4],
          [ix, it.inlet.y + it.inlet.h + 1.3],
        ],
        'wash',
      );
    }
    if (it.thick && it.beds) {
      const zc = it.thick.y + it.thick.h / 2;
      this.strip(
        [
          [it.thick.x + it.thick.w, zc],
          [it.beds.x, zc],
        ],
        'sludge',
      );
    }
    if (it.sed && it.beds && !it.thick) {
      const [sx] = c(it.sed),
        [bx] = c(it.beds);
      const zt = it.beds.y - 2;
      this.strip(
        [
          [sx, it.sed.y + it.sed.h + 1.3],
          [sx, zt],
          [bx, zt],
          [bx, it.beds.y],
        ],
        'sludge',
      );
    }
  }
  offsite() {
    const M = this.M,
      g = this.group('tower'),
      B = new Batch(),
      s = this.s;
    const twp = this.item.twp,
      zc = twp ? twp.y + twp.h / 2 : s.H / 2,
      tx = s.W + 78;
    if (twp)
      this.pipe(
        [
          [twp.x + twp.w, 1.0, zc],
          [tx - 4, 1.0, zc],
          [tx - 4, 18.5, zc],
          [tx - 1.8, 18.5, zc],
        ],
        'treated',
        clamp(s.mainDn / 2000, 0.18, 0.45),
      );
    B.box(tx - 5, 0, zc - 5, tx + 5, 0.4, zc + 5, M.concrete);
    B.cyl(tx, zc, 0, 20, 1.9, M.concrete, 24, 1.7);
    B.cyl(tx, zc, 17.5, 20.5, 2, M.white, 32, 7);
    B.cyl(tx, zc, 20.5, 27, 7, M.white, 40);
    B.cyl(tx, zc, 24.6, 25.5, 7.04, M.motor, 40);
    B.cyl(tx, zc, 27, 28.6, 7.2, M.white, 40, 0.8);
    this.circleRails(B, tx, zc, 7.05, 27);
    this.ladder(B, tx, zc + 1.9, 20);
    B.build(g);
    this.blocked.push([s.W, zc - 8, tx + 9, zc + 8]);
    this.unit('tower', 'Service reservoir (towards distribution)', 'offsite', [
      tx - 7,
      0,
      zc - 7,
      tx + 7,
      28.6,
      zc + 7,
    ]);
  }

  // ---------------------------------------------------------------- landscape
  trees() {
    const s = this.s,
      M = this.M,
      Rn = this.R,
      W = s.W,
      H = s.H,
      rd = this.rd,
      riv = this.river;
    const blocked = [
      ...this.blocked,
      ...s.items.map((b) => [b.x - 3, b.y - 3, b.x + b.w + 3, b.y + b.h + 3]),
      [-2000, H + 5, W + 2000, H + 19],
    ];
    if (this.item.inlet) {
      const zc = this.item.inlet.y + this.item.inlet.h / 2;
      blocked.push([-60, zc - 5, this.item.inlet.x, zc + 5]);
    }
    blocked.push([rd.gx - 6, H - 2, rd.gx + 6, H + 20]);
    const free = (x, z) => !blocked.some((r) => x > r[0] && x < r[2] && z > r[1] && z < r[3]);
    const palms = [],
      broad = [];
    const add = (x, z, palm) => {
      if (free(x, z)) (palm ? palms : broad).push([x, z, Rn()]);
    };
    // ring outside the fence
    const ring = (x0, z0, x1, z1) => {
      const L = Math.hypot(x1 - x0, z1 - z0),
        n = Math.round(L / 9);
      for (let i = 0; i <= n; i++) {
        const f = i / n;
        add(lerp(x0, x1, f) + (Rn() - 0.5) * 3, lerp(z0, z1, f) + (Rn() - 0.5) * 3, Rn() < 0.55);
      }
    };
    ring(-6, -6, W + 6, -6);
    ring(W + 6, -6, W + 6, H + 6);
    ring(-6, H + 6, W + 6, H + 6);
    ring(-6, -6, -6, H + 6);
    // inside, in the setback strips
    for (let i = 0; i < 90; i++) {
      const x = 2 + Rn() * (W - 4),
        z = 2 + Rn() * (H - 4);
      if (x < s.setback - 1 || x > W - s.setback + 1 || z < s.setback - 1 || z > H - s.setback + 1)
        add(x, z, Rn() < 0.4);
    }
    // river banks
    if (riv)
      for (let z = -200; z < H + 200; z += 11) {
        add(riv.bankE + 3 + Rn() * 4, z + Rn() * 5, true);
        add(riv.bankW - 3 - Rn() * 5, z + Rn() * 5, Rn() < 0.7);
      }
    // countryside
    const cx = W / 2,
      cz = H / 2,
      rad = Math.hypot(W, H) / 2;
    for (let i = 0; i < 520; i++) {
      const a = Rn() * Math.PI * 2,
        d = rad + 15 + Math.pow(Rn(), 1.6) * 480;
      const x = cx + Math.cos(a) * d,
        z = cz + Math.sin(a) * d;
      if (riv && x > riv.bankW - 4 && x < riv.bankE + 2) continue;
      add(x, z, Rn() < 0.45);
    }
    const g = this.group('trees'),
      mat4 = new THREE.Matrix4(),
      q = new THREE.Quaternion(),
      e = new THREE.Euler(),
      col = new THREE.Color();
    const greens = ['#4f8f3a', '#5c9e41', '#3f7d33', '#6aa84a', '#7bb257', '#4a8a45', '#86b85a'];
    if (palms.length) {
      const trunkG = new THREE.CylinderGeometry(0.14, 0.22, 1, 6, 1);
      trunkG.translate(0, 0.5, 0);
      const crownG = frondsGeo();
      const trunk = new THREE.InstancedMesh(trunkG, M.trunk, palms.length),
        crown = new THREE.InstancedMesh(crownG, M.palm, palms.length);
      palms.forEach(([x, z, r], i) => {
        const h = 7 + r * 5,
          tx = (Rn() - 0.5) * 0.25,
          tz = (Rn() - 0.5) * 0.25;
        q.setFromEuler(e.set(tx, 0, tz));
        mat4.compose(V(x, 0, z), q, V(1, h, 1));
        trunk.setMatrixAt(i, mat4);
        const top = V(0, h, 0)
          .applyQuaternion(q)
          .add(V(x, 0, z));
        q.setFromEuler(e.set(tx, r * 6.28, tz));
        const sc = 0.9 + r * 0.45;
        mat4.compose(top, q, V(sc, sc, sc));
        crown.setMatrixAt(i, mat4);
        crown.setColorAt(i, col.set(greens[Math.floor(Rn() * greens.length)]));
      });
      trunk.castShadow = crown.castShadow = true;
      g.add(trunk, crown);
    }
    if (broad.length) {
      const trunkG = new THREE.CylinderGeometry(0.2, 0.32, 1, 6, 1);
      trunkG.translate(0, 0.5, 0);
      const canG = new THREE.IcosahedronGeometry(1, 1);
      const trunk = new THREE.InstancedMesh(trunkG, M.trunk, broad.length),
        can = new THREE.InstancedMesh(canG, M.leaf, broad.length);
      broad.forEach(([x, z, r], i) => {
        const th = 1.8 + r * 2,
          cr = 2.2 + Rn() * 2.8;
        mat4.compose(V(x, 0, z), q.identity(), V(1, th + cr * 0.3, 1));
        trunk.setMatrixAt(i, mat4);
        q.setFromEuler(e.set(0, Rn() * 6.28, 0));
        mat4.compose(V(x, th + cr * 0.7, z), q, V(cr, cr * (0.75 + Rn() * 0.25), cr));
        can.setMatrixAt(i, mat4);
        can.setColorAt(i, col.set(greens[Math.floor(Rn() * greens.length)]));
      });
      trunk.castShadow = can.castShadow = true;
      g.add(trunk, can);
    }
    // distant hills
    const hillG = new THREE.SphereGeometry(1, 20, 10),
      hills = new THREE.Group();
    hills.name = 'hills';
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2 + Rn() * 0.4,
        d = 900 + Rn() * 500;
      const m = new THREE.Mesh(hillG, M.hill);
      const ry = 50 + Rn() * 120;
      m.scale.set(180 + Rn() * 220, ry, 160 + Rn() * 200);
      m.position.set(cx + Math.cos(a) * d, -ry * 0.22, cz + Math.sin(a) * d);
      m.rotation.y = Rn() * 3;
      hills.add(m);
    }
    this.root.add(hills);
  }
  // ---------------------------------------------------------------- flows, strips, lamp glows
  finishFlows() {
    if (!this.flows.length) return;
    const paths = this.flows
      .map((f) => {
        const cum = [0],
          nrm = [];
        for (let i = 0; i < f.pts.length - 1; i++) {
          cum.push(cum[i] + f.pts[i].distanceTo(f.pts[i + 1]));
          const d = f.pts[i + 1].clone().sub(f.pts[i]).setY(0);
          nrm.push(d.lengthSq() > 1e-9 ? V(-d.z, 0, d.x).normalize() : V(0, 0, 0));
        }
        return { ...f, cum, nrm, L: cum[cum.length - 1] };
      })
      .filter((p) => p.L > 0.5);
    const parts = [];
    paths.forEach((p, pi) => {
      const rows = p.band ? Math.max(1, Math.round((p.band * 2) / p.spacing)) : 1,
        n = Math.max(2, Math.floor(p.L / p.spacing)) * rows;
      for (let k = 0; k < n; k++)
        parts.push({
          pi,
          s0: (k / n) * p.L + this.R() * p.spacing,
          u: p.band ? (this.R() * 2 - 1) * p.band : 0,
          seg: 0,
          w: 0.85 + this.R() * 0.3, // flocs are not all the same size
        });
    });
    const N = parts.length,
      pos = new Float32Array(N * 3),
      colA = new Float32Array(N * 3),
      size = new Float32Array(N).fill(1),
      alpha = new Float32Array(N).fill(1),
      c = new THREE.Color();
    parts.forEach((q, i) => {
      c.set(paths[q.pi].look === 'settle' ? SETTLE_COL : FLOW_COLORS[paths[q.pi].key] || '#ffffff');
      colA.set([c.r, c.g, c.b], i * 3);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colA, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    const pts = new THREE.Points(geo, this.M.flowParticles);
    pts.frustumCulled = false;
    pts.name = 'flow';
    pts.renderOrder = 3;
    this.root.add(pts);
    this.flowPoints = pts;
    const tmp = new THREE.Vector3();
    const update = (t) => {
      for (let i = 0; i < N; i++) {
        const q = parts[i],
          p = paths[q.pi],
          s = (q.s0 + t * p.speed) % p.L;
        let k = q.seg;
        if (s < p.cum[k]) k = 0;
        while (k < p.cum.length - 2 && s > p.cum[k + 1]) k++;
        q.seg = k;
        const f = (s - p.cum[k]) / Math.max(1e-6, p.cum[k + 1] - p.cum[k]);
        tmp.copy(p.pts[k]).lerp(p.pts[k + 1], f);
        if (q.u) tmp.addScaledVector(p.nrm[k], q.u);
        pos[i * 3] = tmp.x;
        pos[i * 3 + 1] = tmp.y;
        pos[i * 3 + 2] = tmp.z;
        const g = s / p.L; // 0 at the start of the path, 1 at its end
        if (p.look === 'floc') {
          // pin flocs grow into large, darker flocs along the flocculator
          size[i] = (0.7 + 1.9 * g) * q.w;
          alpha[i] = 1;
          c.copy(FLOC_A).lerp(FLOC_B, g);
          colA[i * 3] = c.r;
          colA[i * 3 + 1] = c.g;
          colA[i * 3 + 2] = c.b;
        } else if (p.look === 'settle') {
          // flocs drop out of sight on their way along the tank; clear water reaches the outlet
          size[i] = (1.35 - 0.6 * g) * q.w;
          alpha[i] = 1 - smooth(0.12, 0.72, g);
        }
      }
      geo.attributes.position.needsUpdate = true;
      geo.attributes.aSize.needsUpdate = true;
      geo.attributes.aAlpha.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
    };
    update(0); // in place also while the animation is paused
    this.anims.push(update);
  }
  finishStrips() {
    const g = this.group('strips');
    this.stripGroup = g;
    for (const [key, s] of Object.entries(this.strips)) {
      if (!s.idx.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(s.pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(s.uv, 2));
      geo.setIndex(s.idx);
      geo.computeVertexNormals();
      const m = new THREE.Mesh(geo, this.M.strip[key] || this.M.strip.sludge);
      m.renderOrder = 1;
      g.add(m);
    }
  }
  finishLamps() {
    if (!this.lamps.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.lamps.flat(), 3));
    const p = new THREE.Points(geo, this.M.lampGlow);
    p.frustumCulled = false;
    p.renderOrder = 4;
    this.root.add(p);
  }
}

/** palm crown: nine drooping fronds around the top of the trunk */
function frondsGeo() {
  const pos = [],
    idx = [],
    L = 4.2,
    segs = 6;
  for (let f = 0; f < 9; f++) {
    const a = (f / 9) * Math.PI * 2,
      ca = Math.cos(a),
      sa = Math.sin(a),
      droop = 1.6 + (f % 3) * 0.35,
      b0 = pos.length / 3;
    for (let k = 0; k <= segs; k++) {
      const s = k / segs,
        x = s * L,
        y = 0.9 * s - droop * s * s,
        w = 0.6 * Math.sin(Math.PI * Math.min(1, s * 1.15)) + 0.04;
      for (const side of [-1, 1]) {
        const px = x,
          pz = side * w,
          py = y - Math.abs(pz) * 0.25;
        pos.push(px * ca - pz * sa, py, px * sa + pz * ca);
      }
    }
    for (let k = 0; k < segs; k++) {
      const i = b0 + k * 2;
      idx.push(i, i + 1, i + 3, i, i + 3, i + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** colour every water surface from the stage colours (season or turbidity changed) */
export function colorWaters(waters, C) {
  for (const m of waters) {
    const { from, to, t } = m.userData.water,
      a = C[from] || C.treated,
      b = C[to] || a,
      col = m.geometry.attributes.color;
    for (let i = 0; i < col.count; i++) {
      const f = t[i] * t[i] * (3 - 2 * t[i]);
      col.setXYZ(i, lerp(a.r, b.r, f), lerp(a.g, b.g, f), lerp(a.b, b.b, f));
    }
    col.needsUpdate = true;
  }
}

/** build the whole plant; returns the scene group, pickable units, animations and water surfaces */
export function buildPlant(spec, M, colors) {
  const p = new Plant(spec, M, colors).build();
  const box = new THREE.Box3();
  for (const u of p.units) box.union(u.box);
  return {
    root: p.root,
    units: p.units,
    anims: p.anims,
    waters: p.waters,
    flowPoints: p.flowPoints,
    strips: p.stripGroup,
    backwash: p.backwashing,
    river: p.river,
    bounds: box,
    dispose() {
      p.root.traverse((o) => {
        if (o.geometry && o.geometry !== RING_GEO) o.geometry.dispose();
      });
      p.ownMats.forEach((m) => m.dispose());
    },
  };
}
