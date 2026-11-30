// Drawing check report: every drawing of the set is checked against the design model before it is issued.
// Rules (accuracy first):
//   1. dimensions are measured from the geometry (a typed value is an override and is flagged)
//   2. on a section or profile, every level mark sits at its own level (one datum per drawing)
//   3. water levels on the unit sections are the levels of the hydraulic calculation (same level on every drawing)
//   4. water never rises along the gravity flow (hydraulic profile)
//   5. drawn plan areas and volumes match the design within 1 %
//   6. sheets use a standard scale
//   7. the title block names the checker and approver before a sheet is issued for construction
// Pure functions of the results and the drawing model – used by the Drawings page, the drawings ZIP, the A3 pack
// (title strip) and test/drawings.test.mjs.
import { fmt } from '../../core/util.js';
import { dimLength, dimText, lvl, mm } from './units.js';
import { groupsOf } from './views.js';
import { STANDARD_SCALES, chooseScale } from './sheet.js';

const TOL_LEVEL = 0.005; // m – levels are shown to 10 mm (2 decimals)
const TOL_QTY = 0.01; // 1 % – drawn area / volume against the design
const isPlanLike = (dw) => /plan|layout|arrangement|3D|isometric/i.test(dw.title || '') || dw.composite || dw.nts;
const pct = (a, b) => (Math.abs(b) > 1e-9 ? ((a - b) / b) * 100 : 0);

/** all items of a drawing, including grouped ones */
function items(dw) {
  const out = [];
  const walk = (list) => {
    for (const it of list || []) {
      out.push(it);
      if (it.items) walk(it.items);
    }
  };
  walk(dw?.items);
  return out;
}

/** design value for a tagged quantity (q) of a plan drawing: [label, drawn, design, unit] or null */
function quantity(q, list, r) {
  const area = list.reduce((s, it) => s + it.w * it.h, 0);
  if (q === 'sed.tank' && r.sed)
    return [`Tank surface area (each, ${list.length} drawn)`, area / list.length, r.sed.A, 'm²'];
  if (q === 'filt.bed' && r.filt) return ['Filter bed area (one filter)', area, r.filt.Af, 'm²'];
  if (q === 'filt.ssf' && r.filt)
    return [`Filter bed area (each, ${list.length} drawn)`, area / list.length, r.filt.Af, 'm²'];
  if (q === 'ct.pass' && r.dis) return ['Contact tank volume', area * r.dis.inputs.depth, r.dis.V, 'm³'];
  if (q === 'cwr.comp' && r.storage) return ['Reservoir volume', area * r.storage.depth, r.storage.V, 'm³'];
  return null;
}

/** the hydraulic level a level mark of a unit section must show, or null */
function hydraulicLevel(key, label, r) {
  const h = r.hyd;
  const u = h?.units?.find((x) => x.key === key);
  if (/^GL$/.test(label)) return h?.GL ?? null;
  if (!u) return null;
  if (key === 'cwr' && /^LWL$/.test(label)) return h.cwrLWL;
  if (key === 'filt' && /^Outlet weir/.test(label)) return h.crest ?? null;
  if (key === 'filt' && /^(Media|Sand)$/.test(label)) return h.sandTop ?? null;
  if (/^(TWL|WL|Max WL)$/.test(label)) return key === 'floc' ? (u.wlOut ?? u.wl) : u.wl;
  if (key === 'cwr' && /^Floor$/.test(label)) return h.cwrLWL - 0.3;
  return null;
}

/**
 * Check every drawing of the design → { rows: [{ drawing, rule, status, detail }], summary: { pass, warn, fail },
 * issuable }. `setup` (Project setup) adds the title-block rule.
 */
