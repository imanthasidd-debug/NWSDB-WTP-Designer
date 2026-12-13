// NWSDB WTP Designer – Electron main process
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, nativeTheme, screen } = require('electron');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const fs = require('node:fs');
const os = require('node:os');
const files = require('./files.js');
const ratepack = require('./ratepack.js');

const APP_ID = 'lk.gov.nwsdb.wtpdesigner';
// The live 3D plant on the dashboard needs WebGL: where the graphics driver is blocked, let Chromium fall back to its
// software renderer (the app shows only its own local pages).
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
const TRIAL_DAYS = 0; // 0 = full edition; scripts/package-win.sh sets the number of days for the trial edition
let trial = null; // licence / trial status of this run (trial edition only)
const lic = () => require('./licence.js');
const trialNow = () => {
  if (!TRIAL_DAYS) return null;
  try {
    trial = lic().trialStatus(app.getPath('userData'), TRIAL_DAYS);
  } catch {
    trial = {
      trial: true,
      days: TRIAL_DAYS,
      expired: true,
      mode: 'restricted',
      daysLeft: 0,
      ends: '',
      started: '',
      machineId: '',
    };
  }
  return trial;
};
/** restricted mode after the trial: no exports (checked again at every export – the app may stay open for days) */
const trialBlocked = () => {
  if (!TRIAL_DAYS) return false;
  const t = trialNow();
  if (!t.expired) return false;
  if (win) {
    win.webContents.send('trial-expired', t);
    dialog.showMessageBox(win, {
      type: 'info',
      title: 'Restricted mode',
      message: 'The trial period of NWSDB WTP Designer has ended.',
      detail:
        'Exports are switched off. Enter a licence key (Help → Licence) to continue. Your project files (.wtpd) can still be saved and open in the full version.',
    });
  }
  return true;
};
const DIST = path.join(__dirname, '..', 'dist');
let win = null;
let forceClose = false;
let pendingFile = null;

// ------------------------------------------------------------------ app-data folders
// The trial licence stays in Electron's userData folder (roaming on Windows). The per-computer data – Recovery,
// Backups, Logs, Rates, the known-files list, window state and Chromium's session data (settings, caches) – go to the *local*
// app-data folder on Windows (%LOCALAPPDATA%\NWSDB WTP Designer), so a domain roaming profile stays small.
// Data of v1.10 and earlier is moved there from the roaming folder once.
const LOCAL_ROOT =
  process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, app.getName())
    : app.getPath('userData');
const MOVED = ['Recovery', 'Backups', 'Logs', 'Rates', 'known-files.json'];
let migrated = [];
try {
  migrated = files.migrateData(app.getPath('userData'), LOCAL_ROOT, MOVED, { copy: ['Local Storage'] });
  if (LOCAL_ROOT !== app.getPath('userData')) {
    // Chromium's own data (settings in Local Storage, caches) – Local Storage copied above, caches left behind removed
    migrated.push(
      ...files.migrateData(app.getPath('userData'), path.join(LOCAL_ROOT, 'Session'), [], { copy: ['Local Storage'] }),
    );
    app.setPath('sessionData', path.join(LOCAL_ROOT, 'Session'));
    for (const c of ['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Shared Dictionary'])
      fs.rmSync(path.join(app.getPath('userData'), c), { recursive: true, force: true });
  }
} catch {
  /* reported in the log once it is open (below) */
}
const dataDir = (sub) => {
  const d = path.join(LOCAL_ROOT, sub);
  fs.mkdirSync(d, { recursive: true });
  return d;
};
const { writeAtomic } = files;
const LOG_MAX = 1024 * 1024; // 1 MB, then wtp.log → wtp.1.log
/** append one entry to <app data>/Logs/wtp.log – never throws */
function logLine(level, where, msg) {
  try {
    const f = path.join(dataDir('Logs'), 'wtp.log');
    if (fs.existsSync(f) && fs.statSync(f).size > LOG_MAX) fs.renameSync(f, path.join(path.dirname(f), 'wtp.1.log'));
    const text = msg instanceof Error ? msg.stack || msg.message : String(msg);
    fs.appendFileSync(
      f,
      `${new Date().toISOString()} [${level}] ${where}: ${text.replace(/\r?\n/g, '\n    ')}\n`,
      'utf8',
    );
  } catch {
    /* logging must never break the program */
  }
}
// record main-process failures without changing Electron's own handling of them
process.on('uncaughtExceptionMonitor', (err) => logLine('error', 'main', err));
process.on('unhandledRejection', (err) => logLine('error', 'main (promise)', err));

