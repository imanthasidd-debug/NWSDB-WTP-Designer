// Live 3D plant model – what the viewer says about each structure: page to open, design status, key figures and the
// guided-tour captions.  Everything here is read from the design results (plain text, no functions stored).
import { fmt } from '../../core/util.js';
import { worstStatus } from '../../core/calc.js';

const f0 = (v) => fmt(v, 0),
  f1 = (v) => fmt(v, 1),
  f2 = (v) => fmt(v, 2);
const ok = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(+v);
/** [label, value] or null when the value is missing ('–' from fmt) */
const row = (l, v, u = '') =>
  v === null ||
  v === undefined ||
  v === '' ||
  (typeof v === 'number' && !Number.isFinite(v)) ||
  String(v).startsWith('–')
    ? null
    : [l, `${v}${u ? ' ' + u : ''}`];

const INTAKE = {
  riverWell: 'River-bank intake well',
  weir: 'Weir intake',
  tower: 'Intake tower',
  submerged: 'Submerged intake',
  floating: 'Floating intake',
  canal: 'Canal intake',
  wells: 'Tube wells',
};
const FLOC = {
  hbaffle: 'Around-the-end baffled channels',
  vbaffle: 'Over-and-under baffled channels',
  paddle: 'Mechanical paddle flocculators',
};
const SED = {
  rect: 'Rectangular sedimentation tanks',
  circ: 'Circular clarifiers',
  tube: 'Tube-settler clarifiers',
  daf: 'Dissolved-air flotation',
  hrf: 'Horizontal roughing filters',
};
const FILT = { rsf: 'Rapid gravity sand filters', dual: 'Dual-media rapid gravity filters', ssf: 'Slow sand filters' };
const DIS = { gas: 'Chlorine gas', naocl: 'Sodium hypochlorite', bleach: 'Bleaching powder' };

/** structure key → page id and the modules whose checks give its status */
const MAP = {
  intake: { page: 'intake', mods: ['intake'] },
  inlet: { page: 'aeration', mods: ['aeration'], alt: 'hyd' },
  floc: { page: 'floc', mods: ['rapidmix', 'floc'] },
  sed: { page: 'sed', mods: ['sed'] },
  filt: { page: 'filt', mods: ['filt'] },
  ct: { page: 'dis', mods: ['dis'] },
  cwr: { page: 'storage', mods: ['storage'] },
  twp: { page: 'storage', mods: ['storage'] },
  tower: { page: 'storage', mods: [] },
  chem: { page: 'coag', mods: ['coag', 'stab'] },
  chlor: { page: 'dis', mods: ['dis'] },
  sub: { page: 'energy', mods: ['energy'] },
  admin: { page: 'buildings', mods: ['buildings'] },
  rec: { page: 'sludge', mods: ['sludge'] },
  thick: { page: 'sludge', mods: ['sludge'] },
  beds: { page: 'sludge', mods: ['sludge'] },
};

export function pageOf(key, r) {
  const m = MAP[key];
  if (!m) return 'layout';
  if (key === 'inlet' && !r.process?.has?.aeration) return m.alt;
  return m.page;
}
export function statusOf(key, r) {
  const mods = MAP[key]?.mods || [];
  const list = mods.flatMap((k) => (r[k] && r[k].enabled !== false ? r[k].checks || [] : []));
  return list.length ? worstStatus(list) : 'na';
}

/** the process steps in the order water passes through them (only the ones in this plant) */
export function processSteps(r, units) {
  const has = new Set(units.map((u) => u.key));
  const s = [
    { key: 'intake', short: 'Intake' },
    { key: 'inlet', short: r.process?.has?.aeration ? 'Aeration' : 'Inlet' },
    { key: 'floc', short: 'Mix & floc' },
    { key: 'sed', short: r.sed?.type === 'daf' ? 'Flotation' : r.sed?.type === 'hrf' ? 'Roughing' : 'Settling' },
    { key: 'filt', short: 'Filtration' },
    { key: 'ct', short: 'Disinfection' },
    { key: 'cwr', short: 'Storage' },
    { key: 'twp', short: 'Pumping' },
    { key: 'tower', short: 'Supply' },
  ].filter((x) => has.has(x.key));
  s.forEach((x, i) => {
    x.n = i + 1;
    x.status = statusOf(x.key, r);
    x.page = pageOf(x.key, r);
  });
  return s;
}

