// Self-test of the desktop program on this computer: `NWSDB WTP Designer.exe --self-test=<result.json>`.
// The main process opens a hidden window (no crash recovery, backups or recent files are touched); this module runs the
// checks below, sends the result back and the program exits 0 when all passed, 1 when not (electron/main.js).
// Used by the Windows CI job after installing the program, and by IT on a PC where something does not work.
import { computeAll } from '../engine/index.js';
import { RATES } from '../core/ratebook.js';
import { SAMPLES } from './samples.js';
import { PAGES } from './pages/registry.js';
import { buildReport } from './report.js';
import { buildWorkbook } from './xlsx.js';
import { packSheets } from './draw/pack.js';
import { navigate, normalise, projectFileText, setProject, store, workerCalc } from './store.js';
import { errorCount, lastErrors } from './diag.js';
import { VERSION } from './version.js';

const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

export async function runSelfTest() {
  const t0 = performance.now();
  const checks = [];
  const step = async (name, fn) => {
    const t = performance.now();
    try {
      const detail = await fn();
      checks.push({ name, ok: true, detail: String(detail ?? ''), ms: Math.round(performance.now() - t) });
    } catch (e) {
      checks.push({
        name,
        ok: false,
        detail: String(e?.message || e).slice(0, 400),
        ms: Math.round(performance.now() - t),
      });
    }
  };
  const need = (c, msg) => {
    if (!c) throw new Error(msg);
  };
  const capex = {};
  for (const s of SAMPLES)
    await step(`calculate sample "${s.title}"`, () => {
      const r = computeAll(normalise(s.build()));
      const errs = Object.keys(r.errors || {});
      need(!errs.length, `errors in ${errs.join(', ')}`);
      capex[s.id] = r.cost?.capex;
      return `${Math.round(r.demand.Qd)} m³/d · ${r.summary.fail} failing checks`;
    });
  await step('calculation worker (background thread)', async () => {
    const s = SAMPLES[0];
    const r = await workerCalc(normalise(s.build()));
    need(r.cost?.capex === capex[s.id], `worker result differs (${r.cost?.capex} vs ${capex[s.id]})`);
    return 'same result as the screen thread';
  });
  await step('every page opens', async () => {
    setProject(SAMPLES[0].build(), null);
    const before = errorCount();
    for (const p of PAGES) {
      navigate(p.id);
      await frame();
    }
    navigate('dashboard');
    need(errorCount() === before, lastErrors(3).join(' | '));
    return `${PAGES.length} pages`;
  });
  let html = '';
  await step('design report', () => {
    html = buildReport();
    need(html.length > 50000 && html.includes('<section'), 'report too short');
    return `${Math.round(html.length / 1024)} kB HTML`;
  });
  await step('report as PDF (printing)', async () => {
    const r = await window.wtp.selfTestPdf(html);
    need(r?.pdf && r.bytes > 50000, `PDF not made (${JSON.stringify(r)})`);
    return `${Math.round(r.bytes / 1024)} kB`;
  });
  await step('Excel workbook', async () => {
    const d = new Uint8Array(await buildWorkbook());
    need(d.length > 10000 && d[0] === 0x50 && d[1] === 0x4b, 'not a workbook');
    return `${Math.round(d.length / 1024)} kB`;
  });
  await step('drawings (SVG + DXF)', () => {
    const sheets = packSheets(store.results, store.project);
    need(sheets.length > 10, `${sheets.length} sheets`);
    need(
      sheets.every((s) => s.svg.startsWith('<svg')),
      'an SVG sheet is not valid',
    );
    const dxf = sheets.filter((s) => s.dxf);
    need(
      dxf.length > 5 && dxf.every((s) => s.dxf.includes('SECTION') && s.dxf.trim().endsWith('EOF')),
      'a DXF is not valid',
    );
    return `${sheets.length} sheets, ${dxf.length} DXF`;
  });
  await step('save and read back on this disk (Unicode folder)', async () => {
    const r = await window.wtp.selfTestFiles(projectFileText());
    need(r?.ok, r?.error || 'saved file differs or no .bak');
    return 'saved twice, .bak kept, read back';
  });
  await step('rates', () => {
    need(!RATES.problems.length, RATES.problems.join('; '));
    return RATES.id;
  });
  const res = {
    ok: checks.every((c) => c.ok),
    version: VERSION,
    rates: RATES.id,
    screen: `${screen.width}×${screen.height} @${devicePixelRatio}`,
    ms: Math.round(performance.now() - t0),
    checks,
  };
  window.wtp.selfTestDone(res);
  return res;
}