export function checkDrawings(r, setup = {}) {
  const rows = [];
  const add = (drawing, rule, status, detail = '') => rows.push({ drawing, rule, status, detail });
  let groups = [];
  try {
    groups = groupsOf(r);
  } catch (e) {
    add('All drawings', 'Drawings can be made from the design', 'fail', String(e?.message || e));
  }
  for (const g of groups)
    for (const v of g.views) {
      const dw = v.dw;
      if (!dw?.items) continue;
      const name = dw.title || `${g.title} – ${v.label}`;
      const all = items(dw);
      // 1 – dimensions
      const dims = all.filter((it) => it.t === 'dim');
      const typed = dims.filter((it) => it.override);
      const wrong = dims.filter((it) => it.tpl && dimText(it) !== it.text);
      if (wrong.length)
        add(
          name,
          'Dimensions measured from the geometry',
          'fail',
          wrong.map((it) => `"${it.text}" ≠ ${mm(dimLength(it))}`).join('; '),
        );
      else if (typed.length)
        add(
          name,
          'Dimensions measured from the geometry',
          'warn',
          `typed value: ${typed.map((it) => `"${it.text}" (drawn ${mm(dimLength(it))})`).join('; ')}`,
        );
      else if (dims.length) add(name, 'Dimensions measured from the geometry', 'pass', `${dims.length} dimensions`);
      // 2 – levels at their own height (sections and profiles)
      const lv = all.filter((it) => it.t === 'level' && Number.isFinite(it.z));
      if (lv.length && !isPlanLike(dw) && !dw.relative) {
        const k = dw.levelMap?.k || 1;
        const z0 = dw.levelMap ? dw.levelMap.z0 : lv[0].z - lv[0].y;
        const off = lv.filter((it) => Math.abs(z0 + it.y / k - it.z) > TOL_LEVEL);
        add(
          name,
          'Level marks drawn at their own level',
          off.length ? 'fail' : 'pass',
          off.length
            ? off.map((it) => `${it.text} drawn at ${lvl(z0 + it.y / k)}`).join('; ')
            : `${lv.length} levels${k !== 1 ? ` (vertical exaggeration ×${fmt(k, 1)})` : ''}`,
        );
      }
      // 3 – the same level on every drawing: unit sections against the hydraulic calculation
      if (lv.length && !dw.nts) {
        const bad = [];
        let n = 0;
        for (const it of lv) {
          const key = it.unit || g.key;
          const want = hydraulicLevel(key, it.label || '', r);
          if (want === null || !Number.isFinite(want)) continue;
          n++;
          if (Math.abs(want - it.z) > TOL_LEVEL) bad.push(`${it.text} – hydraulic calculation ${lvl(want)}`);
        }
        if (n)
          add(
            name,
            'Levels agree with the hydraulic profile',
            bad.length ? 'fail' : 'pass',
            bad.join('; ') || `${n} levels`,
          );
      }
      if (dw.relative)
        add(name, 'Levels in m above MSL', 'warn', 'not on the hydraulic profile: levels given from the floor');
      // 5 – drawn quantities against the design
      const tagged = {};
      for (const it of all) if (it.t === 'rect' && it.q) (tagged[it.q] ||= []).push(it);
      if (!dw.composite)
        for (const [q, list] of Object.entries(tagged)) {
          const v5 = quantity(q, list, r);
          if (!v5) continue;
          const [label, drawn, design, unit] = v5;
          const d = pct(drawn, design);
          add(
            name,
            'Drawn size matches the design',
            Math.abs(d) <= TOL_QTY * 100 ? 'pass' : 'fail',
            `${label}: drawn ${fmt(drawn, 1)} ${unit}, design ${fmt(design, 1)} ${unit} (${d >= 0 ? '+' : ''}${fmt(d, 2)} %)`,
          );
        }
      // 6 – standard scale on the A3 sheet
      if (!dw.nts && dw.bounds && Number.isFinite(dw.bounds.x0)) {
        const sc = chooseScale(dw);
        add(name, 'Standard scale on A3', STANDARD_SCALES.includes(sc) ? 'pass' : 'warn', `1:${sc}`);
      }
    }
  // 4 – gravity flow: water never rises from one unit to the next
  const us = r.hyd?.units || [];
  if (us.length) {
    const bad = [];
    us.forEach((u, i) => {
      if (u.wlOut !== undefined && u.wlOut > u.wl + 0.001)
        bad.push(`${u.name}: outlet ${lvl(u.wlOut)} above inlet ${lvl(u.wl)}`);
      const nx = us[i + 1];
      if (nx && nx.wl > (u.wlOut ?? u.wl) + 0.001)
        bad.push(`${nx.name} ${lvl(nx.wl)} above ${u.name} ${lvl(u.wlOut ?? u.wl)}`);
    });
    add(
      'Hydraulic profile',
      'Water level falls along the gravity flow',
      bad.length ? 'fail' : 'pass',
      bad.join('; ') || `${us.length} units, ${fmt(r.hyd.totalHead, 2)} m total head`,
    );
  }
  const summary = { pass: 0, warn: 0, fail: 0 };
  for (const x of rows) summary[x.status]++;
  // 7 – issue for construction only when every check passes and the drawings were checked and approved
  const forConstruction = /construction/i.test(setup.drawingStatus || '');
  const missing = ['checker', 'approver'].filter((k) => !String(setup[k] || '').trim());
  const issuable = !summary.fail && !missing.length;
  if (forConstruction)
    rows.push({
      drawing: 'Title block',
      rule: 'Issued for construction',
      status: issuable ? 'pass' : 'fail',
      detail: issuable
        ? 'all checks passed; checked and approved'
        : [
            summary.fail ? `${summary.fail} failed checks` : '',
            missing.length ? `no ${missing.join(' / ')} in Project setup` : '',
          ]
            .filter(Boolean)
            .join(' · '),
    });
  if (forConstruction) summary[issuable ? 'pass' : 'fail']++;
  return { rows, summary, issuable, forConstruction };
}

const cache = new WeakMap();
/** the report for these results (computed once per calculation) */
export function drawingReport(r, setup = {}) {
  const key = JSON.stringify([setup.drawingStatus, setup.checker, setup.approver]);
  const hit = cache.get(r);
  if (hit && hit.key === key) return hit.rep;
  const rep = checkDrawings(r, setup);
  cache.set(r, { key, rep });
  return rep;
}

/** the report as CSV rows (drawings ZIP) */
export const checkRows = (rep) => [
  ['Drawing', 'Check', 'Result', 'Detail'],
  ...rep.rows.map((x) => [x.drawing, x.rule, x.status.toUpperCase(), x.detail]),
];