const isProjectFile = (p) => typeof p === 'string' && files.PROJECT_EXT.test(p) && fs.existsSync(p);
const fileFromArgv = (argv) => argv.slice(1).find((a) => !a.startsWith('-') && isProjectFile(a)) || null;
// project files opened or saved here: the only paths the window may save to without the Save dialog
let knownList = null;
const known = () => (knownList ||= files.knownFiles(path.join(LOCAL_ROOT, 'known-files.json')));
// window position and the last folders used (Open / Save / Export dialogs start there)
const prefs = files.jsonStore(path.join(LOCAL_ROOT, 'window-state.json'));
const docsDir = () => {
  try {
    return app.getPath('documents');
  } catch {
    return os.homedir();
  }
};
const existingDir = (d) => (d && fs.existsSync(d) ? d : null);
const projectDir = () => existingDir(prefs.get().projectDir) || docsDir();
const exportDir = () => existingDir(prefs.get().exportDir) || existingDir(prefs.get().projectDir) || docsDir();
/** read a project file the user chose (dialog, double-click, command line) and remember it as a save target */
const readProject = (p) => {
  const content = fs.readFileSync(p, 'utf8');
  known().remember(p);
  prefs.set({ projectDir: path.dirname(p) });
  return { path: p, content };
};

// --self-test=<result.json>: a hidden window checks this computer (calculation, worker, pages, report, PDF, Excel,
// drawings, saving on this disk), writes the result and exits 0 (all passed) or 1 – for IT and the Windows CI job.
// It never touches the user's crash recovery, backups or recent files.
const SELF_TEST = (process.argv.find((a) => a.startsWith('--self-test=')) || '').slice('--self-test='.length);
const writeSelfTest = (res) => {
  try {
    fs.writeFileSync(
      SELF_TEST,
      JSON.stringify(
        {
          ...res,
          app: app.getVersion(),
          electron: process.versions.electron,
          os: `${os.type()} ${os.release()} ${os.arch()}`,
          edition: TRIAL_DAYS ? `trial (${TRIAL_DAYS} days)` : 'full',
          dataFolder: LOCAL_ROOT,
          settingsFolder: app.getPath('userData'),
          moved: migrated,
        },
        null,
        1,
      ),
    );
  } catch (err) {
    logLine('error', 'self-test', err);
  }
};

if (SELF_TEST) {
  /* a self-test runs beside an open copy of the program */
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const f = fileFromArgv(argv);
    // the window asks to save the open project first (app.js onOpenFile)
    if (f) win.webContents.send('open-file', readProject(f));
  });
}

