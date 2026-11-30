// Real Electron app: calculation worker, crash-recovery autosave, timestamped backups, error log and diagnostics.
// Needs Playwright and a Linux Electron binary (Linux: run under Xvfb):
//   PLAYWRIGHT_PATH=… ELECTRON_PATH=…/electron xvfb-run -a node test/electron-desktop.test.cjs <scratch dir>
// The app runs with HOME / XDG_CONFIG_HOME in <scratch dir>, so the user's own settings are never touched.
const { _electron: electron } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const path = require('path');
const fs = require('fs');

const scratch = path.resolve(process.argv[2] || fs.mkdtempSync(path.join(require('os').tmpdir(), 'wtp-rec-')));
const home = path.join(scratch, 'home');
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(home, { recursive: true });
let pass = 0,
  fail = 0;
const ok = (c, msg) => {
  if (c) {
    pass++;
    console.log('✓ ' + msg);
  } else {
    fail++;
    console.log('✗ ' + msg);
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch() {
  const app = await electron.launch({
    executablePath: process.env.ELECTRON_PATH || require('electron'),
    args: ['--no-sandbox', path.resolve(__dirname, '..')],
    env: {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: path.join(home, '.config'),
      APPDATA: path.join(home, 'AppData'),
    },
  });
  const win = await app.firstWindow();
  await win.waitForTimeout(2500);
  return { app, win };
}
const nav = (win, t) =>
  win.evaluate(
    (t) => [...document.querySelectorAll('.nav')].find((n) => n.textContent.trim().startsWith(t)).click(),
    t,
  );

(async () => {
  // ---- first run: edit, autosave, save (backup), renderer error → log
  let { app, win } = await launch();
  const userData = await app.evaluate(({ app }) => app.getPath('userData'));
  console.log('userData:', userData);
  await nav(win, 'Project setup');
  await win.waitForTimeout(500);
  await win.fill('.field[data-k=name] input', 'Recovery test plant');
  await win.waitForTimeout(2600);
  const autoFile = path.join(userData, 'Recovery', 'autosave.json');
  const rec1 = fs.existsSync(autoFile) ? JSON.parse(fs.readFileSync(autoFile, 'utf8')) : null;
  ok(
    rec1 && rec1.project.inputs.setup.name === 'Recovery test plant' && rec1.dirty === true,
    'autosave file written after an edit (unsaved)',
  );
  const thread = await win.evaluate(() => document.querySelector('[data-thread]')?.dataset.thread);
  ok(thread === 'worker', `typing is calculated in the background worker (${thread})`);

  const savePath = path.join(scratch, 'saved-project.wtpd');
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, savePath);
  await win.keyboard.press('Control+s');
  await win.waitForTimeout(1500);
  ok(fs.existsSync(savePath), 'project saved');
  const bdir = path.join(userData, 'Backups');
  const backups = fs.existsSync(bdir)
    ? fs.readdirSync(bdir).flatMap((d) => fs.readdirSync(path.join(bdir, d)).map((f) => path.join(d, f)))
    : [];
  ok(backups.length === 1 && /\.wtpd$/.test(backups[0]), `backup made at save (${backups[0]})`);
  const rec2 = JSON.parse(fs.readFileSync(autoFile, 'utf8'));
  ok(rec2.dirty === false && rec2.path === savePath, 'autosave marked as saved, with the file path');

  // ---- safe save: second save keeps the previous version as .bak
  await win.fill('.field[data-k=name] input', 'Recovery test plant v2');
  await win.waitForTimeout(300);
  await win.keyboard.press('Control+s');
  await win.waitForTimeout(1200);
  const bak = savePath + '.bak';
  ok(
    fs.existsSync(bak) &&
      /"Recovery test plant"/.test(fs.readFileSync(bak, 'utf8')) &&
      /Recovery test plant v2/.test(fs.readFileSync(savePath, 'utf8')),
    'second save: new version written, previous kept as .wtpd.bak',
  );

  // ---- another program changes the file: a warning before it is overwritten
  const extra = JSON.parse(fs.readFileSync(savePath, 'utf8'));
  extra.inputs.setup.name = 'Changed on the shared drive';
  fs.writeFileSync(savePath, JSON.stringify(extra, null, 1));
  await app.evaluate(({ dialog }) => {
    globalThis.__boxes = [];
    dialog.showMessageBox = async (_w, o) => {
      globalThis.__boxes.push(o.title);
      return { response: 1 }; // Overwrite
    };
  });
  await win.keyboard.press('Control+s');
  await win.waitForTimeout(1200);
  const boxes = await app.evaluate(() => globalThis.__boxes);
  ok(
    boxes.includes('File changed') && /Recovery test plant v2/.test(fs.readFileSync(savePath, 'utf8')),
    `external change warned before overwrite (${boxes.join(', ')})`,
  );

  // ---- the window cannot write to a path it did not open or save: the Save dialog opens instead
  const elsewhere = path.join(scratch, 'not-chosen.wtpd');
  fs.rmSync(elsewhere, { force: true });
  await app.evaluate(({ dialog }) => {
    globalThis.__saveDialogs = 0;
    dialog.showSaveDialog = async () => {
      globalThis.__saveDialogs++;
      return { canceled: true };
    };
  });
  const r = await win.evaluate((p) => window.wtp.saveProject('{"inputs":{}}', p, 'x.wtpd'), elsewhere);
  const dialogs = await app.evaluate(() => globalThis.__saveDialogs);
  ok(r === null && dialogs === 1 && !fs.existsSync(elsewhere), 'save to an unknown path asks with the Save dialog');
  await app.evaluate(({ dialog }, p) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: p });
  }, savePath);

  await win.evaluate(() =>
    setTimeout(() => {
      throw new Error('recovery-test boom');
    }, 0),
  );
  await win.waitForTimeout(800);
  const logFile = path.join(userData, 'Logs', 'wtp.log');
  const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  ok(/\[info\] start: .*Electron 44/.test(log), 'log: start line with versions');
  ok(/\[error\] renderer: .*recovery-test boom/.test(log), 'log: uncaught renderer error recorded');

  // diagnostics
  await nav(win, 'Settings');
  await win.waitForTimeout(500);
  await win.click('button:has-text("Copy diagnostics")');
  await win.waitForTimeout(1200);
  const diag = await win.evaluate(() => document.querySelector('.modal textarea')?.value || '');
  ok(
    /Electron 44\.7\.0/.test(diag) && /recovery-test boom/.test(diag) && /Data folder:/.test(diag),
    'Copy diagnostics: versions, data folder and recent log',
  );
  await win.click('.modal button:has-text("Close")');

  // unsaved edit, then a hard crash (process killed – no close dialog, no flush)
  await nav(win, 'Project setup');
  await win.waitForTimeout(400);
  await win.fill('.field[data-k=name] input', 'After save – unsaved edit');
  await win.waitForTimeout(2600);
  app.process().kill('SIGKILL');
  await wait(800);

  // a damaged rate pack in the Rates folder is not used, and is listed in Settings → Rates
  fs.mkdirSync(path.join(userData, 'Rates'), { recursive: true });
  fs.writeFileSync(
    path.join(userData, 'Rates', 'damaged.wtprates'),
    '{"format":"nwsdb-wtp-rates","data":"e30","sig":"AAAA"}',
  );

  // ---- second run: the unsaved edit comes back, marked unsaved
  ({ app, win } = await launch());
  const st = await win.evaluate(() => ({
    name: document.querySelector('.titlebar .pname')?.textContent || '',
    dirty: getComputedStyle(document.querySelector('.titlebar .dirty')).display !== 'none',
  }));
  ok(
    /After save – unsaved edit/.test(st.name) && st.dirty,
    `restored after crash: "${st.name}", unsaved badge ${st.dirty}`,
  );

  // ---- a project opened from Explorer while there are unsaved changes: the program asks first
  const other = { ...JSON.parse(fs.readFileSync(savePath, 'utf8')) };
  other.inputs.setup.name = 'Opened from Explorer';
  await app.evaluate(({ BrowserWindow }, f) => BrowserWindow.getAllWindows()[0].webContents.send('open-file', f), {
    path: path.join(scratch, 'explorer.wtpd'),
    content: JSON.stringify(other),
  });
  await win.waitForTimeout(600);
  const asked = await win.locator('.modal:has-text("Unsaved changes")').count();
  await win.click('.modal button:has-text("Cancel")');
  await win.waitForTimeout(300);
  const kept = await win.evaluate(() => document.querySelector('.titlebar .pname')?.textContent || '');
  ok(asked === 1 && /After save – unsaved edit/.test(kept), `open from Explorer asks to save first (kept "${kept}")`);

  // ---- File → Recent projects lists the saved project
  await win.click('.titlebar button:has-text("File")');
  await win.waitForTimeout(400);
  const recentItems = await win.locator('.menu .mi', { hasText: 'saved-project.wtpd' }).count();
  ok(recentItems === 1, 'File menu: recent projects');
  await win.keyboard.press('Escape');
  await win.mouse.click(5, 300);
  await win.waitForTimeout(200);

  // ---- bulky data in its own folder, window state remembered
  const ws = path.join(userData, 'window-state.json');
  ok(fs.existsSync(path.join(userData, 'known-files.json')), 'known files list in the data folder');
  ok(
    fs.existsSync(ws) && JSON.parse(fs.readFileSync(ws, 'utf8')).projectDir === scratch,
    'last project folder remembered',
  );

  // restore a backup through the File menu
  await win.click('.titlebar button:has-text("File")');
  await win.waitForTimeout(200);
  await win.click('.menu .mi:has-text("Restore a backup")');
  await win.waitForTimeout(600);
  const rows = await win.locator('.modal table.res tbody tr').count();
  // the two saved versions (the project was renamed in between), and the recovered unsaved work (backed up when
  // it was restored)
  ok(rows === 3, `backup list shows ${rows} backups (2 saved versions + recovered work)`);
  await win
    .locator('.modal table.res tbody tr', { hasText: 'Recovery test plant', hasNotText: 'v2' })
    .locator('button:has-text("Open")')
    .click();
  await win.waitForTimeout(500);
  if (await win.locator('.modal button:has-text("Don\'t save")').count())
    await win.click('.modal button:has-text("Don\'t save")');
  await win.waitForTimeout(1200);
  const name2 = await win.evaluate(() => document.querySelector('.titlebar .pname')?.textContent || '');
  ok(/Recovery test plant/.test(name2), `backup opened: "${name2}"`);

  await nav(win, 'Settings');
  await win.waitForTimeout(500);
  let ratesCard = await win.evaluate(
    () => [...document.querySelectorAll('.card')].find((c) => /^Rates/.test(c.textContent.trim()))?.textContent || '',
  );
  ok(/built-in/.test(ratesCard) && /damaged\.wtprates not used/.test(ratesCard), 'damaged rate pack not used, listed');

  // ---- a rate pack handed over by the main process (its signature check is tested in test/ratepack.test.mjs):
  // the window and the calculation worker both use it
  const testPack = {
    id: 'E2E-TEST-RATES',
    title: 'E2E test rates',
    issued: '2027-01-15',
    set: { 'RB.usd': 400, 'CHEM.alum.v': 200 },
  };
  await app.evaluate(({ ipcMain }, pack) => {
    ipcMain.removeAllListeners('rate-pack');
    ipcMain.on('rate-pack', (e) => {
      e.returnValue = { pack, file: 'e2e.wtprates', rejected: [] };
    });
  }, testPack);
  await win.reload();
  await win.waitForTimeout(2500);
  await nav(win, 'Settings');
  await win.waitForTimeout(500);
  ratesCard = await win.evaluate(
    () => [...document.querySelectorAll('.card')].find((c) => /^Rates/.test(c.textContent.trim()))?.textContent || '',
  );
  ok(/E2E-TEST-RATES/.test(ratesCard) && /2 changes/.test(ratesCard), 'rate pack in use shown in Settings → Rates');
  await nav(win, 'Project setup');
  await win.waitForTimeout(500);
  await win.fill('.field[data-k=name] input', 'Rate pack plant');
  await win.waitForTimeout(2600);
  const thread2 = await win.evaluate(() => document.querySelector('[data-thread]')?.dataset.thread);
  ok(thread2 === 'worker', `worker accepted with the same rate pack (${thread2})`);
  // ---- the window crashes: the program offers to reload it, and the work comes back from crash recovery
  await win.waitForTimeout(1800); // last edit autosaved
  await app.evaluate(({ dialog, BrowserWindow }) => {
    globalThis.__crashBox = '';
    dialog.showMessageBox = async (_w, o) => {
      globalThis.__crashBox = o.title;
      return { response: 0 }; // Reload the window
    };
    BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer();
  });
  await wait(4000);
  const crashBox = await app.evaluate(() => globalThis.__crashBox);
  // Playwright keeps the crashed page object: read the reloaded window through the main process
  const back = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
      "document.querySelector('.titlebar .pname')?.textContent || ''",
    ),
  );
  ok(crashBox === 'Window stopped' && /Rate pack plant/.test(back), `crash: reload offered, work restored ("${back}")`);

  // ---- the window never navigates away from the program, e.g. to a file dropped outside the drop area
  const navUrl = await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    await wc.executeJavaScript("location.href = 'file:///etc/hostname'; 1");
    await new Promise((r) => setTimeout(r, 800));
    return wc.getURL();
  });
  ok(/index\.html$/.test(navUrl), `navigation away is blocked (${navUrl.split('/').pop()})`);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()));
  await app.close().catch(() => {});
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