/** title, one-line description and key figures of a structure */
export function unitInfo(key, r, label) {
  const rows = [];
  let title = label,
    text = '';
  const push = (...x) => rows.push(...x.filter(Boolean));
  const d = r.demand || {};
  try {
    switch (key) {
      case 'intake': {
        const it = r.intake || {},
          p = it.pumps || {};
        title = INTAKE[it.type] || 'Intake';
        text = 'Raw water is drawn from the source through screens and pumped to the inlet works.';
        push(
          row('Design flow', f0(d.Qd), 'm³/d'),
          row('Raw water turbidity', `${f0(r.quality?.turbAvg)} avg · ${f0(r.quality?.turbMax)} peak`, 'NTU'),
          ok(it.Dw) ? row('Well diameter', f1(it.Dw), 'm') : null,
          p.nDuty ? row('Raw-water pumps', `${p.nDuty} duty + ${p.nStandby} standby · ${f0(p.motor)} kW`) : null,
          p.dn ? row('Rising main', `DN ${p.dn} · head ${f1(p.H)} m`) : null,
        );
        break;
      }
      case 'inlet': {
        const a = r.aeration;
        if (r.process?.has?.aeration && a) {
          title = a.type === 'tray' ? 'Inlet & tray aerator' : 'Inlet & cascade aerator';
          text = 'Air is mixed into the water to remove CO₂, iron and taste and odour.';
          push(
            row('Total drop', f2(a.totalH), 'm'),
            row('Dissolved O₂ out', f1(a.Ce), 'mg/L'),
            row('CO₂ removed', f0(a.co2Rem), '%'),
          );
        } else {
          title = 'Inlet works';
          text = 'Raw water arrives here; the flow is measured and the level sets the hydraulic profile.';
        }
        const u = (r.hyd?.units || []).find((x) => x.key === 'inlet');
        if (u) push(row('Water level', f2(u.wl), 'm MSL'));
        push(row('Flow', f0(d.Qh), 'm³/h'));
        break;
      }
      case 'floc': {
        const f = r.floc || {},
          rm = r.rapidmix || {};
        title = 'Rapid mixing & flocculation';
        text = 'Coagulant is mixed in at high energy; slow mixing then grows the particles into flocs.';
        push(
          rm.enabled !== false && rm.type
            ? row(
                'Rapid mix',
                rm.type === 'jump' ? `Hydraulic jump · G ${f0(rm.Gact)} s⁻¹` : `Mechanical · G ${f0(rm.Gact)} s⁻¹`,
              )
            : null,
          row('Coagulant dose', `${f1(r.coag?.Ddes)} mg/L design`),
          f.type ? row('Flocculator', FLOC[f.type] || f.type) : null,
          row('Streams', f.nT),
          row('Detention time', f0(f.ttot), 'min'),
          f.stages?.length ? row('G by stage', f.stages.map((s) => f0(s.Gt ?? s.Ga)).join(' → '), 's⁻¹') : null,
        );
        break;
      }
      case 'sed': {
        const s = r.sed || {};
        title = SED[s.type] || label;
        text =
          s.type === 'daf'
            ? 'Fine air bubbles float the flocs to the surface, where they are skimmed off.'
            : s.type === 'hrf'
              ? 'Water flows through coarse, medium and fine gravel, which holds back the solids.'
              : 'The water moves slowly so the flocs settle to the floor; clear water spills over the launders.';
        push(
          row('Units', s.N),
          s.type === 'circ' ? row('Diameter', f1(s.D), 'm') : s.L ? row('Size', `${f1(s.L)} × ${f1(s.W)} m`) : null,
          ok(s.sorAct) ? row('Surface loading', f1(s.sorAct), 'm³/m²/d') : null,
          ok(s.hrt) ? row('Detention time', f1(s.hrt), 'h') : null,
          row('Settled water', `${f1(s.settledAvg)} avg · ${f1(s.settledPeak)} peak`, 'NTU'),
        );
        break;
      }
      case 'filt': {
        const f = r.filt || {};
        title = FILT[f.type] || 'Filters';
        text =
          f.type === 'ssf'
            ? 'Water passes slowly through sand; a biological layer on top removes pathogens.'
            : 'Water passes down through the sand bed. Each filter is cleaned in turn by air scour and backwash.';
        push(
          row('Filters', f.N),
          ok(f.B) ? row('Bed size', `${f1(f.B)} × ${f1(f.Lb)} m${f.beds > 1 ? ` × ${f.beds}` : ''}`) : null,
          ok(f.rate) ? row('Filtration rate', f2(f.rate), 'm/h') : null,
          f.type !== 'ssf' && ok(f.runAvg) ? row('Filter run', `${f0(f.runAvg)} h avg`) : null,
          row('Filtered water', `${f2(f.filteredAvg)} avg · ${f2(f.filteredPeak)} peak`, 'NTU'),
        );
        break;
      }
      case 'ct': {
        const s = r.dis || {};
        title = 'Chlorine contact tank';
        text = 'Baffled passes give chlorine enough contact time to kill pathogens before storage.';
        push(
          row('Disinfectant', DIS[s.key] || s.key),
          row('Volume', f0(s.V), 'm³'),
          row('Passes', s.nPasses),
          row('Contact time', `${f0(s.hrtNom)} min nominal · T10 ${f0(s.T10)} min`),
          row('CT ratio', f1(s.ratio)),
          row('Chlorine dose', f2(s.totDose), 'mg/L'),
        );
        break;
      }
      case 'cwr': {
        const s = r.storage || {};
        title = 'Clear water reservoir';
        text = 'Covered storage of treated water that balances production and pumping.';
        push(
          row('Volume', f0(s.V), 'm³'),
          row('Water depth', f1(s.depth), 'm'),
          row('Compartments', s.inputs?.cwrCompartments),
        );
        break;
      }
      case 'twp': {
        const p = r.storage?.pumps || {};
        title = 'Treated-water pump house';
        text = 'Pumps lift the treated water to the service reservoir and the distribution system.';
        push(
          p.nDuty ? row('Pumps', `${p.nDuty} duty + ${p.nStandby} standby`) : null,
          row('Motor', f0(p.motor), 'kW each'),
          row('Head', f1(p.H), 'm'),
          p.dn ? row('Delivery main', `DN ${p.dn}`) : null,
        );
        break;
      }
      case 'tower': {
        title = 'Service reservoir';
        text = 'Treated water leaves the plant towards the distribution network (shown for context).';
        push(row('Pumped flow', f0(d.Qh), 'm³/h'), row('Population served', f0(d.design?.served)));
        break;
      }
      case 'chem': {
        const c = r.coag || {};
        title = 'Chemical house';
        text = 'Coagulant and lime are stored, mixed into solution and dosed by pumps.';
        push(
          row('Coagulant dose', `${f1(c.Ddes)} design · ${f1(c.Davg)} avg`, 'mg/L'),
          row('Coagulant use', f0(c.kgDes), 'kg/d max'),
          ok(c.limeDose) && c.limeDose > 0 ? row('Lime for coagulation', f1(c.limeDose), 'mg/L') : null,
          r.stab?.apply ? row('Lime for stabilisation', f1(r.stab.lime), 'mg/L') : null,
          row('Solution tanks', c.inputs?.nTanks),
        );
        break;
      }
      case 'chlor': {
        const s = r.dis || {};
        title = 'Chlorination building';
        text = 'Disinfectant store and dosing equipment.';
        push(
          row('Disinfectant', DIS[s.key] || s.key),
          row('Chlorine use', f0(s.kgD), 'kg/d max'),
          s.key === 'gas' ? row('Chlorinators', `${f0(s.chlorinator)} kg/h`) : null,
          s.key === 'gas' ? row('Cylinders', f1(s.cylPerMonth), 'per month') : null,
        );
        break;
      }
      case 'sub': {
        const e = r.energy || {};
        title = 'Substation & standby generator';
        text = 'Power supply for the whole plant with a standby generator.';
        push(
          row('Transformer', f0(e.tx), 'kVA'),
          row('Generator', f0(e.genKva), 'kVA'),
          row('Energy use', f0(e.kwhD), 'kWh/d'),
          row('Specific energy', f2(e.spec), 'kWh/m³'),
        );
        break;
      }
      case 'admin':
        title = 'Administration & laboratory';
        text = 'Offices, control room and the water-quality laboratory.';
        break;
      case 'work':
        title = 'Workshop & stores';
        text = 'Maintenance workshop and spare-parts store.';
        break;
      case 'guard':
        title = 'Guard house';
        text = 'Main gate and security.';
        break;
      case 'quarters':
        title = label || 'Staff quarters';
        text = 'Housing for operators on shift.';
        break;
      case 'rec': {
        const s = r.sludge || {};
        title = 'Wash-water recovery tank';
        text = 'Used backwash water settles here and the clear water is returned to the inlet.';
        push(row('Volume', f0(s.recTank), 'm³'), row('Return rate', f1(s.recRate), '% of flow'));
        break;
      }
      case 'thick': {
        const t = r.sludge?.thick || {};
        title = 'Sludge thickener';
        text = 'Sludge from the tanks is thickened before it goes to the drying beds.';
        push(row('Units', t.n), row('Diameter', f1(t.D), 'm'), row('Solids', f0(r.sludge?.annualT), 't DS/yr'));
        break;
      }
      case 'beds': {
        const s = r.sludge || {};
        title = 'Sludge drying beds';
        text = 'Thickened sludge dries in the sun; the dry cake is taken away by truck.';
        push(row('Beds', s.nBeds), row('Area each', f0(s.bedArea), 'm²'), row('Cake', f0(s.cakeT), 't/yr'));
        break;
      }
      default:
        break;
    }
  } catch {
    /* incomplete results: show what we have */
  }
  return { title: title || label || key, text, rows, page: pageOf(key, r), status: statusOf(key, r) };
}

/** guided tour: one stop per structure along the water's path, then the support buildings */
export function tourStops(r, units) {
  const order = [
    'intake',
    'inlet',
    'floc',
    'sed',
    'filt',
    'ct',
    'cwr',
    'twp',
    'tower',
    'chem',
    'chlor',
    'thick',
    'beds',
    'admin',
  ];
  const have = new Map(units.map((u) => [u.key, u]));
  return order
    .filter((k) => have.has(k))
    .map((k) => {
      const i = unitInfo(k, r, have.get(k).label);
      return { key: k, title: i.title, text: i.text };
    });
}

/** water stages shown in the legend, with turbidity (average or monsoon peak) */
export function stageTurbidity(r, peak) {
  const q = r.quality || {},
    sd = r.sed?.enabled ? r.sed : null,
    fi = r.filt || {};
  const pick = (a, p) => (peak ? p : a);
  const raw = pick(q.turbAvg, q.turbMax) ?? 10;
  const settled = sd ? pick(sd.settledAvg, sd.settledPeak) : Math.max(raw * 0.25, 1);
  const filtered = pick(fi.filteredAvg, fi.filteredPeak) ?? 0.3;
  return { raw, settled, filtered, treated: Math.min(filtered, 0.2) };
}