let reloading = false;
function createWindow() {
  pendingFile = SELF_TEST ? null : fileFromArgv(process.argv);
  const st = prefs.get().window || {};
  const bounds = files.visibleBounds(
    st,
    screen.getAllDisplays().map((d) => d.workArea),
  );
  win = new BrowserWindow({
    width: 1520,
    height: 960,
    ...(bounds || {}),
    minWidth: 1100,
    minHeight: 680,
    show: false,
    title: TRIAL_DAYS && trial?.trial !== false ? 'NWSDB WTP Designer – Trial' : 'NWSDB WTP Designer',
    backgroundColor: '#0a3d7a',
    icon: path.join(DIST, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0a3d7a', symbolColor: '#ffffff', height: 40 },
    autoHideMenuBar: true,
    webPreferences: {
      devTools: !TRIAL_DAYS,
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: !SELF_TEST, // the self-test window is hidden
    },
  });
  win.loadFile(path.join(DIST, 'index.html'));
  win.once('ready-to-show', () => {
    if (SELF_TEST) return; // stays hidden
    if (!bounds || st.maximized !== false) win.maximize(); // first start, or closed maximised
    win.show();
  });
  if (SELF_TEST)
    setTimeout(() => {
      writeSelfTest({ ok: false, error: 'no result within 180 s' });
      app.exit(2);
    }, 180000).unref?.();
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // the window never navigates away from the program (a file dropped outside the drop area, a link): web links open
  // in the browser, everything else is ignored
  win.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (/^https?:/.test(url)) shell.openExternal(url);
  });
  win.on('close', (e) => {
    try {
      prefs.set({ window: { ...win.getNormalBounds(), maximized: win.isMaximized() } });
    } catch {
      /* window already gone */
    }
    if (forceClose) return;
    e.preventDefault();
    win.webContents.send('close-request');
  });
  win.on('closed', () => {
    win = null;
  });
  // never trap the user if the window stops responding or crashes: offer to reload it – the work comes back from
  // crash recovery (autosave every 1.5 s) – or to close the program
  let askedHang = false;
  win.on('unresponsive', async () => {
    forceClose = true; // closing must work even if the window cannot answer the close request
    logLine('warn', 'window', 'renderer not responding');
    if (SELF_TEST || askedHang || !win) return;
    askedHang = true;
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'Not responding',
      message: 'The program is not responding.',
      detail:
        'A long calculation or export may still finish. Wait, or reload the window – your work up to the last few seconds comes back.',
      buttons: ['Wait', 'Reload the window', 'Close the program'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    askedHang = false;
    if (!win) return;
    if (response === 1) {
      reloading = true;
      win.webContents.forcefullyCrashRenderer();
      win.webContents.reload();
    } else if (response === 2) win.close();
  });
  win.on('responsive', () => {
    forceClose = false;
  });
  win.webContents.on('render-process-gone', async (_e, d) => {
    logLine('error', 'renderer', `process gone: ${d?.reason} (exit ${d?.exitCode})`);
    if (SELF_TEST) {
      writeSelfTest({ ok: false, error: `window stopped: ${d?.reason}` });
      app.exit(3);
      return;
    }
    if (reloading) {
      reloading = false;
      return;
    }
    if (!win || d?.reason === 'clean-exit') return;
    forceClose = true;
    const { response } = await dialog.showMessageBox(win, {
      type: 'error',
      title: 'Window stopped',
      message: 'The program window stopped unexpectedly.',
      detail: 'Reload it to carry on – your work up to the last few seconds comes back. The error is in the log.',
      buttons: ['Reload the window', 'Close the program'],
      defaultId: 0,
      noLink: true,
    });
    if (!win) return;
    if (response === 0) {
      forceClose = false;
      win.webContents.reload();
    } else win.close();
  });
}

// Minimal application menu (hidden title bar) – keeps zoom / full-screen / dev-tools accelerators
Menu.setApplicationMenu(
  Menu.buildFromTemplate([
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomIn', accelerator: 'CmdOrCtrl+=', visible: false },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools', accelerator: 'CmdOrCtrl+Shift+I' },
        { role: 'reload', accelerator: 'CmdOrCtrl+Shift+R' },
      ],
    },
  ]),
);

app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  trialNow();
  logLine(
    'info',
    'start',
    `${app.getName()} ${app.getVersion()} · Electron ${process.versions.electron} · ${os.type()} ${os.release()} ${os.arch()}${SELF_TEST ? ' · self-test' : ''}`,
  );
  if (migrated.length) logLine('info', 'data', `moved to ${LOCAL_ROOT}: ${migrated.join(', ')}`);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ------------------------------------------------------------------ IPC
// Only the program's own page may use the bridge (defence in depth: the window cannot navigate elsewhere).
const INDEX = path.join(DIST, 'index.html');
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
function trusted(e) {
  try {
    const u = e.senderFrame?.url || '';
    return !!win && e.sender === win.webContents && u.startsWith('file:') && same(fileURLToPath(u), INDEX);
  } catch {
    return false;
  }
}
const refuse = (name) => logLine('warn', 'ipc', `${name} refused: not sent by the program window`);
const handle = (name, fn) =>
  ipcMain.handle(name, (e, ...a) => {
    if (!trusted(e)) {
      refuse(name);
      return null;
    }
    return fn(e, ...a);
  });
const on = (name, fn) =>
  ipcMain.on(name, (e, ...a) => {
    if (!trusted(e)) {
      refuse(name);
      e.returnValue = null;
      return;
    }
    return fn(e, ...a);
  });
