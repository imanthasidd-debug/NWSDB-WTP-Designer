// Application state: project, computed results, undo/redo history, persistence
import { computeAll, newProject } from '../engine/index.js';
import { deepClone, deepMerge } from '../core/util.js';
import { canEdit } from './edition.js';
import { DEFAULT_INPUTS } from '../engine/index.js';
import { diffSnapshots, issuedSnapshot, kpiSnapshot } from '../engine/chain.js';
import { VERSION } from './version.js';
import { RATES } from '../core/ratebook.js';
import { logEngineErrors, logError } from './diag.js';

const listeners = new Set();
export const store = {
  project: null,
  results: null,
  filePath: null,
  dirty: false,
  page: 'dashboard',
  history: [],
  future: [],
  calcMs: 0,
  calcThread: 'screen', // where the last calculation ran: 'screen' or 'worker'
  impact: null, // last input change and its ripple through the downstream units
  settings: loadSettings(),
};
export const on = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const emit = (what) => listeners.forEach((fn) => fn(what));

function loadSettings() {
  try {
    return {
      theme: 'light',
      designer: '',
      showRefs: true,
      ...JSON.parse(localStorage.getItem('wtp.settings') || '{}'),
    };
  } catch {
    return { theme: 'light', designer: '', showRefs: true };
  }
}
export function saveSettings() {
  delete store.settings.logo;
  try {
    localStorage.setItem('wtp.settings', JSON.stringify(store.settings));
  } catch {
    /* storage unavailable */
  }
}

// ---- project file format. `schema` is the number of the last migration below that the file has been through. Files
// written before v1.10 have no schema but carry flags (d2 v1.1, rb2025 v1.4, rb2026 v1.8.1) that give it. The flags
// are still written, so that older versions of the program open new files without resetting their rates.
// To change the format: add a migration at the end (never edit or reorder old ones) and add a fixture file.
export const SCHEMA = 3;
// prices / rates that v1.3 and earlier stored as indicative values – reset to the NWSDB Rate Book 2025 on opening
const RB2025_RESET = {
  cost: [
    'rExcavation',
    'rConcrete',
    'rSteel',
    'rBuilding',
    'rBeds',
    'rBaffle',
    'rSiteWorks',
    'rSand',
    'rGravel',
    'rAnthracite',
    'rPipePerMmM',
    'pumpBase',
    'pumpPerKw',
    'drivePerKw',
    'driveBase',
    'txPerKva',
    'genPerKva',
    'elecPct',
    'icaPct',
    'rAirValve',
    'rWashout',
    'rIsoValvePerMm',
    'surgeBase',
    'surgePerKw',
    'prelimPct',
    'contPct',
    'engPct',
    'vatPct',
    'steelPerM3',
    'chemSystem',
    'chlorGas',
    'chlorHypo',
    'screens',
    'filterEquip',
  ],
  coag: ['priceCoag', 'priceLime', 'pricePoly', 'pricePac'],
  dis: ['price'],
  stab: ['price'],
  energy: ['energyRate', 'demandRate', 'fixedCharge', 'dieselPrice'],
};
/** ordered migrations: each one changes the raw saved inputs (before they are merged with the defaults) */
export const MIGRATIONS = [
  {
    to: 1,
    what: 'NWSDB Design Manual D2 rules (v1.1): own diurnal pattern kept, dry-well pumps → horizontal, surge choice',
    run(p) {
      const inp = p.inputs;
      if (inp.storage?.pattern && !inp.storage.patternMode) inp.storage.patternMode = 'custom';
      if (inp.intake?.pumpKind === 'dryWell') inp.intake.pumpKind = 'horizontal';
      if (p.version === 1)
        for (const k of ['intake', 'storage'])
          if (typeof inp[k]?.surgeProtect === 'boolean') inp[k].surgeProtect = inp[k].surgeProtect ? 'yes' : 'auto';
    },
  },
  {
    to: 2,
    rates: true,
    what: 'indicative prices of v1.3 and earlier reset to the NWSDB Rate Book 2025',
    run(p) {
      for (const [mod, keys] of Object.entries(RB2025_RESET))
        for (const k of keys) if (p.inputs[mod]) delete p.inputs[mod][k];
    },
  },
  {
    to: 3,
    rates: true,
    what: 'values that v1.4–1.8.0 stored from the 2025 book reset to NWSDB Rates 2026 (circular CQS/22/2026/98)',
    run(p) {
      if (p.inputs.energy?.dieselPrice === 289) delete p.inputs.energy.dieselPrice;
      if (p.inputs.cost?.usd === 300) delete p.inputs.cost.usd;
    },
  },
];
/** format number of a saved project (files of v1.9 and earlier: worked out from their flags) */
export const schemaOf = (p) => (Number.isInteger(p?.schema) ? p.schema : p?.rb2026 ? 3 : p?.rb2025 ? 2 : p?.d2 ? 1 : 0);
const verParts = (v) =>
  String(v || '')
    .match(/^(\d+)\.(\d+)\.(\d+)/)
    ?.slice(1)
    .map(Number) || null;
