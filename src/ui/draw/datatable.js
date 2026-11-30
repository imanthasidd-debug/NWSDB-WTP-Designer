// Design data table of a unit drawing (notes band of the A3 sheet): design flow, sizes and loadings of the unit,
// every value taken from the design results – the same numbers as the calculation sheets.
import { fmt } from '../../core/util.js';
import { lvl } from './units.js';

const num = (v, dp = 1) => (v !== null && v !== undefined && v !== '' && Number.isFinite(+v) ? fmt(+v, dp) : null);
const row = (label, v, unit = '') =>
  v === null || v === undefined || v === '' ? null : [label, unit ? `${v} ${unit}` : v];

/** rows [label, value] for the drawing's unit (dw.unit = drawing group key); [] for other drawings */
export function designData(r, dw) {
  if (!r || !dw || dw.nts) return [];
  const Qd = num(r.demand?.Qd, 0);
  const flow = row('Design flow (plant)', Qd, 'm³/d');
  const sd = r.sed,
    fi = r.filt,
    dis = r.dis,
    st = r.storage,
    fl = r.floc,
    rm = r.rapidmix,
    ik = r.intake,
    hy = r.hyd,
    wl = (k) => hy?.units?.find((u) => u.key === k)?.wl;
  const rows = {
    intake: () => [
      flow,
      row('Raw-water pumps', ik?.pumps?.n ? `${ik.pumps.n}` : null),
      row('Pump head', num(ik?.pumps?.H, 1), 'm'),
      row('Pump power (each)', num(ik?.kw, 0), 'kW'),
      row('Rising main', ik?.pumps?.dn ? `DN ${ik.pumps.dn}` : null),
    ],
    rm: () => [
      flow,
      row('Velocity gradient G', num(rm?.Gact ?? rm?.G, 0), 's⁻¹'),
      row('Mixing time', num(rm?.tAct, 1), 's'),
      row('Head loss', num(rm?.headloss, 2), 'm'),
      row('Inlet water level', lvl(wl('rm')), 'm MSL'),
    ],
    floc: () => [
      flow,
      row('Trains', fl?.nT ? `${fl.nT}` : null),
      row('Flocculation time', num(fl?.ttot, 1), 'min'),
      row('Gt', num(fl?.Gt, 0)),
      row('Water depth', num(fl?.H, 2), 'm'),
      row('Head loss', num(fl?.headloss, 3), 'm'),
      row('Inlet water level', lvl(wl('floc')), 'm MSL'),
    ],
    sed: () =>
      sd?.type === 'hrf'
        ? [flow, row('Units', sd?.N ? `${sd.N}` : null), row('Top water level', lvl(wl('sed')), 'm MSL')]
        : [
            flow,
            row('Tanks', sd?.N ? `${sd.N}` : null),
            row('Size (each)', sd?.L && sd?.W ? `${fmt(sd.L, 1)} × ${fmt(sd.W, 1)} m` : null),
            row('Water depth', num(sd?.H, 2), 'm'),
            row('Surface loading', num(sd?.sorAct, 1), 'm³/m²·d'),
            row('Detention time', num(sd?.hrt, 2), 'h'),
            row('Weir loading', num(sd?.weirLoadAct, 0), 'm³/m·d'),
            row('Top water level', lvl(wl('sed')), 'm MSL'),
          ],
    filt: () => [
      flow,
      row(fi?.type === 'ssf' ? 'Beds' : 'Filters', fi?.N ? `${fi.N}` : null),
      row('Bed area (each)', num(fi?.Af, 1), 'm²'),
      row('Filtration rate', num(fi?.rate, 2), 'm/h'),
      row('Rate, one filter out', num(fi?.rateOne, 2), 'm/h'),
      row('Media depth', num(fi?.Ltot, 2), 'm'),
      row('Max water level', lvl(wl('filt')), 'm MSL'),
    ],
    ct: () => [
      flow,
      row('Volume', num(dis?.V, 0), 'm³'),
      row('Passes', dis?.nPasses ? `${dis.nPasses}` : null),
      row('Water depth', num(dis?.inputs?.depth, 2), 'm'),
      row('CT provided / required', num(dis?.ratio, 2)),
      row('Chlorine dose', num(dis?.totDose, 2), 'mg/L'),
      row('Top water level', lvl(wl('ct')), 'm MSL'),
    ],
    cwr: () => [
      flow,
      row('Volume', num(st?.V, 0), 'm³'),
      row('Compartments', st?.inputs?.cwrCompartments ? `${st.inputs.cwrCompartments}` : null),
      row('Storage depth', num(st?.depth, 2), 'm'),
      row('TWL / LWL', hy?.cwrTWL !== undefined ? `${lvl(hy.cwrTWL)} / ${lvl(hy.cwrLWL)}` : null, 'm MSL'),
    ],
    hyd: () => [
      flow,
      row('Inlet water level', lvl(hy?.inletWL), 'm MSL'),
      row('Total head through plant', num(hy?.totalHead, 2), 'm'),
      row('Ground level', lvl(hy?.GL), 'm MSL'),
    ],
    site: () => [flow, row('Site area', num(r.layout?.ha, 2), 'ha'), row('Ground level', lvl(hy?.GL), 'm MSL')],
  };
  const f = rows[dw.unit];
  if (!f) return [];
  try {
    return f().filter(Boolean).slice(0, 7);
  } catch {
    return [];
  }
}