/** a file could not be written: say why in plain words (the commonest case: the file is open in Excel) */
async function writeFailed(err, p, what = 'file') {
  logLine('error', 'write', err);
  const busy = ['EBUSY', 'EPERM', 'EACCES'].includes(err?.code);
  await dialog.showMessageBox(win, {
    type: 'error',
    title: 'Not saved',
    message: `Could not save the ${what} ${path.basename(p)}.`,
    detail: busy
      ? 'The file is open in another program (for example Excel or a PDF viewer), or the folder is read-only. Close the file and try again, or save it under another name.'
      : `${err?.message || err}\n\nThe drive may not be connected or may be full. Try another folder.`,
  });
  return null;
}
const FILTERS = {
  wtpd: [{ name: 'WTP Designer project', extensions: ['wtpd'] }],
  pdf: [{ name: 'PDF document', extensions: ['pdf'] }],
  xlsx: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
  dxf: [{ name: 'AutoCAD DXF', extensions: ['dxf'] }],
  svg: [{ name: 'SVG image', extensions: ['svg'] }],
  png: [{ name: 'PNG image', extensions: ['png'] }],
  csv: [{ name: 'CSV', extensions: ['csv'] }],
  zip: [{ name: 'ZIP archive', extensions: ['zip'] }],
  json: [{ name: 'JSON', extensions: ['json'] }],
};
const toBuffer = (data) =>
  typeof data === 'string'
    ? Buffer.from(data, 'utf8')
    : Buffer.from(data instanceof ArrayBuffer ? new Uint8Array(data) : data);

on('trial-status', (e) => {
  e.returnValue = TRIAL_DAYS ? trial || trialNow() : null;
});
handle('licence-activate', (_e, key) => {
  if (!TRIAL_DAYS) return { ok: false, error: 'This copy is already the full version.' };
  let res;
  try {
    res = lic().activate(app.getPath('userData'), key);
  } catch (err) {
    res = { ok: false, error: String(err.message || err) };
  }
  if (res.ok) {
    trialNow();
    setTimeout(() => {
      if (win) win.reload();
    }, 1200);
  }
  return { ...res, status: trial };
});
// re-check every hour: a trial that ends while the program is open switches to restricted mode
if (TRIAL_DAYS)
  setInterval(() => {
    const was = trial?.expired;
    const t = trialNow();
    if (t.expired && !was && win) win.webContents.send('trial-expired', t);
  }, 3600 * 1000).unref?.();