/** true when version a is newer than b ('1.10.0' > '1.9.2'); unknown versions are never newer */
export function newerVersion(a, b) {
  const x = verParts(a),
    y = verParts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * Normalise a loaded project so every module has complete inputs: run the migrations the file has not been through,
 * then merge with the defaults (unknown keys – e.g. from a newer version – are kept). Marks on the result, removed
 * by the caller after use: migratedRates (rates were reset; kept when normalised again), newerFile ({schema,
 * savedWith} when the file comes from a newer version). Neither is written to a file (projectFileText).
 */
export function normalise(p) {
  const from = schemaOf(p);
  const todo = p && p.inputs ? MIGRATIONS.filter((m) => m.to > from) : [];
  if (todo.length) {
    p = JSON.parse(JSON.stringify(p));
    for (const m of todo) m.run(p);
  }
  const base = newProject();
  const out = { ...base, ...p, inputs: deepMerge(DEFAULT_INPUTS(), p.inputs || {}), criteria: p.criteria || {} };
  delete out.migratedRB2025; // marks of v1.4–1.9
  delete out.migratedRB2026;
  delete out.newerFile;
  out.schema = Math.max(SCHEMA, from); // a newer file keeps its number, so the newer version does not migrate it again
  out.d2 = true;
  out.rb2025 = true;
  out.rb2026 = true;
  if (todo.some((m) => m.rates)) out.migratedRates = true;
  if (from > SCHEMA || newerVersion(p.savedWith, VERSION))
    out.newerFile = { schema: from, savedWith: p.savedWith || '' };
  return out;
}

/**
 * The project as written to a .wtpd file or backup: with the program version, the rates in use and a snapshot of the
 * key results, so that a later version can show what changed in the results of an issued design.
 */
export function projectFileText() {
  if (jobs.size) {
    recompute(); // a worker calculation is still on its way – the saved snapshot must match the saved inputs
    emit('results');
  }
  const issued = issuedSnapshot(store.results, { rates: RATES.id }); // results of exactly the inputs written
  const { migratedRates, newerFile, ...p } = store.project;
  return JSON.stringify(
    { ...p, schema: Math.max(SCHEMA, schemaOf(p)), savedWith: VERSION, saved: issued.at, issued },
    null,
    1,
  );
}

/** full plant calculation on the screen thread (used at start-up, for undo / redo / resets and when there is no worker) */
export function recompute() {
  calcSeq++; // replies from the worker that are still on their way are now out of date
  startWorker();
  const t0 = performance.now();
  store.results = computeAll(store.project);
  store.calcMs = performance.now() - t0;
  store.calcThread = 'screen';
  logEngineErrors(store.results.errors);
}

// ---- calculation worker (dist/engine.worker.js): edits made while typing are calculated off the screen thread, so the
// form stays responsive on slower PCs. If the worker cannot start (e.g. a browser opening the page from disk), every
// calculation simply runs on the screen thread as before.
let worker = null;
let workerState = 'off'; // off | starting | ready | failed
let calcSeq = 0; // id of the newest calculation – older replies are dropped
const jobs = new Map(); // id → reply handler
function startWorker() {
  if (workerState !== 'off' || typeof Worker === 'undefined' || typeof document === 'undefined') return;
  workerState = 'starting';
  try {
    // the worker has its own copy of the engine: a rate pack in use here goes with it, in its name (read while the
    // worker's rate book loads, before any calculation – src/core/ratebook.js packForThisThread)
    const pack = RATES.source === 'pack' ? globalThis.window?.wtp?.ratePack?.pack : null;
    const w = new Worker(new URL('engine.worker.js', document.baseURI), {
      name: pack ? `wtp-engine ${JSON.stringify({ ratePack: pack })}` : 'wtp-engine',
    });
    w.onmessage = (e) => {
      const m = e.data || {};
      if (m.ready) {
        if (m.rates !== RATES.id) {
          // never mix results of two rate sets: keep calculating on the screen thread
          logError('calculation worker', `uses ${m.rates}, the window ${RATES.id} – worker not used`, 'warn');
          w.terminate();
          workerState = 'failed';
          return;
        }
        worker = w;
        workerState = 'ready';
        return;
      }
      const done = jobs.get(m.id);
      jobs.delete(m.id);
      done?.(m);
    };
    w.onerror = (e) => {
      e.preventDefault?.();
      logError('calculation worker', e.message || 'could not start – calculating on the screen thread', 'warn');
      try {
        w.terminate();
      } catch {
        /* already stopped */
      }
      worker = null;
      workerState = 'failed';
      for (const done of jobs.values()) done({ error: 'worker stopped' });
      jobs.clear();
    };
  } catch (e) {
    workerState = 'failed';
    logError('calculation worker', e, 'warn');
  }
}
/** self-test: calculate a project in the worker (started if needed) → its results; throws if there is no worker */
let testSeq = 0;
export async function workerCalc(project, timeout = 20000) {
  startWorker();
  const t0 = Date.now();
  while (workerState === 'starting' && Date.now() - t0 < timeout) await new Promise((r) => setTimeout(r, 100));
  if (workerState !== 'ready' || !worker) throw new Error(`calculation worker ${workerState}`);
  const id = -++testSeq; // own ids: never mistaken for a reply to an edit
  const w = worker;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      jobs.delete(id);
      reject(new Error('calculation worker: no reply'));
    }, timeout);
    jobs.set(id, (m) => {
      clearTimeout(timer);
      if (m.error || !m.results) reject(new Error(m.error || 'no results'));
      else resolve(m.results);
    });
    w.postMessage({ id, project });
  });
}
/** calculate in the worker when it is ready, else on the screen thread; then call done() with store.results set */
function recomputeAsync(done) {
  if (workerState !== 'ready') {
    recompute();
    done();
    return;
  }
  const id = ++calcSeq;
  jobs.set(id, (m) => {
    if (id !== calcSeq) return; // a newer calculation has started since
    if (m.error || !m.results) {
      if (m.error !== 'worker stopped') logError('calculation worker', m.error || 'no results');
      recompute();
      done();
      return;
    }
    store.results = m.results;
    store.calcMs = m.ms || 0;
    store.calcThread = 'worker';
    logEngineErrors(m.results.errors);
    done();
  });
  worker.postMessage({ id, project: store.project });
}

