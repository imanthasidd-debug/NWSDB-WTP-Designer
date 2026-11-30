// Helper of test/ratepack.test.mjs: calculates a sample in a fresh process, with the rate pack given (as the screen
// thread receives it from the preload bridge, or as the worker receives it in its name), and prints key results.
//   node test/ratepack-run.mjs <pack.json|-> [screen|worker]
import fs from 'node:fs';
const [src, how = 'screen'] = process.argv.slice(2);
const pack = src && src !== '-' ? JSON.parse(fs.readFileSync(src, 'utf8')) : null;
if (pack && how === 'screen') globalThis.wtp = { ratePack: { pack } };
if (pack && how === 'worker') {
  globalThis.WorkerGlobalScope = function WorkerGlobalScope() {};
  globalThis.name = `wtp-engine ${JSON.stringify({ ratePack: pack })}`;
}
const { RATES, CHEM, RB } = await import('../src/core/ratebook.js');
const { computeAll } = await import('../src/engine/index.js');
const { SAMPLES } = await import('../src/ui/samples.js');
const p = SAMPLES.find((s) => s.id === 'wet').build();
const r = computeAll(p);
console.log(
  JSON.stringify({
    rates: RATES,
    alum: CHEM.alum.v,
    usd: RB.usd,
    short: RB.short,
    defaultUsd: p.inputs.cost.usd,
    capex: r.cost.capex,
    errors: Object.keys(r.errors),
  }),
);