// the file the program was started with – given once (a reload of the window restores crash recovery instead)
handle('initial-file', () => {
  const f = pendingFile;
  pendingFile = null;
  return f ? readProject(f) : null;
});
handle('open-project', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open project',
    defaultPath: projectDir(),
    properties: ['openFile'],
    filters: [...FILTERS.wtpd, ...FILTERS.json],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  app.addRecentDocument(r.filePaths[0]);
  return readProject(r.filePaths[0]);
});
// File → Recent projects (only files this program opened or saved, that still exist)
handle('recent-projects', () => (SELF_TEST ? [] : known().recent(8)));
handle('open-recent', (_e, p) =>
  typeof p === 'string' && known().allowed(p) && fs.existsSync(p) ? readProject(p) : null,
);
// a .wtpd file dropped on the window (path from the preload, webUtils.getPathForFile)
handle('open-dropped', (_e, p) => {
  if (typeof p !== 'string' || !path.isAbsolute(p) || !files.PROJECT_EXT.test(p) || !fs.existsSync(p)) return null;
  if (fs.statSync(p).size > 50 * 2 ** 20) return null; // not a project file
  app.addRecentDocument(p);
  return readProject(p);
});
handle('save-project', async (_e, content, filePath, defaultName) => {
  const asked = typeof filePath === 'string' && path.isAbsolute(filePath) ? path.resolve(filePath) : null;
  // the window may overwrite only a file this program opened or saved; any other path goes through the Save dialog
  let p = asked && known().allowed(asked) ? asked : null;
  let suggest = asked && files.PROJECT_EXT.test(asked) ? asked : path.join(projectDir(), defaultName || 'project.wtpd');
  if (p && known().changed(p)) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      title: 'File changed',
      message: `${path.basename(p)} was changed by another program after you opened it.`,
      detail:
        'Someone else may have saved it (for example on a shared drive). Save your version under a new name to keep both, or overwrite the file with your version.',
      buttons: ['Save as…', 'Overwrite', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (response === 2) return null;
    if (response === 0) {
      p = null;
      suggest = asked.replace(files.PROJECT_EXT, '') + ' (my version).wtpd';
    }
  }
  if (!p) {
    const r = await dialog.showSaveDialog(win, { title: 'Save project', defaultPath: suggest, filters: FILTERS.wtpd });
    if (r.canceled || !r.filePath) return null;
    p = files.PROJECT_EXT.test(r.filePath) ? r.filePath : `${r.filePath}.wtpd`;
  }
  try {
    files.saveProjectFile(p, String(content)); // new file flushed, previous version kept as <name>.wtpd.bak
  } catch (err) {
    return writeFailed(err, p, 'project');
  }
  known().remember(p);
  prefs.set({ projectDir: path.dirname(p) });
  app.addRecentDocument(p);
  return p;
});
handle('save-file', async (_e, defaultName, data) => {
  if (trialBlocked()) return null;
  const ext = path.extname(defaultName).slice(1).toLowerCase();
  const r = await dialog.showSaveDialog(win, {
    title: 'Export',
    defaultPath: path.join(exportDir(), path.basename(String(defaultName))),
    filters: FILTERS[ext] || [],
  });
  if (r.canceled || !r.filePath) return null;
  try {
    fs.writeFileSync(r.filePath, toBuffer(data));
  } catch (err) {
    return writeFailed(err, r.filePath);
  }
  prefs.set({ exportDir: path.dirname(r.filePath) });
  return r.filePath;
});
/** print an HTML document to PDF in a hidden window without scripts (A4 report with header / footer, or A3 sheets) */
async function renderPDF(html, headerText = '', opts = {}) {
  const tmp = path.join(os.tmpdir(), `wtp-report-${process.pid}-${Date.now()}.html`);
  fs.writeFileSync(tmp, html, 'utf8');
  const pw = new BrowserWindow({
    show: false,
    width: opts.pageSize === 'A3' ? 1600 : 1000,
    height: 1400,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
  });
  try {
    await pw.loadFile(tmp);
    await new Promise((res) => setTimeout(res, 600));
    const esc = (s) => String(s || '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    return await pw.webContents.printToPDF(
      opts.pageSize === 'A3'
        ? {
            pageSize: 'A3',
            landscape: true,
            printBackground: true,
            displayHeaderFooter: false,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            preferCSSPageSize: true,
          }
        : {
            pageSize: 'A4',
            printBackground: true,
            displayHeaderFooter: true,
            headerTemplate: `<div style="font-size:7px;font-family:Segoe UI,Arial;color:#7a889c;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>National Water Supply &amp; Drainage Board – ${esc(opts.docName || 'WTP Design Report')}</span><span>${esc(headerText)}</span></div>`,
            footerTemplate:
              '<div style="font-size:7px;font-family:Segoe UI,Arial;color:#7a889c;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>NWSDB WTP Designer</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>',
            margins: { top: 0.6, bottom: 0.6, left: 0.5, right: 0.5 },
            preferCSSPageSize: false,
          },
    );
  } finally {
    pw.destroy();
    fs.rm(tmp, () => {});
  }
}
handle('export-pdf', async (_e, html, defaultName, headerText, opts = {}) => {
  if (trialBlocked()) return null;
  const r = await dialog.showSaveDialog(win, {
    title: opts.title || 'Export design report',
    defaultPath: path.join(exportDir(), path.basename(String(defaultName || 'design-report.pdf'))),
    filters: FILTERS.pdf,
  });
  if (r.canceled || !r.filePath) return null;
  const pdf = await renderPDF(String(html), headerText, opts);
  try {
    fs.writeFileSync(r.filePath, pdf);
  } catch (err) {
    return writeFailed(err, r.filePath, 'PDF');
  }
  prefs.set({ exportDir: path.dirname(r.filePath) });
  shell.openPath(r.filePath);
  return r.filePath;
});
on('set-title', (_e, title) => {
  if (win) win.setTitle(title);
});
on('set-theme', (_e, theme) => {
  if (!win) return;
  nativeTheme.themeSource = theme === 'dark' ? 'dark' : 'light';
  try {
    win.setTitleBarOverlay({ color: theme === 'dark' ? '#0b2547' : '#0a3d7a', symbolColor: '#ffffff', height: 40 });
  } catch {
    /* not supported on this platform */
  }
});
on('close-response', async (_e, ok) => {
  if (!ok) relaunch = false;
  if (!ok || !win) return;
  await autosaveWriter?.idle(); // the last autosave reaches the disk before the program ends
  forceClose = true;
  win?.close();
});
on('quit', () => {
  if (win) win.close();
});

