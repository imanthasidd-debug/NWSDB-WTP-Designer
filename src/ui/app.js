// Application shell: title bar, navigation, page rendering, file operations, shortcuts
import { worstStatus } from '../core/calc.js';
import { fmt } from '../core/util.js';
import { newProject } from '../engine/index.js';
import { bannerImg, emblemImg } from './brand.js';
import { busy, clear, h, icon, modal, popupMenu, toast } from './dom.js';
import { renderForm } from './form.js';
import { GROUPS, PAGES } from './pages/registry.js';
import { calcSheet, checksTable, notes, saveFile } from './results.js';
import { SAMPLES } from './samples.js';
import {
  autosaveNow,
  canGoBack,
  canGoForward,
  emitAll,
  goBack,
  goForward,
  loadAutosave,
  recompute,
  markSaved,
  navigate,
  normalise,
  on,
  projectFileText,
  redo,
  resetModule,
  saveSettings,
  setProject,
  store,
  undo,
} from './store.js';
import { installErrorLog, logError } from './diag.js';
import { buildWorkbook } from './xlsx.js';
import { defaultHint, fieldFor, locate } from './locate.js';
import { edition, licenceDialog, restrictedBanner } from './edition.js';
import { connectionStrip, mountImpactDock, updateImpactDock } from './chain.js';
import { compareIssued } from '../engine/chain.js';
import { RATES } from '../core/ratebook.js';
import { VERSION } from './version.js';
import { runSelfTest } from './selftest.js';
import { openPalette } from './palette.js';
import { groupsOf } from './draw/views.js';

const isElectron = !!window.wtp;
let els = {};
const ui = { tab: {}, scroll: {}, collapsed: false };

