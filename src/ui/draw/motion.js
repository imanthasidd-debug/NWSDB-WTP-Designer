// Process motion model of the animated process flow diagram (pfd.js). Every timed motion comes from the design
// results and runs on one plant clock: position = f(plant time in seconds). The screen shows the plant at one time
// scale for all units (TIME_SCALES), so relative speeds stay true. Motions that cannot be shown at that scale
// (pipe flow, pumps and mixers turning) are drawn slower than real and are marked "not to time scale" in the legend.
// Pure functions of the results – no DOM; tested by test/motion.test.mjs.

/** time scales: plant seconds per screen second */
export const TIME_SCALES = [
  { k: 1, label: 'Real time' },
  { k: 60, label: '1 s = 1 min' },
  { k: 600, label: '1 s = 10 min' },
  { k: 3600, label: '1 s = 1 h' },
];
/** particle counts per quality setting (Low keeps old office PCs responsive) */
export const QUALITY = { low: 8, medium: 16, high: 28 };

const num = (v, d = 0) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const frac = (x) => x - Math.floor(x);
/** deterministic 0..1 pseudo-random for particle i (same picture every time) */
const rnd = (i, k = 1) => frac(Math.sin(i * 12.9898 + k * 78.233) * 43758.5453);
/** linear interpolation in sorted [[x, y]] */
function interp(pts, x) {
  if (!pts.length) return 0;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++)
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1],
        [x1, y1] = pts[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
    }
  return pts[pts.length - 1][1];
}

/** turbidity in / out of a stage of the design chain */
function chainTurb(r, key, before) {
  const st = Object.fromEntries((r.chain?.stages || []).map((s) => [s.key, s.out]));
  const tin = before.map((k) => st[k]?.turb).find((v) => Number.isFinite(v)) ?? st.raw?.turb;
  return { tin: num(tin, 0), tout: num(st[key]?.turb, 0) };
}

/**
 * The motion model of a design: { sed, floc, filt, ct, cwr, supply } – each null when the unit is not in the plant
 * or its numbers are missing. Times in plant seconds, lengths as fractions of the unit drawing.
 */
export function motionModel(r, { particles = QUALITY.medium } = {}) {
  const m = {};
  // ---- sedimentation: particles cross the tank in the detention time; a particle settling faster than the
  // surface loading rate (Hazen) reaches the floor before the outlet, slower ones carry over the weir. The share
  // carried over is the calculated one (settled / inflow turbidity).
  const sd = r.sed;
  if (sd?.enabled && sd.type !== 'daf' && sd.type !== 'hrf' && num(sd.hrt) > 0 && num(sd.sorAct) > 0) {
    const hrt = num(sd.hrt) * 3600;
    const sor = num(sd.sorAct) / 24; // m/h (overflow rate = depth / detention time)
    const { tin, tout } = chainTurb(r, 'sed', ['floc', 'rapidmix', 'coag', 'aeration', 'intake']);
    const removal = tin > 0 ? clamp(1 - tout / tin, 0, 1) : 0.9;
    const n = particles;
    const nOut = Math.round(n * (1 - removal));
    const ps = Array.from({ length: n }, (_, i) => {
      const out = i < nOut;
      // settling velocity: removed particles settle 1.2–3 × the overflow rate, carried ones 0.1–0.4 ×
      const vs = sor * (out ? 0.1 + 0.3 * rnd(i, 2) : 1.2 + 1.8 * rnd(i, 3));
      return { i, phase: rnd(i, 1), d0: 0.03 + 0.22 * rnd(i, 4), vs, out };
    });
    m.sed = { hrt, depth: num(sd.H, 3), sor, removal, tin, tout, particles: ps };
  }
  // ---- flocculation: water passes the flocculator in the flocculation time; flocs grow from pin-point to visible
  // size on the way; G tapers stage by stage (shown in the tooltip and the stage speeds of paddles)
  const fl = r.floc;
  if (fl?.enabled !== false && num(fl?.ttot) > 0) {
    m.floc = {
      t: num(fl.ttot) * 60,
      stages: (fl.stages || []).map((s) => ({ G: num(s.Ga ?? s.Gt), t: num(s.t) * 60 })),
      particles: Array.from({ length: Math.max(4, Math.round(particles * 0.6)) }, (_, i) => ({
        i,
        phase: i / Math.max(4, Math.round(particles * 0.6)),
      })),
    };
  }
  // ---- rapid gravity filter: the water level above the media rises with the head loss through the run (head-loss
  // curve), then air scour and backwash for their design minutes, and the run starts again
  const fi = r.filt;
  const hl = Array.isArray(fi?.hlCurve) ? fi.hlCurve.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.h)) : [];
  if (fi && fi.type !== 'ssf' && hl.length > 1) {
    const h0 = hl[0].h,
      h1 = Math.max(...hl.map((p) => p.h));
    const run = hl[hl.length - 1].t * 3600;
    const air = /air/.test(String(fi.inputs?.bwMethod || '')) ? num(fi.inputs?.airMinutes) * 60 : 0;
    const wash = num(fi.inputs?.bwMinutes, 8) * 60;
    m.filt = {
      run,
      air,
      wash,
      cycle: run + air + wash,
      headloss: h1,
      rate: num(fi.rate),
      level: hl.map((p) => [(p.t * 3600) / run, h1 > h0 ? (p.h - h0) / (h1 - h0) : 0]),
    };
  }
  // ---- chlorine contact tank: water takes the nominal contact time through the baffled passes; T10 is when the
  // first 10 % leaves (CT credit)
  const dis = r.dis;
  if (dis?.footprint && num(dis.hrtNom) > 0)
    m.ct = { t: num(dis.hrtNom) * 60, t10: num(dis.T10) * 60, dose: num(dis.totDose), residual: num(dis.C) };
  // ---- clear water reservoir: mass balance of the constant plant output and the treated-water pumping hours
  const st = r.storage;
  if (st && num(st.V) > 0) {
    const Qh = num(r.demand?.Qd) / 24;
    const hours = clamp(num(st.inputs?.pumpHours, 24), 1, 24);
    const start = num(st.inputs?.pumpStart, 0);
    const pumping = (h) => frac((h - start) / 24) * 24 < hours;
    const area = num(st.V) / Math.max(0.5, num(st.depth, 4));
    const out = (num(r.demand?.Qd) / hours) * 1; // m³/h while pumping
    let S = 0;
    const pts = [[0, 0]];
    for (let h = 0; h < 24; h++) {
      S += Qh - (pumping(h + 0.5) ? out : 0);
      pts.push([h + 1, S]);
    }
    const lo = Math.min(...pts.map((p) => p[1])),
      hi = Math.max(...pts.map((p) => p[1]));
    const swing = (hi - lo) / area; // m of level change over the day
    const depth = num(st.depth, 4);
    // level as a fraction of the storage depth: the reservoir is full (TWL) at the day's highest point and draws
    // down by the mass balance from there; pumping round the clock at the inflow rate keeps it steady at TWL
    m.cwr = {
      day: 86400,
      swing,
      steady: swing < 0.01,
      level: pts.map(([h, s]) => [h / 24, clamp(1 - (hi - s) / area / depth, 0, 1)]),
    };
    // service reservoir: supply − demand mass curve (balancing volume), level as a fraction of its operating range
    const mc = Array.isArray(st.mass) ? st.mass : [];
    if (mc.length > 2) {
      const d = mc.map((p) => num(p.S) - num(p.D));
      const a = Math.min(...d),
        b = Math.max(...d);
      m.supply = { day: 86400, level: mc.map((p, i) => [num(p.h) / 24, b > a ? (d[i] - a) / (b - a) : 0.5]) };
    }
  }
  return m;
}