// ------------------------------------------------------------------ autosave (crash recovery) and backups
// written in the background, newest content only, so a big project never holds up the window
let autosaveWriter = null;
const autosaver = () =>
  (autosaveWriter ||= files.coalescedWriter(path.join(dataDir('Recovery'), 'autosave.json'), (err) =>
    logLine('error', 'autosave', err),
  ));
on('autosave-write', (_e, content) => {
  if (SELF_TEST) return; // never replace the user's crash recovery
  autosaver().write(String(content));
});
handle('autosave-read', () => {
  try {
    const f = path.join(dataDir('Recovery'), 'autosave.json');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  } catch (err) {
    logLine('error', 'autosave', err);
    return null;
  }
});
const BACKUPS_KEEP = 20; // per project
const BACKUPS_MAX_BYTES = 500 * 2 ** 20; // whole Backups folder; projects without a backup for a year are removed
let lastPrune = 0;
const pruneBackups = (keepDir) => {
  if (Date.now() - lastPrune < 3600 * 1000) return; // at most once an hour
  lastPrune = Date.now();
  try {
    const n = files.pruneBackups(dataDir('Backups'), { maxBytes: BACKUPS_MAX_BYTES, maxAgeDays: 365, keepDir });
    if (n) logLine('info', 'backup', `${n} old backup file(s) removed (folder size limit / not used for a year)`);
  } catch (err) {
    logLine('error', 'backup', err);
  }
};
const safeName = (s) =>
  String(s || 'project')
    // eslint-disable-next-line no-control-regex -- control characters are not allowed in Windows file names
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 60) || 'project';
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
handle('backup-write', (_e, content, name) => {
  if (SELF_TEST) return null;
  try {
    const dir = path.join(dataDir('Backups'), safeName(name));
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `${stamp()}.wtpd`);
    writeAtomic(f, String(content));
    const all = fs
      .readdirSync(dir)
      .filter((x) => x.endsWith('.wtpd'))
      .sort();
    for (const old of all.slice(0, Math.max(0, all.length - BACKUPS_KEEP)))
      fs.rmSync(path.join(dir, old), { force: true });
    pruneBackups(path.basename(dir));
    return f;
  } catch (err) {
    logLine('error', 'backup', err);
    return null;
  }
});
handle('backups-list', () => {
  const out = [];
  try {
    const root = dataDir('Backups');
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      for (const f of fs.readdirSync(path.join(root, d.name))) {
        if (!f.endsWith('.wtpd')) continue;
        const p = path.join(root, d.name, f);
        const st = fs.statSync(p);
        out.push({ project: d.name, file: f, path: p, when: st.mtimeMs, size: st.size });
      }
    }
  } catch (err) {
    logLine('error', 'backup', err);
  }
  return out.sort((a, b) => b.when - a.when).slice(0, 80);
});
handle('backup-read', (_e, p) => {
  const root = dataDir('Backups');
  const full = path.resolve(String(p || ''));
  if (!full.startsWith(root + path.sep) || !full.endsWith('.wtpd') || !fs.existsSync(full)) return null; // only files in the Backups folder
  return { path: null, content: fs.readFileSync(full, 'utf8') }; // opened as unsaved work, never a save target
});
handle('open-data-folder', (_e, sub) =>
  shell.openPath(dataDir(['Backups', 'Logs', 'Recovery', 'Rates'].includes(sub) ? sub : 'Backups')),
);