export function setProject(p, filePath = null) {
  store.project = normalise(p);
  store.filePath = filePath;
  store.dirty = false;
  store.history = [];
  store.future = [];
  store.impact = null;
  recompute();
  emit('project');
  autosave();
}

let pending = null;
let snapshotTimer = null;
let lastSnapshot = null;
function snapshot() {
  const s = JSON.stringify(store.project);
  if (s !== lastSnapshot) {
    if (lastSnapshot) {
      store.history.push(lastSnapshot);
      if (store.history.length > 100) store.history.shift();
      store.future = [];
    }
    lastSnapshot = s;
  }
}
/** set value at path like ['sed','sor'] */
export function setInput(path, value, { immediate = false, what = null } = {}) {
  if (!canEdit()) {
    emit('inputs');
    return;
  }
  if (!lastSnapshot) lastSnapshot = JSON.stringify(store.project);
  // impact tracking: consecutive edits of the same input share one baseline
  const pathKey = path.join('.');
  const now = Date.now();
  if (!store.impact || store.impact.pathKey !== pathKey || now - store.impact.t > 8000) {
    const old = getInput(path);
    store.impact = {
      path: [...path],
      pathKey,
      from: old === undefined ? null : JSON.parse(JSON.stringify(old)),
      base: store.results ? kpiSnapshot(store.results) : null,
      t: now,
      diff: null,
      closed: false,
    };
  }
  store.impact.t = now;
  store.impact.to = value;
  store.impact.what = what;
  store.impact.closed = false;
  let o = store.project.inputs;
  for (let i = 0; i < path.length - 1; i++) {
    if (o[path[i]] === undefined || o[path[i]] === null) o[path[i]] = {};
    o = o[path[i]];
  }
  o[path[path.length - 1]] = value;
  store.dirty = true;
  clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(snapshot, 600);
  clearTimeout(pending);
  const finish = () => {
    if (store.impact?.base) store.impact.diff = diffSnapshots(store.impact.base, kpiSnapshot(store.results));
    emit('results');
    autosave();
  };
  // immediate changes (lists, buttons) are calculated at once – callers may read the results straight after;
  // typing waits 140 ms for the next key and is then calculated in the worker
  if (immediate) {
    recompute();
    finish();
  } else pending = setTimeout(() => recomputeAsync(finish), 140);
}
export function getInput(path) {
  let o = store.project.inputs;
  for (const k of path) {
    if (o === undefined || o === null) return undefined;
    o = o[k];
  }
  return o;
}
export function setCriteria(key, field, value) {
  if (!canEdit()) return;
  snapshot();
  store.project.criteria[key] = { ...(store.project.criteria[key] || {}), [field]: value };
  store.dirty = true;
  recompute();
  emit('results');
  autosave();
}
export function resetCriteria(key) {
  if (!canEdit()) return;
  if (key) delete store.project.criteria[key];
  else store.project.criteria = {};
  store.dirty = true;
  recompute();
  emit('results');
  autosave();
}
export function resetModule(mod) {
  if (!canEdit()) return;
  snapshot();
  const def = DEFAULT_INPUTS();
  store.project.inputs[mod] = deepClone(def[mod]);
  store.dirty = true;
  recompute();
  emit('project');
  autosave();
}
export function undo() {
  if (!canEdit()) return;
  clearTimeout(snapshotTimer);
  snapshot();
  if (!store.history.length) return;
  store.future.push(JSON.stringify(store.project));
  const prev = store.history.pop();
  store.project = JSON.parse(prev);
  lastSnapshot = prev;
  store.dirty = true;
  store.impact = null;
  recompute();
  emit('project');
  autosave();
}
export function redo() {
  if (!canEdit()) return;
  if (!store.future.length) return;
  store.history.push(JSON.stringify(store.project));
  const nxt = store.future.pop();
  store.project = JSON.parse(nxt);
  lastSnapshot = nxt;
  store.dirty = true;
  store.impact = null;
  recompute();
  emit('project');
  autosave();
}
// page history: Back / Forward (title bar, Alt+← / Alt+→, mouse side buttons)
const navHist = { back: [], fwd: [] };
export function navigate(page, how) {
  if (!how && store.page && page !== store.page) {
    navHist.back.push(store.page);
    if (navHist.back.length > 50) navHist.back.shift();
    navHist.fwd.length = 0;
  }
  store.page = page;
  emit('page');
}
export const canGoBack = () => navHist.back.length > 0;
export const canGoForward = () => navHist.fwd.length > 0;
export function goBack() {
  const p = navHist.back.pop();
  if (!p) return;
  navHist.fwd.push(store.page);
  navigate(p, 'history');
}
export function goForward() {
  const p = navHist.fwd.pop();
  if (!p) return;
  navHist.back.push(store.page);
  navigate(p, 'history');
}
export function markSaved(path) {
  store.filePath = path || store.filePath;
  store.dirty = false;
  emit('saved');
  autosaveNow();
  backupNow(); // every saved version is also kept in the Backups folder
}

