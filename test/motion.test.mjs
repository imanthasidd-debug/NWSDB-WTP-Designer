// Animated process flow diagram: the motions follow the design (src/ui/draw/motion.js) – settling by Hazen's
// overflow rate and the calculated removal, filter level along the head-loss curve then air scour and backwash for
// their design minutes, reservoir level by mass balance, one plant clock for every unit.
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { computeAll } = await import('../src/engine/index.js');
const { SAMPLES } = await import('../src/ui/samples.js');
const { normalise } = await import('../src/ui/store.js');
const M = await import('../src/ui/draw/motion.js');

let pass = 0,
  fail = 0;
const ok = (c, msg) => {
  if (c) pass++;
  else {
    fail++;
    console.error('✗ ' + msg);
  }
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

for (const s of SAMPLES) {
  const p = normalise(s.build());
  const r = computeAll(p);
  const m = M.motionModel(r, { particles: 40 });
  const tag = s.id;
  if (m.sed) {
    const { sed } = m;
    ok(near(sed.hrt, r.sed.hrt * 3600, 1), `${tag}: particles cross the tank in the detention time`);
    ok(
      near(sed.depth / sed.sor, r.sed.hrt, 0.05 * r.sed.hrt),
      `${tag}: overflow rate = depth / detention time (Hazen)`,
    );
    const outs = sed.particles.filter((q) => q.out).length;
    ok(outs === Math.round(40 * (1 - sed.removal)), `${tag}: carried-over share = calculated (${outs}/40)`);
    for (const q of sed.particles) {
      // follow the particle through one pass
      let end = null;
      for (let k = 0; k <= 200; k++) end = M.sedParticle(sed, { ...q, phase: 0 }, (k / 200) * sed.hrt * 0.999);
      if (q.out) ok(end.state !== 'settled', `${tag}: slow particle (vs ${q.vs.toFixed(2)} < SOR) carries over`);
      else ok(end.state === 'settled', `${tag}: fast particle (vs ${q.vs.toFixed(2)} ≥ SOR) settles before the outlet`);
    }
  }
  if (m.floc) {
    ok(near(m.floc.t, r.floc.ttot * 60, 1), `${tag}: flocs pass in the flocculation time`);
    const a = M.flocParticle(m.floc, { phase: 0 }, m.floc.t * 0.1).size,
      b = M.flocParticle(m.floc, { phase: 0 }, m.floc.t * 0.9).size;
    ok(b > a, `${tag}: flocs grow along the flocculator`);
  }
  if (m.filt) {
    const f = m.filt;
    ok(near(f.run / 3600, r.filt.hlCurve.at(-1).t, 0.01), `${tag}: filter run = end of the head-loss curve`);
    ok(near(f.wash, r.filt.inputs.bwMinutes * 60, 1), `${tag}: backwash for its design minutes`);
    const lv = [0.05, 0.3, 0.6, 0.95].map((x) => M.filterState(f, x * f.run).level);
    ok(
      lv.every((v, i) => i === 0 || v >= lv[i - 1]),
      `${tag}: water level rises through the run`,
    );
    ok(
      M.filterState(f, f.run + f.air / 2).phase === (f.air ? 'air' : 'wash'),
      `${tag}: air scour then backwash at run end`,
    );
    ok(M.filterState(f, f.cycle + 1).phase === 'run', `${tag}: next run starts after the wash`);
  }
  if (m.ct) ok(near(m.ct.t, r.dis.hrtNom * 60, 1), `${tag}: tracer takes the contact time`);
  if (m.cwr) {
    const steady = (r.storage.inputs.pumpHours ?? 24) >= 24;
    ok(m.cwr.steady === steady, `${tag}: reservoir level ${steady ? 'steady (pumping 24 h = inflow)' : 'moves'}`);
    ok(near(M.levelAt(m.cwr, 0), M.levelAt(m.cwr, 86400 - 1), 0.01), `${tag}: daily mass balance closes`);
  }
}
// pumping 16 h of 24: the clear water reservoir fills while the pumps are off and draws down while they run
{
  const p = normalise(SAMPLES[0].build());
  p.inputs.storage.pumpHours = 16;
  const r = computeAll(p);
  const m = M.motionModel(r);
  const Q = r.demand.Qd;
  const area = r.storage.V / r.storage.depth;
  ok(
    !m.cwr.steady && near(m.cwr.swing, ((Q / 24) * 8) / area, 0.02),
    `16 h pumping: level swing = 8 h of inflow / plan area (${m.cwr.swing.toFixed(2)} m)`,
  );
}
ok(M.clockText(6 * 3600 + 40 * 60) === 'Day 1 · 06:40' && M.clockText(86400 + 60) === 'Day 2 · 00:01', 'plant clock');
ok(M.TIME_SCALES.some((s) => s.k === 1) && M.TIME_SCALES.every((s, i, a) => !i || s.k > a[i - 1].k), 'time scales');

console.log(`process animation: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