// ------------------------------------------------------------------ rate packs (<app data>/Rates, signed .wtprates files)
let rates = null; // { pack, file, rejected } – read once: a pack takes effect when the program starts
const ratesNow = () => {
  if (rates) return rates;
  rates = ratepack.loadPacks(dataDir('Rates'), { appVersion: app.getVersion() });
  for (const r of rates.rejected) logLine('warn', 'rates', `${r.file} not used: ${r.error}`);
  if (rates.pack) logLine('info', 'rates', `using ${rates.pack.id} (${rates.file})`);
  return rates;
};
on('rate-pack', (e) => {
  try {
    const r = ratesNow();
    e.returnValue = { pack: r.pack, file: r.file, rejected: r.rejected };
  } catch (err) {
    logLine('error', 'rates', err);
    e.returnValue = { pack: null, file: '', rejected: [] };
  }
});
handle('rates-install', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Install a rate pack',
    defaultPath: exportDir(),
    properties: ['openFile'],
    filters: [{ name: 'WTP Designer rate pack', extensions: ['wtprates'] }],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  try {
    const text = fs.readFileSync(r.filePaths[0], 'utf8');
    const v = ratepack.verifyPack(text, { appVersion: app.getVersion() });
    if (!v.ok) return v;
    writeAtomic(path.join(dataDir('Rates'), `${safeName(v.pack.id)}.wtprates`), text);
    logLine('info', 'rates', `installed ${v.pack.id} from ${r.filePaths[0]}`);
    return { ok: true, pack: v.pack };
  } catch (err) {
    logLine('error', 'rates', err);
    return { ok: false, error: String(err.message || err) };
  }
});
handle('rates-remove', () => {
  try {
    const dir = dataDir('Rates');
    for (const n of fs.readdirSync(dir)) if (/\.wtprates$/i.test(n)) fs.rmSync(path.join(dir, n), { force: true });
    logLine('info', 'rates', 'rate packs removed – built-in rates from the next start');
    return true;
  } catch (err) {
    logLine('error', 'rates', err);
    return false;
  }
});
// restart (new rates): the window is closed the normal way (asks to save), then the program starts again
let relaunch = false;
on('restart', () => {
  relaunch = true;
  if (win) win.close();
});
app.on('will-quit', () => {
  if (relaunch) app.relaunch();
});

// ------------------------------------------------------------------ self-test (--self-test=<file>)
on('self-test-mode', (e) => {
  e.returnValue = !!SELF_TEST;
});
handle('self-test-pdf', async (_e, html) => {
  if (!SELF_TEST) return null;
  const pdf = await renderPDF(String(html), 'self-test');
  return { bytes: pdf.length, pdf: pdf.subarray(0, 5).toString() === '%PDF-' };
});
// saving on this computer's disk: a folder with spaces and Sinhala / Tamil letters, save twice (→ .bak), read back
handle('self-test-files', (_e, content) => {
  if (!SELF_TEST) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'WTP self-test සිංහල தமிழ் '));
  try {
    const p = path.join(dir, 'Test plant – ජල.wtpd');
    files.saveProjectFile(p, String(content));
    files.saveProjectFile(p, String(content));
    const back = fs.readFileSync(p, 'utf8');
    const kf = files.knownFiles(path.join(dir, 'known.json'));
    kf.remember(p);
    return {
      ok: back === String(content) && fs.existsSync(`${p}.bak`) && kf.allowed(p) && !kf.changed(p),
      path: p,
    };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
on('self-test-result', (_e, res) => {
  if (!SELF_TEST) return;
  writeSelfTest(res || { ok: false, error: 'empty result' });
  logLine(res?.ok ? 'info' : 'error', 'self-test', `${res?.ok ? 'passed' : 'FAILED'} → ${SELF_TEST}`);
  app.exit(res?.ok ? 0 : 1);
});

// ------------------------------------------------------------------ error log and diagnostics
on('log', (_e, level, where, msg) =>
  logLine(
    ['error', 'warn', 'info'].includes(level) ? level : 'info',
    String(where).slice(0, 80),
    String(msg).slice(0, 8000),
  ),
);
handle('log-read', (_e, n = 120) => {
  try {
    const dir = dataDir('Logs');
    const text = ['wtp.1.log', 'wtp.log']
      .map((f) => path.join(dir, f))
      .filter((f) => fs.existsSync(f))
      .map((f) => fs.readFileSync(f, 'utf8'))
      .join('');
    return text
      .split('\n')
      .filter(Boolean)
      .slice(-Math.max(1, Math.min(1000, +n || 120)))
      .join('\n');
  } catch {
    return '';
  }
});
handle('diagnostics', () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  node: process.versions.node,
  os: `${os.type()} ${os.release()} ${os.arch()}`,
  cpu: os.cpus()[0]?.model || '',
  cores: os.cpus().length,
  memGB: +(os.totalmem() / 2 ** 30).toFixed(1),
  locale: app.getLocale(),
  edition: TRIAL_DAYS ? `trial (${TRIAL_DAYS} days)` : 'full',
  rates: rates?.pack ? `${rates.pack.id} (${rates.file})` : 'built-in',
  dataFolder: LOCAL_ROOT,
  settingsFolder: app.getPath('userData'),
}));
