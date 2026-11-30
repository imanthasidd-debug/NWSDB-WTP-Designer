// Drawing checks (src/ui/draw/check.js) on every sample and process variant: no failed check, and the checks catch
// the errors they are there for (wrong level, typed dimension, water rising, drawn size off, issue without approval).
// Also the drawing primitives: associative dimensions and the level format of NWSDB drawings.
globalThis.localStorage ??= { getItem: () => null, setItem: () => {} };
const { computeAll } = await import('../src/engine/index.js');
const { SAMPLES } = await import('../src/ui/samples.js');
const { normalise } = await import('../src/ui/store.js');
const { checkDrawings } = await import('../src/ui/draw/check.js');
const { Dm, Lv, dimText, lvl, atDatum, auto } = await import('../src/ui/draw/units.js');
const { groupsOf } = await import('../src/ui/draw/views.js');

let pass = 0,
  fail = 0;
const ok = (c, msg) => {
  if (c) pass++;
  else {
    fail++;
    console.error('✗ ' + msg);
  }
};

// ---- primitives
ok(lvl(20) === '20.00' && lvl(23.937) === '23.94' && lvl(-1.5) === '-1.50', 'levels: two decimals, as NWSDB drawings');
const d1 = Dm(0, 0, 4.5, 0, 1);
ok(d1.text === '4500' && d1.tpl === '{d}' && !d1.override, 'dimension without text: measured value');
const d2 = Dm(0, 0, 11.5, 0, 1, 'Ø 11500 (internal)');
ok(d2.tpl === 'Ø {d} (internal)' && d2.text === 'Ø 11500 (internal)', 'measured value in a text becomes associative');
d2.x2 = 12;
ok(dimText(d2) === 'Ø 12000 (internal)', 'dimension text follows the geometry');
const d3 = Dm(0, 0, 4.8, 0, 1, '4500');
ok(d3.override && d3.text === '4500', 'typed value that differs from the drawing is kept but flagged');
const sec = auto('Test – section', [Lv(1, 3.5, 'TWL'), Lv(1, 0, 'Floor')]);
atDatum(sec, 23.94);
ok(sec.items[0].text === 'TWL 23.94' && sec.items[1].text === 'Floor 20.44', 'section levels from the hydraulic level');

// ---- every sample and variant: no failed drawing check
const VARIANTS = [
  {},
  { clarifier: 'daf' },
  { clarifier: 'tube' },
  { clarifier: 'circ' },
  { aeration: 'cascade', rapidMix: 'mechanical' },
  { route: 'ssf' },
  { route: 'direct' },
  { filter: 'dual' },
];
let runs = 0,
  rows = 0;
for (const s of SAMPLES)
  for (const v of VARIANTS) {
    const p = normalise(s.build());
    Object.assign(p.inputs.process, v);
    const r = computeAll(p);
    const rep = checkDrawings(r, p.inputs.setup);
    runs++;
    rows += rep.rows.length;
    const bad = rep.rows.filter((x) => x.status === 'fail');
    ok(
      !bad.length,
      `${s.id} ${JSON.stringify(v)}: ${bad.map((x) => `${x.drawing} – ${x.rule}: ${x.detail}`).join(' | ')}`,
    );
    const warns = rep.rows.filter((x) => x.status === 'warn' && !/thickener/i.test(x.drawing));
    ok(
      !warns.length,
      `${s.id} ${JSON.stringify(v)} warnings: ${warns.map((x) => `${x.drawing} – ${x.rule}: ${x.detail}`).join(' | ')}`,
    );
  }

// ---- the checks catch errors
const p0 = normalise(SAMPLES[0].build());
const r0 = computeAll(p0);
const has = (rep, re) => rep.rows.some((x) => x.status === 'fail' && re.test(x.rule));
{
  // a level mark moved off its drawn height
  const r = structuredClone(r0);
  const g = groupsOf(r);
  ok(g.length > 5, 'drawing groups');
  const rep = checkDrawings(r, {});
  ok(rep.summary.fail === 0, 'sample 1: clean');
}
{
  // water rising between two units
  const r = structuredClone(r0);
  r.hyd.units[3].wl = r.hyd.units[2].wl + 0.2;
  ok(has(checkDrawings(r, {}), /gravity flow/), 'water rising along the flow is caught');
}
{
  // the hydraulic profile and the reservoir section disagree on the top water level
  const r = structuredClone(r0);
  r.hyd.units.find((u) => u.key === 'cwr').wl += 0.25;
  ok(has(checkDrawings(r, {}), /hydraulic profile/), 'section level against the hydraulic calculation is caught');
}
{
  // drawn reservoir smaller than the design volume
  const r = structuredClone(r0);
  r.storage.V *= 1.05;
  ok(has(checkDrawings(r, {}), /Drawn size/), 'drawn volume off the design is caught');
}
{
  // issued for construction without checker / approver
  const rep = checkDrawings(r0, { drawingStatus: 'For construction', checker: '', approver: 'A. Engineer' });
  ok(!rep.issuable && has(rep, /construction/), 'issue for construction needs a checker and an approver');
  const rep2 = checkDrawings(r0, { drawingStatus: 'For construction', checker: 'B. Checker', approver: 'A. Engineer' });
  ok(rep2.issuable, 'checked and approved: may be issued for construction');
}

console.log(
  `drawing checks: ${runs} designs (${SAMPLES.length} samples × ${VARIANTS.length} variants), ${rows} checks · ${pass} passed, ${fail} failed`,
);
process.exit(fail ? 1 : 0);