/** position of a settling particle at plant time t → { u: along the tank 0..1, d: depth 0..1, state } */
export function sedParticle(sed, p, t) {
  const u = frac(t / sed.hrt + p.phase);
  const fall = (p.vs / 3600) * u * sed.hrt; // m fallen since the inlet
  const d = p.d0 + fall / sed.depth;
  if (d >= 1) {
    // reached the sludge zone: stays where it landed (x where it reached the floor) for the rest of the cycle
    const uLand = ((1 - p.d0) * sed.depth) / (p.vs / 3600) / sed.hrt;
    return { u: uLand, d: 1, state: 'settled' };
  }
  return { u, d, state: u > 0.97 ? 'out' : 'moving' };
}
/** floc particle at plant time t → { u: along the flow path 0..1, size: 0..1 (pin-point → floc) } */
export function flocParticle(floc, p, t) {
  const u = frac(t / floc.t + p.phase);
  return { u, size: Math.pow(u, 0.7) };
}
/** filter state at plant time t → { phase: 'run'|'air'|'wash', level: 0..1 water rise above the clean-bed level, f } */
export function filterState(filt, t) {
  const c = ((t % filt.cycle) + filt.cycle) % filt.cycle;
  if (c < filt.run) return { phase: 'run', level: interp(filt.level, c / filt.run), f: c / filt.run };
  if (c < filt.run + filt.air) return { phase: 'air', level: 0, f: (c - filt.run) / Math.max(1, filt.air) };
  return { phase: 'wash', level: 0, f: (c - filt.run - filt.air) / Math.max(1, filt.wash) };
}
/** level 0..1 of a reservoir model { day, level } at plant time t */
export const levelAt = (res, t) => interp(res.level, frac(t / res.day));
/** tracer position 0..1 along the contact tank path at plant time t */
export const tracerAt = (ct, t, phase = 0) => frac(t / ct.t + phase);

/** plant clock text: day and time (e.g. "Day 1 · 06:40") */
export function clockText(t) {
  const s = Math.max(0, Math.floor(t));
  const day = Math.floor(s / 86400) + 1;
  const hh = String(Math.floor((s % 86400) / 3600)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  return `Day ${day} · ${hh}:${mm}`;
}