// ------------------------------------------------------------------ theme
function applyTheme() {
  const t =
    store.settings.theme === 'system'
      ? matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : store.settings.theme;
  document.documentElement.dataset.theme = t;
  // motion: Settings → Appearance (Auto follows Windows "Show animations in Windows")
  const m = store.settings.motion || 'auto';
  const reduce = m === 'reduce' || (m === 'auto' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  document.documentElement.dataset.motion = reduce ? 'reduce' : 'full';
  window.wtp?.setTheme?.(t);
  if (els.logo) els.logo.innerHTML = emblemImg(28); // the organisation logo is fixed – it cannot be replaced
}
window.addEventListener('wtp-theme', applyTheme);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

// ------------------------------------------------------------------ file operations
async function confirmDiscard() {
  if (!store.dirty) return true;
  const a = await modal('Unsaved changes', 'The current project has unsaved changes. Save before continuing?', [
    { label: 'Cancel', value: 'cancel' },
    { label: "Don't save", value: 'discard' },
    { label: 'Save', primary: true, value: 'save' },
  ]);
  if (a === 'save') return !!(await saveProject());
  return a === 'discard';
}
export async function newProj(sample) {
  if (!(await confirmDiscard())) return;
  const p = sample ? sample.build() : newProject();
  if (store.settings.designer && !p.inputs.setup.designer) p.inputs.setup.designer = store.settings.designer;
  setProject(p, null);
  navigate(sample ? 'dashboard' : 'setup');
  toast(sample ? `Loaded sample: ${sample.title}` : 'New project created');
}
export async function openProj() {
  if (!(await confirmDiscard())) return;
  if (isElectron) {
    const res = await window.wtp.openProject();
    if (res) loadText(res.content, res.path);
    return;
  }
  const inp = h('input', { type: 'file', accept: '.wtpd,.json' });
  inp.addEventListener('change', async () => {
    const f = inp.files[0];
    if (f) loadText(await f.text(), f.name);
  });
  inp.click();
}
function loadText(text, path) {
  try {
    const p = JSON.parse(text);
    if (!p.inputs) throw new Error('Not a WTP Designer project file');
    setProject(normalise(p), path);
    afterOpen();
    navigate('dashboard');
    toast(
      'Opened ' +
        String(path || 'backup')
          .split(/[\\/]/)
          .pop(),
    );
  } catch (e) {
    logError('open file', e, 'warn');
    modal('Could not open file', String(e.message));
  }
}
/** after a file is opened: rates reset by a migration, a file from a newer version, results that changed since save */
function afterOpen() {
  const pr = store.project;
  const newer = pr.newerFile;
  const rates = pr.migratedRates;
  delete pr.newerFile;
  delete pr.migratedRates;
  if (rates)
    setTimeout(
      () => toast('Unit rates and chemical prices were updated to NWSDB Rates 2026 (circular CQS/22/2026/98)', 'info'),
      600,
    );
  const diff = compareIssued(pr.issued, store.results, { rates: RATES.id });
  if (!newer && !diff) return;
  const saved = pr.savedWith ? `v${pr.savedWith}` : 'an earlier version';
  const val = (v, dp) => (v === null ? '–' : fmt(v, dp));
  const body = h(
    'div',
    null,
    newer &&
      h(
        'p',
        null,
        h(
          'b',
          null,
          `This file was saved by a newer version of the program (${newer.savedWith ? 'v' + newer.savedWith : 'format ' + newer.schema}). `,
        ),
        `This is ${VERSION === 'dev' ? 'a development copy' : 'v' + VERSION}. Settings it does not know are kept in the file but not used, so results may differ. Update the program before you issue this design.`,
      ),
    diff &&
      h(
        'div',
        null,
        h(
          'p',
          null,
          `The results are not the same as when the file was saved (${saved}${pr.issued?.at ? ', ' + String(pr.issued.at).slice(0, 10) : ''}). The inputs are unchanged: the design methods or the rates have been updated since. Check the changes before you issue the design again.`,
        ),
        diff.rates && h('p', null, `Rates: ${diff.rates[0]} → ${diff.rates[1]}`),
        diff.checks &&
          h(
            'p',
            null,
            `Design checks: ${diff.checks.from.fail ?? 0} fail / ${diff.checks.from.warn ?? 0} to review → ${diff.checks.to.fail} fail / ${diff.checks.to.warn} to review`,
          ),
        diff.items.length > 0 &&
          h(
            'table',
            { class: 'res' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h('th', null, 'Result'),
                h('th', { class: 'num' }, 'When saved'),
                h('th', { class: 'num' }, 'Now'),
                h('th', { class: 'num' }, 'Change'),
              ),
            ),
            h(
              'tbody',
              null,
              diff.items
                .slice(0, 14)
                .map((d) =>
                  h(
                    'tr',
                    null,
                    h('td', null, `${d.label}${d.unit ? ' (' + d.unit + ')' : ''}`),
                    h('td', { class: 'num' }, val(d.from, d.dp)),
                    h('td', { class: 'num' }, val(d.to, d.dp)),
                    h('td', { class: 'num' }, d.pct === null ? '' : `${d.pct > 0 ? '+' : ''}${fmt(d.pct, 1)} %`),
                  ),
                ),
            ),
          ),
        diff.items.length > 14 && h('p', { class: 'muted' }, `… and ${diff.items.length - 14} more.`),
        h('p', { class: 'muted' }, 'Saving the file records the new results.'),
      ),
  );
  setTimeout(
    () => modal(newer ? 'File from a newer version' : 'Results have changed since this file was saved', body),
    700,
  );
}
export async function saveProject(saveAs = false) {
  const content = projectFileText();
  const name = (store.project.inputs.setup.code || 'project') + '.wtpd';
  if (isElectron) {
    const p = await window.wtp.saveProject(content, saveAs ? null : store.filePath, name);
    if (p) {
      markSaved(p);
      toast('Saved ' + p.split(/[\\/]/).pop(), 'save');
    }
    return p;
  }
  await saveFile(name, content, 'application/json', { project: true });
  markSaved(name);
  return name;
}
function exportExcel() {
  return busy('Preparing the Excel workbook…', async () => {
    const data = await buildWorkbook();
    await saveFile(
      (store.project.inputs.setup.code || 'WTP') + '-design.xlsx',
      new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
  });
}
async function openRecent(p) {
  if (!(await confirmDiscard())) return;
  const res = await window.wtp.openRecent(p);
  if (res) loadText(res.content, res.path);
  else modal('Could not open file', `${String(p).split(/[\\/]/).pop()} is no longer there.`);
}
async function fileMenu(anchor) {
  let recent = [];
  try {
    recent = (isElectron && (await window.wtp.recentProjects?.())) || [];
  } catch {
    recent = [];
  }
  popupMenu(anchor, [
    { label: 'New project', icon: 'newfile', kbd: 'Ctrl+N', action: () => newProj() },
    { label: 'Open…', icon: 'open', kbd: 'Ctrl+O', action: openProj },
    { label: 'Save', icon: 'save', kbd: 'Ctrl+S', action: () => saveProject() },
    { label: 'Save as…', icon: 'save', kbd: 'Ctrl+Shift+S', action: () => saveProject(true) },
    ...(recent.length
      ? [
          '-',
          { header: 'Recent projects' },
          ...recent.map((f) => ({ label: f.name, title: f.path, icon: 'open', action: () => openRecent(f.path) })),
        ]
      : []),
    '-',
    { header: 'Sample projects' },
    ...SAMPLES.map((s) => ({ label: s.title, icon: 'sparkles', action: () => newProj(s) })),
    '-',
    { label: 'Design report (PDF)…', icon: 'fileDown', kbd: 'Ctrl+P', action: () => navigate('report') },
    { label: 'Export Excel workbook', icon: 'sheet', kbd: 'Ctrl+E', action: exportExcel },
    '-',
    ...(isElectron && window.wtp.listBackups
      ? [{ label: 'Restore a backup…', icon: 'undo', action: backupsDialog }]
      : []),
    { label: 'Settings', icon: 'settings', action: () => navigate('settings') },
    ...(isElectron ? [{ label: 'Exit', icon: 'x', action: () => window.wtp.quit() }] : []),
  ]);
}

/** list of timestamped backups (<app data>/Backups) – open one as a new, unsaved copy */
async function backupsDialog() {
  const list = (await window.wtp.listBackups()) || [];
  const when = (t) =>
    new Date(t).toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  await modal(
    'Restore a backup',
    (close) =>
      h(
        'div',
        null,
        h(
          'p',
          { style: { marginTop: 0 } },
          'A copy is kept every time you save and every 10 minutes while you work (last 20 per project). Opening a backup does not change the original file – save it under a new name.',
        ),
        list.length
          ? h(
              'div',
              {
                style: { maxHeight: '46vh', overflow: 'auto', border: '1px solid var(--border)', borderRadius: '8px' },
              },
              h(
                'table',
                { class: 'res' },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    h('th', null, 'Project'),
                    h('th', null, 'Saved'),
                    h('th', { class: 'num' }, 'Size'),
                    h('th', null, ''),
                  ),
                ),
                h(
                  'tbody',
                  null,
                  list.map((b) =>
                    h(
                      'tr',
                      null,
                      h('td', null, b.project),
                      h('td', null, when(b.when)),
                      h('td', { class: 'num' }, `${Math.max(1, Math.round(b.size / 1024))} kB`),
                      h(
                        'td',
                        null,
                        h(
                          'button',
                          {
                            class: 'btn sm',
                            onclick: async () => {
                              close('open');
                              if (!(await confirmDiscard())) return;
                              const res = await window.wtp.readBackup(b.path);
                              if (!res) {
                                modal('Could not open backup', 'The backup file is no longer there.');
                                return;
                              }
                              loadText(res.content, null);
                              store.dirty = true;
                              emitAll();
                              toast(`Backup of ${when(b.when)} opened – use Save as to keep it`, 'info');
                            },
                          },
                          icon('open'),
                          'Open',
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : h('div', { class: 'empty', style: { padding: '20px' } }, 'No backups yet – they are made when you save.'),
        h(
          'div',
          { class: 'flex', style: { marginTop: '10px' } },
          h(
            'button',
            { class: 'btn sm ghost', onclick: () => window.wtp.openDataFolder('Backups') },
            icon('open'),
            'Open backups folder',
          ),
        ),
      ),
    [{ label: 'Close', primary: true }],
  );
}

// ------------------------------------------------------------------ shell
// ---- trial edition: restricted mode after the trial (see edition.js)
let restrictedOn = false;
function enterRestricted() {
  if (restrictedOn) return;
  restrictedOn = true;
  document.body.classList.add('restricted');
  els.body?.before(restrictedBanner());
  els.chip?.classList.add('low');
  if (els.chip) els.chip.lastChild.textContent = 'Trial ended';
}

function buildShell(root) {
  els.logo = h('span', { class: 'logo-slot' });
  els.undo = h('button', { class: 'tb-btn', title: 'Undo (Ctrl+Z)', onclick: undo }, icon('undo'));
  els.redo = h('button', { class: 'tb-btn', title: 'Redo (Ctrl+Y)', onclick: redo }, icon('redo'));
  els.pname = h('span', { class: 'pname' });
  els.dirty = h('span', { class: 'dirty' }, 'unsaved');
  const fileBtn = h('button', { class: 'tb-btn', onclick: (e) => fileMenu(e.currentTarget) }, icon('menu'), 'File');
  const themeBtn = h(
    'button',
    {
      class: 'tb-btn',
      title: 'Toggle light / dark',
      onclick: () => {
        store.settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
        saveSettings();
        applyTheme();
        renderMain();
      },
    },
    icon('moon'),
  );
  const titlebar = h(
    'div',
    { class: 'titlebar' },
    h('div', { class: 'brand' }, els.logo, h('span', null, 'NWSDB'), h('small', null, 'WTP Designer')),
    h('span', { class: 'sep' }),
    (els.back = h(
      'button',
      { class: 'tb-btn', title: 'Back (Alt+←)', 'aria-label': 'Back', onclick: goBack },
      icon('chevronRight', 'flipx'),
    )),
    (els.fwd = h(
      'button',
      { class: 'tb-btn', title: 'Forward (Alt+→)', 'aria-label': 'Forward', onclick: goForward },
      icon('chevronRight'),
    )),
    fileBtn,
    h('button', { class: 'tb-btn', title: 'Save (Ctrl+S)', onclick: () => saveProject() }, icon('save')),
    els.undo,
    els.redo,
    h('span', { class: 'sep' }),
    h('div', { class: 'proj' }, icon('droplets'), els.pname, els.dirty),
    h('div', { class: 'spacer' }),
    h(
      'button',
      { class: 'tb-search', title: 'Go to a page, drawing or command (Ctrl+K)', onclick: () => showPalette() },
      icon('search'),
      h('span', null, 'Search'),
      h('span', { class: 'kbd' }, 'Ctrl+K'),
    ),
    edition.trial
      ? (els.chip = h(
          'button',
          {
            class: 'trial-chip' + (edition.expired || edition.daysLeft <= 5 ? ' low' : ''),
            title: 'Licence',
            onclick: () => licenceDialog(),
          },
          icon('timer'),
          h(
            'span',
            null,
            edition.expired
              ? 'Trial ended'
              : `Trial · ${edition.daysLeft} day${edition.daysLeft === 1 ? '' : 's'} left`,
          ),
        ))
      : null,
    h('button', { class: 'tb-btn', title: 'Design report', onclick: () => navigate('report') }, icon('file'), 'Report'),
    themeBtn,
  );
  els.sidebar = h('nav', { class: 'sidebar' });
  els.main = h('main', { class: 'main' });
  els.body = h('div', { class: 'body' }, els.sidebar, els.main);
  els.status = h('div', { class: 'statusbar' });
  root.append(titlebar, els.body, els.status);
}

function renderSidebar() {
  const r = store.results;
  clear(els.sidebar);
  for (const g of GROUPS) {
    els.sidebar.append(h('div', { class: 'grp-h' }, g));
    for (const p of PAGES.filter((x) => x.group === g)) {
      const enabled = p.enabled ? p.enabled(r) : true;
      const res = p.mod ? r[p.mod] : null;
      let st = 'na';
      if (p.id === 'checks') st = r.summary.fail ? 'fail' : r.summary.warn ? 'warn' : 'ok';
      else if (p.id === 'compliance') st = r.compliance?.fails.length ? 'fail' : 'ok';
      else if (res && enabled && res.checks) st = res.checks.length ? worstStatus(res.checks) : 'ok';
      if (r.errors?.[p.mod]) st = 'fail';
      els.sidebar.append(
        h(
          'div',
          {
            class: 'nav' + (store.page === p.id ? ' active' : '') + (enabled ? '' : ' disabled'),
            title: p.title,
            onclick: () => navigate(p.id),
          },
          icon(p.icon),
          h('span', { class: 'lbl' }, p.title),
          p.mod || p.id === 'checks' || p.id === 'compliance'
            ? h('span', { class: 'dot ' + (enabled ? st : 'na') })
            : null,
        ),
      );
    }
  }
  els.sidebar.append(
    h(
      'div',
      {
        class: 'nav',
        style: { marginTop: '14px' },
        onclick: () => {
          ui.collapsed = !ui.collapsed;
          els.body.classList.toggle('collapsed', ui.collapsed);
        },
      },
      icon(ui.collapsed ? 'chevronRight' : 'menu'),
      h('span', { class: 'lbl' }, 'Collapse sidebar'),
    ),
  );
}

function renderStatus() {
  const r = store.results;
  clear(els.status).append(
    ...[
      h('span', { class: 'sb' }, icon('droplets'), `${fmt(r.demand.Qd, 0)} m³/d (${fmt(r.demand.Qd / 1000, 1)} MLD)`),
      h('span', { class: 'sb' }, icon('thermo'), `${r.quality.T} °C`),
      h('span', { class: 'sb' }, icon('pin'), store.project.inputs.setup.district),
      h('span', { class: 'sb' }, h('span', { class: 'dot ok' }), `${r.summary.ok} pass`),
      h('span', { class: 'sb' }, h('span', { class: 'dot warn' }), `${r.summary.warn} review`),
      h('span', { class: 'sb' }, h('span', { class: 'dot fail' }), `${r.summary.fail} fail`),
      h('span', { class: 'grow' }),
      Object.keys(r.errors || {}).length
        ? h(
            'span',
            { class: 'sb', style: { color: 'var(--fail)' } },
            icon('warn'),
            'Calculation error in: ' + Object.keys(r.errors).join(', '),
          )
        : null,
      h(
        'span',
        {
          class: 'sb',
          title:
            store.calcThread === 'worker'
              ? 'Last calculation ran in the background'
              : 'Last calculation ran on the screen thread',
          'data-thread': store.calcThread,
        },
        `recalc ${fmt(store.calcMs, 0)} ms`,
      ),
      h('span', { class: 'sb' }, 'SI units · SLS 614:2013'),
      h('span', { class: 'sb' }, store.filePath ? String(store.filePath).split(/[\\/]/).pop() : 'not saved'),
    ].filter(Boolean),
  );
  els.pname.textContent = store.project.inputs.setup.name || 'Untitled project';
  els.dirty.style.display = store.dirty ? '' : 'none';
  els.undo.disabled = !store.history.length && !store.dirty;
  els.redo.disabled = !store.future.length;
  const title = `${store.dirty ? '• ' : ''}${store.project.inputs.setup.name} – NWSDB WTP Designer`;
  document.title = title;
  window.wtp?.setTitle?.(title, store.dirty);
}

let current = null; // { page, form, out, tabsEl }
function renderMain() {
  const page = PAGES.find((p) => p.id === store.page) || PAGES[0];
  const r = store.results;
  const keepScroll = current?.page?.id === page.id && current.body ? current.body.scrollTop : 0;
  const entering = current?.page?.id !== page.id; // a new page fades in; a refresh of the same page does not
  if (els.back) els.back.disabled = !canGoBack();
  if (els.fwd) els.fwd.disabled = !canGoForward();
  clear(els.main);
  const idx = PAGES.indexOf(page);
  const prev = PAGES[idx - 1],
    next = PAGES[idx + 1];
  const actions = h(
    'div',
    { class: 'actions' },
    page.mod && page.fields
      ? h(
          'button',
          {
            class: 'btn ghost sm',
            title: 'Reset this page to default inputs',
            onclick: async () => {
              const a = await modal('Reset inputs', `Reset all inputs of “${page.title}” to defaults?`, [
                { label: 'Cancel', value: false },
                { label: 'Reset', primary: true, value: true },
              ]);
              if (a) resetModule(page.mod);
            },
          },
          icon('reset'),
          'Defaults',
        )
      : null,
    prev
      ? h(
          'button',
          { class: 'btn ghost sm', title: prev.title, onclick: () => navigate(prev.id) },
          icon('chevronRight', 'flip'),
          'Previous',
        )
      : null,
    next
      ? h(
          'button',
          { class: 'btn sm', title: next.title, onclick: () => navigate(next.id) },
          'Next: ' + next.title,
          icon('arrowRight'),
        )
      : null,
  );
  const back = actions.querySelector('.flip');
  if (back) back.style.transform = 'rotate(180deg)';
  els.main.append(
    h(
      'div',
      { class: 'page-h' },
      h('div', { class: 'pi' }, icon(page.icon)),
      h(
        'div',
        null,
        h(
          'div',
          { class: 'crumbs' },
          h('span', null, store.project?.inputs?.setup?.name || 'Project'),
          h('span', { class: 'cr-sep' }, '›'),
          h('span', null, page.group || ''),
          h('span', { class: 'cr-sep' }, '›'),
          h('span', { class: 'cr-here' }, page.title),
        ),
        h('h1', null, page.title),
        h('div', { class: 'sub' }, page.sub || ''),
      ),
      actions,
    ),
  );
  const body = h('div', { class: 'page-b' + (entering ? ' enter' : '') });
  els.main.append(body);
  current = { page, body };
  if (page.renderFull) {
    const full = h('div', { class: 'full' });
    body.append(full);
    try {
      full.append(...page.renderFull(r).filter(Boolean));
    } catch (e) {
      full.append(errorBox(e));
      console.error(e);
      logError(`page: ${page.id}`, e);
    }
    current.full = full;
    if (keepScroll) body.scrollTop = keepScroll;
    return;
  }
  const split = h('div', { class: 'split' + (page.wideLeft ? ' wide-left' : '') });
  body.style.overflow = 'hidden';
  body.append(split);
  const form = renderForm(page.mod, page.fields || []);
  const inPane = h('div', { class: 'pane-in' }, form.el);
  const outPane = h('div', { class: 'pane-out' });
  split.append(inPane, outPane);
  current.form = form;
  current.out = outPane;
  renderResults();
}
function errorBox(e) {
  return notes([{ level: 'fail', text: 'This page could not be rendered: ' + (e?.message || e) }]);
}

function renderResults() {
  if (!current?.out) return;
  const { page, out } = current;
  const r = store.results;
  const scroll = out.scrollTop;
  clear(out);
  if (r.errors?.[page.mod])
    out.append(notes([{ level: 'fail', text: `Calculation error: ${r.errors[page.mod].split('\n')[0]}` }]));
  if (page.enabled && !page.enabled(r)) {
    out.append(
      h(
        'div',
        { class: 'empty' },
        h(
          'div',
          { style: { fontSize: '15px', marginBottom: '10px' } },
          `${page.title} is not part of the selected treatment train.`,
        ),
        h(
          'button',
          { class: 'btn primary', onclick: () => navigate('process') },
          icon('workflow'),
          'Open process selection',
        ),
      ),
    );
    return;
  }
  let o;
  try {
    o = page.render(r) || {};
  } catch (e) {
    out.append(errorBox(e));
    console.error(e);
    logError(`page: ${page.id}`, e);
    return;
  }
  const res = page.mod ? r[page.mod] : null;
  const tabs = [['overview', 'Results', o.overview]];
  if (o.visuals?.filter(Boolean).length) tabs.push(['visuals', 'Charts', o.visuals]);
  if (res?.checks) tabs.push(['checks', 'Checks', null, res.checks.length]);
  if (res?.steps?.length) tabs.push(['calc', 'Calculation sheet', null]);
  let tab = ui.tab[page.id] || 'overview';
  if (!tabs.find((t) => t[0] === tab)) tab = 'overview';
  const tabBar = h(
    'div',
    { class: 'tabs' },
    tabs.map(([k, l, , cnt]) =>
      h(
        'button',
        {
          class: tab === k ? 'on' : '',
          onclick: () => {
            ui.tab[page.id] = k;
            renderResults();
          },
        },
        l,
        cnt !== undefined ? h('span', { class: 'cnt' }, cnt) : null,
        k === 'checks' && res.checks.some((c) => c.status !== 'ok')
          ? h('span', { class: 'dot ' + worstStatus(res.checks) })
          : null,
      ),
    ),
  );
  const strip = page.mod ? connectionStrip(page.mod) : null;
  if (strip) out.append(strip);
  out.append(tabBar);
  const bad = (res?.checks || [])
    .filter((c) => c.status === 'fail' || c.status === 'warn')
    .sort((a, b) => (a.status === 'fail' ? 0 : 1) - (b.status === 'fail' ? 0 : 1));
  if (bad.length && tab !== 'checks') {
    out.append(
      h(
        'div',
        { class: 'issue-bar ' + (bad.some((c) => c.status === 'fail') ? 'fail' : 'warn') },
        h(
          'div',
          { class: 'ib-h' },
          icon(bad.some((c) => c.status === 'fail') ? 'fail' : 'warn'),
          `${bad.length} check${bad.length > 1 ? 's' : ''} need${bad.length > 1 ? '' : 's'} attention on this page`,
        ),
        h(
          'div',
          { class: 'ib-list' },
          bad.slice(0, 5).map((c) =>
            h(
              'button',
              {
                class: 'ib-item ' + c.status,
                title: fieldFor({ ...c, module: page.mod }).hint || defaultHint(c),
                onclick: () => locate({ ...c, module: page.mod }),
              },
              h('span', { class: 'dot ' + c.status }),
              h('span', { class: 'ib-l' }, c.label),
              h(
                'span',
                { class: 'ib-v' },
                `${typeof c.value === 'number' ? fmt(c.value, 3) : c.value} ${c.unit && c.unit !== '–' ? c.unit : ''}`,
              ),
              h('span', { class: 'ib-go' }, icon('search'), 'Locate'),
            ),
          ),
          bad.length > 5
            ? h(
                'button',
                {
                  class: 'ib-item more',
                  onclick: () => {
                    ui.tab[page.id] = 'checks';
                    renderResults();
                  },
                },
                `+ ${bad.length - 5} more – open the Checks tab`,
              )
            : null,
        ),
      ),
    );
  }
  if (tab === 'overview') out.append(...(o.overview || []).filter(Boolean));
  else if (tab === 'visuals') out.append(h('div', { class: 'grid2' }, ...o.visuals.filter(Boolean)));
  else if (tab === 'checks') {
    out.append(notes(res.notes) || h('span'));
    out.append(h('div', { class: 'card' }, checksTable(res.checks, { locate, module: page.mod })));
  } else if (tab === 'calc')
    out.append(
      h(
        'div',
        { class: 'card' },
        h('div', { class: 'card-b' }, calcSheet(res.steps, { showRefs: store.settings.showRefs })),
      ),
    );
  out.scrollTop = scroll;
}

// ------------------------------------------------------------------ locate an input from any check
function doLocate(c) {
  const page =
    PAGES.find((p) => p.mod === c.module && !p.renderFull && p.fields) || PAGES.find((p) => p.mod === c.module);
  if (!page) return;
  if (store.page !== page.id) navigate(page.id);
  setTimeout(() => {
    const el = c.field ? els.main.querySelector(`[data-k="${c.field}"]`) : null;
    const hint = c.hint || defaultHint(c);
    if (el && el.offsetParent !== null) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.classList.remove('flash');
      void el.offsetWidth;
      el.classList.add('flash');
      setTimeout(() => el.querySelector('input,select,button')?.focus({ preventScroll: true }), 350);
      toast(`${c.label}: ${hint || 'adjust this input'}`, c.status === 'fail' ? 'fail' : 'warn');
    } else {
      ui.tab[page.id] = 'checks';
      renderResults();
      const row = [...els.main.querySelectorAll('tr[data-label]')].find((tr) => tr.dataset.label === c.label);
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.remove('flash');
        void row.offsetWidth;
        row.classList.add('flash');
      }
      toast(`${c.label} is a computed result${hint ? ' – ' + hint : ''}`, 'info');
    }
  }, 80);
}
window.addEventListener('wtp-locate', (e) => doLocate(e.detail));
window.addEventListener('wtp-action', (e) => {
  if (e.detail === 'excel') exportExcel();
  else if (e.detail === 'save') saveProject();
  else if (e.detail === 'open') openProj();
});

// ------------------------------------------------------------------ keyboard
function onKey(e) {
  const k = e.key.toLowerCase();
  if (e.key === 'F5') {
    e.preventDefault();
    recalcNow();
    return;
  }
  if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    e.key === 'ArrowLeft' ? goBack() : goForward();
    return;
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  if (k === 'k' || k === 'f') {
    e.preventDefault();
    showPalette();
    return;
  }
  const inField = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (k === 's') {
    e.preventDefault();
    saveProject(e.shiftKey);
  } else if (k === 'o') {
    e.preventDefault();
    openProj();
  } else if (k === 'n') {
    e.preventDefault();
    newProj();
  } else if (k === 'p') {
    e.preventDefault();
    navigate('report');
  } else if (k === 'e') {
    e.preventDefault();
    exportExcel();
  } else if (k === 'z' && !inField) {
    e.preventDefault();
    e.shiftKey ? redo() : undo();
  } else if (k === 'y' && !inField) {
    e.preventDefault();
    redo();
  } else if (/^[1-9]$/.test(k)) {
    e.preventDefault();
    const p = PAGES[parseInt(k, 10) - 1];
    if (p) navigate(p.id);
  }
}

/** drag a .wtpd file onto the window to open it (the window never navigates to a dropped file) */
function installDrop() {
  let overlay = null;
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const show = (on) => {
    if (on && !overlay) {
      overlay = h(
        'div',
        { class: 'drop-bg' },
        h('div', { class: 'drop' }, icon('open'), 'Drop a project file (.wtpd) to open it'),
      );
      document.body.append(overlay);
    } else if (!on && overlay) {
      overlay.remove();
      overlay = null;
    }
  };
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    show(true);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--depth <= 0) {
      depth = 0;
      show(false);
    }
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    show(false);
    const f = [...(e.dataTransfer?.files || [])][0];
    if (!f) return;
    if (!/\.(wtpd|json)$/i.test(f.name)) {
      toast('Only WTP Designer project files (.wtpd) can be opened here', 'info');
      return;
    }
    if (!(await confirmDiscard())) return;
    if (isElectron && window.wtp.openDropped) {
      const res = await window.wtp.openDropped(f);
      if (res) loadText(res.content, res.path);
      else modal('Could not open file', `${f.name} could not be read.`);
    } else loadText(await f.text(), f.name);
  });
}

/** F5: calculate the whole plant again now */
function recalcNow() {
  recompute();
  emitAll();
  toast(`Recalculated in ${fmt(store.calcMs, 0)} ms`, 'info');
}

/** everything the command palette can go to or do */
async function paletteItems() {
  const items = [];
  const add = (group, label, action, o = {}) => items.push({ group, label, action, ...o });
  for (const p of PAGES)
    add('Pages', p.title, () => navigate(p.id), { hint: p.group, icon: p.icon, keys: p.sub, top: true });
  try {
    for (const g of groupsOf(store.results))
      if (g.page)
        add('Drawings', `Drawings – ${g.title}`, () => navigate(g.page), {
          hint: `${g.views.length} views`,
          icon: 'pen',
          keys: g.views.map((v) => v.label).join(' '),
        });
  } catch {
    /* drawings unavailable */
  }
  const cmd = (label, action, o) => add('Commands', label, action, { icon: 'sparkles', top: true, ...o });
  cmd('Save', () => saveProject(), { kbd: 'Ctrl+S', icon: 'save' });
  cmd('Save as…', () => saveProject(true), { kbd: 'Ctrl+Shift+S', icon: 'save' });
  cmd('Open…', () => openProj(), { kbd: 'Ctrl+O', icon: 'open' });
  cmd('New project', () => newProj(), { kbd: 'Ctrl+N', icon: 'newfile' });
  cmd('Recalculate', recalcNow, { kbd: 'F5', icon: 'reset' });
  cmd('Undo', undo, { kbd: 'Ctrl+Z', icon: 'undo' });
  cmd('Redo', redo, { kbd: 'Ctrl+Y', icon: 'redo' });
  cmd('Export Excel workbook', exportExcel, { kbd: 'Ctrl+E', icon: 'sheet' });
  cmd('Design report and drawing pack', () => navigate('report'), { kbd: 'Ctrl+P', icon: 'file' });
  if (isElectron && window.wtp.listBackups) cmd('Restore a backup…', backupsDialog, { icon: 'undo', top: false });
  cmd(
    'Switch light / dark theme',
    () => {
      store.settings.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      saveSettings();
      applyTheme();
      emitAll();
    },
    { icon: 'moon', top: false },
  );
  for (const s of SAMPLES)
    add('Samples', `Sample: ${s.title}`, () => newProj(s), { icon: 'sparkles', hint: 'open sample project' });
  if (isElectron && window.wtp.recentProjects) {
    try {
      for (const f of (await window.wtp.recentProjects()) || [])
        add('Recent projects', f.name, () => openRecent(f.path), { hint: f.folder, icon: 'open', top: true });
    } catch {
      /* none */
    }
  }
  return items;
}
async function showPalette() {
  openPalette(await paletteItems());
}

// ------------------------------------------------------------------ boot
export async function boot(root) {
  installErrorLog();
  buildShell(root);
  applyTheme();
  const splash = h(
    'div',
    { class: 'splash' },
    h('div', {
      class: 'si',
      html: `<div class="si-logo">${bannerImg(86)}</div><h2>WTP Designer</h2><p>Conventional Water Treatment Plant Design Suite</p><div class="si-bar"><span></span></div>`,
    }),
  );
  document.body.append(splash);
  // initial project: file passed by OS > autosave > sample (self-test: the first sample, nothing restored)
  let started = false;
  if (window.wtp?.selfTest) {
    setProject(SAMPLES[0].build(), null);
    started = true;
  } else if (isElectron) {
    const initial = await window.wtp.initialFile?.();
    if (initial) {
      try {
        setProject(normalise(JSON.parse(initial.content)), initial.path);
        afterOpen();
        started = true;
      } catch {
        /* ignore */
      }
    }
  }
  if (!started) {
    const a = await loadAutosave();
    if (a) {
      try {
        setProject(normalise(a.project), a.path);
        store.dirty = a.dirty ?? true;
        started = true;
      } catch (e) {
        logError('autosave restore', e);
      }
    }
    if (!started) setProject(newProject(), null);
  }
  on((what) => {
    if (what === 'results') {
      renderSidebar();
      renderStatus();
      current?.form?.update();
      renderResults();
      if (current?.full && (['dashboard', 'checks', 'compliance', 'chain'].includes(store.page) || current.page.live))
        renderMain();
      updateImpactDock();
    } else if (what === 'saved') renderStatus();
    else {
      renderSidebar();
      renderStatus();
      renderMain();
      updateImpactDock();
    }
  });
  mountImpactDock();
  renderSidebar();
  renderStatus();
  renderMain();
  document.addEventListener('keydown', onKey);
  // mouse side buttons: back / forward
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.button === 3 ? goBack() : goForward();
    }
  });
  // a project double-clicked in Explorer while the program is open: ask to save the open project first
  window.wtp?.onOpenFile?.(async (f) => {
    if (await confirmDiscard()) loadText(f.content, f.path);
  });
  installDrop();
  window.wtp?.onTrialExpired?.((t) => {
    Object.assign(edition, t || {}, { expired: true });
    enterRestricted();
    renderMain();
  });
  if (edition.trial && edition.expired) enterRestricted();
  else if (edition.trial && !sessionStorage.getItem('wtp-trial-seen')) {
    try {
      sessionStorage.setItem('wtp-trial-seen', '1');
    } catch {
      /* private mode */
    }
    setTimeout(
      () => toast(`Trial version – ${edition.daysLeft} day${edition.daysLeft === 1 ? '' : 's'} left`, 'info'),
      1600,
    );
  }
  window.wtp?.onCloseRequest?.(async () => {
    const ok = await confirmDiscard();
    if (ok) autosaveNow();
    window.wtp.closeResponse(ok);
  });
  setTimeout(() => {
    splash.style.opacity = '0';
    setTimeout(() => splash.remove(), 450);
  }, 900);
  if (window.wtp?.selfTest) setTimeout(runSelfTest, 1500);
}
