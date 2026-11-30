// Engine contract (CLAUDE.md): a design step may only read the results of the steps before it in MODULES, must not
// change its inputs, the criteria or any module's DEFAULTS, and returns plain data. Checked on every sample with
// several process variants. Also pins the DXF writer library that src/ui/draw/dxf.js works around.
import fs from 'node:fs';
import { MODULES, computeAll } from '../src/engine/index.js';
import { SAMPLES } from '../src/ui/samples.js';

let pass = 0,
  fail = 0;
const ok = (c, msg) => {
  if (c) pass++;
  else {
    fail++;
    console.error('✗ ' + msg);
  }
};
const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};
// module DEFAULTS are shared by every project: a step that writes into them would leak values between projects
for (const [, m] of MODULES) if (m.DEFAULTS) deepFreeze(m.DEFAULTS);

const keys = new Set(MODULES.map(([k]) => k));
const VARIANTS = [
  {},
  { clarifier: 'daf' },
  { clarifier: 'tube' },
  { aeration: 'cascade', rapidMix: 'mechanical' },
  { aeration: 'tray' },
  { route: 'ssf' },
  { route: 'direct' },
  { filter: 'dual' },
];
let runs = 0;
for (const s of SAMPLES)
  for (const v of VARIANTS) {
    const p = s.build();
    Object.assign(p.inputs.process, v);
    deepFreeze(p.inputs);
    deepFreeze(p.criteria);
    const done = new Set();
    let cur = null;
    const early = new Set();
    const r = computeAll(p, {
      onModule: (k) => {
        if (cur) done.add(cur);
        cur = k;
      },
      wrapRes: (raw) =>
        new Proxy(raw, {
          get(t, k) {
            if (typeof k === 'string' && keys.has(k) && k !== cur && !done.has(k)) early.add(`${cur} reads ${k}`);
            return t[k];
          },
        }),
    });
    runs++;
    const tag = `${s.id} ${JSON.stringify(v)}`;
    ok(!early.size, `${tag}: a step reads a later step – ${[...early].join(', ')}`);
    const errs = Object.entries(r.errors || {});
    ok(
      !errs.length,
      `${tag}: errors (a step changes frozen inputs or DEFAULTS?) – ${errs.map(([k, e]) => `${k}: ${String(e).split('\n')[0]}`).join('; ')}`,
    );
    let cloneErr = null;
    try {
      structuredClone(r);
    } catch (e) {
      cloneErr = e.message;
    }
    ok(!cloneErr, `${tag}: results are not plain data – ${cloneErr}`);
  }

// the DXF writer: dxf.js sets layer line weights by overriding the library's layer output and avoids its hatch
// patterns; both depend on this exact version – after an upgrade re-run test/validate_dxf.py, then update the pin
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lib = JSON.parse(
  fs.readFileSync(new URL('../node_modules/@tarikjabiri/dxf/package.json', import.meta.url), 'utf8'),
);
ok(
  pkg.devDependencies['@tarikjabiri/dxf'] === '2.10.1' && lib.version === '2.10.1',
  `@tarikjabiri/dxf must stay at 2.10.1 (installed ${lib.version}) unless dxf.js is re-checked`,
);

console.log(
  `engine contract: ${runs} runs (${SAMPLES.length} samples × ${VARIANTS.length} variants) · ${pass} passed, ${fail} failed`,
);
process.exit(fail ? 1 : 0);