// ---- crash recovery: the open project is written 1.5 s after each change – to a file in the program's app-data
// folder (desktop) and to browser storage (fallback, may be too small for big projects) – and restored at start-up.
let autosaveTimer;
function autosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosaveNow, 1500);
}
export function autosaveNow() {
  clearTimeout(autosaveTimer);
  if (!store.project) return;
  const rec = JSON.stringify({ when: Date.now(), path: store.filePath, dirty: store.dirty, project: store.project });
  try {
    localStorage.setItem('wtp.autosave', rec);
  } catch {
    /* storage full or unavailable */
  }
  try {
    globalThis.window?.wtp?.autosave?.(rec);
  } catch {
    /* browser version */
  }
  if (store.dirty && Date.now() - lastBackup.t > BACKUP_EVERY) backupNow();
}
/** newest autosave record of the file (desktop) and browser storage, or null */
export async function loadAutosave() {
  const parse = (t) => {
    try {
      const a = JSON.parse(t || 'null');
      return a && a.project && a.project.inputs ? a : null;
    } catch {
      return null;
    }
  };
  let fileRec = null;
  try {
    fileRec = parse(await globalThis.window?.wtp?.readAutosave?.());
  } catch {
    /* browser version */
  }
  let lsRec = null;
  try {
    lsRec = parse(localStorage.getItem('wtp.autosave'));
  } catch {
    /* storage unavailable */
  }
  if (fileRec && lsRec) return (lsRec.when || 0) > (fileRec.when || 0) ? lsRec : fileRec;
  return fileRec || lsRec;
}

// ---- backups: timestamped copies in <app data>/Backups/<project>/ – at every save and every 10 min while editing
const BACKUP_EVERY = 10 * 60 * 1000;
let lastBackup = { t: 0, json: '' };
export const backupName = () => {
  const s = store.project?.inputs?.setup || {};
  return [s.code, s.name].filter(Boolean).join(' – ') || 'Untitled project';
};
export function backupNow() {
  const w = globalThis.window?.wtp;
  if (!w?.backup || !store.project) return;
  const cmp = JSON.stringify(store.project);
  if (cmp === lastBackup.json) return;
  lastBackup = { t: Date.now(), json: cmp };
  w.backup(projectFileText(), backupName()).catch?.(() => {});
}
export const emitAll = () => emit('project');
