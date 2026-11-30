// File handling of the desktop program (electron/files.js): safe save with .bak, background autosave writes, the
// save allow-list / external-change check and the Backups folder limits. Plain Node – no Electron needed.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const files = require('../electron/files.js');

let pass = 0,
  fail = 0;
const ok = (c, msg) => {
  if (c) pass++;
  else {
    fail++;
    console.error('✗ ' + msg);
  }
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtp-files-'));
const proj = (name) => JSON.stringify({ app: 'NWSDB WTP Designer', inputs: { setup: { name } } });

(async () => {
  // ---- safe save
  const f = path.join(dir, 'plant.wtpd');
  files.saveProjectFile(f, proj('A'));
  ok(JSON.parse(fs.readFileSync(f, 'utf8')).inputs.setup.name === 'A', 'save: new file written');
  ok(
    !fs.existsSync(`${f}.bak`) && !fs.existsSync(`${f}.saving`),
    'save: no .bak for a new file, no temporary file left',
  );
  files.saveProjectFile(f, proj('B'));
  ok(JSON.parse(fs.readFileSync(f, 'utf8')).inputs.setup.name === 'B', 'save: file replaced');
  ok(JSON.parse(fs.readFileSync(`${f}.bak`, 'utf8')).inputs.setup.name === 'A', 'save: previous version kept as .bak');
  let threw = false;
  try {
    files.saveProjectFile(f, '{"broken": ');
  } catch {
    threw = true;
  }
  ok(
    threw && JSON.parse(fs.readFileSync(f, 'utf8')).inputs.setup.name === 'B',
    'save: invalid content refused, file unchanged',
  );
  threw = false;
  try {
    files.saveProjectFile(f, '{"no":"inputs"}');
  } catch {
    threw = true;
  }
  ok(threw, 'save: JSON that is not a project refused');

  // ---- background autosave: one write at a time, newest content wins
  const a = path.join(dir, 'autosave.json');
  const errs = [];
  const w = files.coalescedWriter(a, (e) => errs.push(e));
  for (let i = 1; i <= 50; i++) w.write(JSON.stringify({ n: i }));
  await w.idle();
  ok(JSON.parse(fs.readFileSync(a, 'utf8')).n === 50 && !errs.length, 'autosave: newest of 50 quick writes on disk');
  ok(!fs.existsSync(`${a}.tmp`), 'autosave: no temporary file left');
  const bad = files.coalescedWriter(path.join(dir, 'missing', 'x.json'), (e) => errs.push(e));
  bad.write('x');
  await bad.idle();
  ok(errs.length === 1, 'autosave: a failed write is reported, not thrown');

  // ---- allow-list and external-change check
  const store = path.join(dir, 'known-files.json');
  const k = files.knownFiles(store);
  const other = path.join(dir, 'other.wtpd');
  fs.writeFileSync(other, proj('O'));
  ok(!k.allowed(f) && !k.allowed(other), 'known files: nothing allowed before open/save');
  k.remember(f);
  ok(k.allowed(f) && !k.allowed(other), 'known files: only the remembered file is allowed');
  ok(
    !k.allowed('relative.wtpd') && !k.allowed(path.join(dir, 'x.exe')),
    'known files: relative paths and other types refused',
  );
  const k2 = files.knownFiles(store);
  ok(k2.allowed(f), 'known files: list survives a restart');
  const kw = files.knownFiles(path.join(dir, 'known-win.json'), { platform: 'win32' });
  kw.remember(f);
  ok(kw.allowed(f.toUpperCase()), 'known files: Windows paths compared without case');
  ok(!k.changed(f), 'external change: none after remember');
  fs.writeFileSync(f, proj('changed by someone else'));
  const t = Date.now() / 1000 + 5;
  fs.utimesSync(f, t, t);
  ok(k.changed(f), 'external change: detected (size / time)');
  k.remember(f);
  ok(!k.changed(f), 'external change: cleared after the next save');
  fs.rmSync(other);
  ok(!k.changed(other), 'external change: a missing file is not reported');

  // ---- Backups folder limits
  const root = path.join(dir, 'Backups');
  const day = 864e5;
  const now = Date.now();
  const mk = (proj, name, ageDays, size) => {
    const d = path.join(root, proj);
    fs.mkdirSync(d, { recursive: true });
    const p = path.join(d, name + '.wtpd');
    fs.writeFileSync(p, 'x'.repeat(size));
    const s = (now - ageDays * day) / 1000;
    fs.utimesSync(p, s, s);
    return p;
  };
  const oldP = mk('Old plant', '2024', 500, 10);
  const cur = [1, 2, 3, 4].map((i) => mk('Current', `c${i}`, 10 - i, 400));
  const other2 = [1, 2].map((i) => mk('Other', `o${i}`, 30 - i, 400));
  const n = files.pruneBackups(root, { maxBytes: 1300, maxAgeDays: 365, keepDir: 'Current', now });
  ok(!fs.existsSync(path.dirname(oldP)), 'backups: project not used for a year removed');
  ok(fs.existsSync(cur[3]) && fs.existsSync(other2[1]), 'backups: newest backup of every project kept');
  const left = [...cur, ...other2].filter((p) => fs.existsSync(p));
  ok(left.length * 400 <= 1300, `backups: folder under the size limit (${left.length} files left, ${n} removed)`);
  ok(!fs.existsSync(other2[0]) && !fs.existsSync(cur[0]), 'backups: oldest backups removed first');
  const keepOld = mk('Kept', 'k', 900, 10);
  files.pruneBackups(root, { maxBytes: 1e9, keepDir: 'Kept', now });
  ok(fs.existsSync(keepOld), 'backups: the open project is never removed for age');

  // ---- recent projects (original spelling of the path, newest first, missing files left out)
  const r1 = path.join(dir, 'Recent One.wtpd');
  const r2 = path.join(dir, 'Recent Two.wtpd');
  fs.writeFileSync(r1, proj('1'));
  fs.writeFileSync(r2, proj('2'));
  const kr = files.knownFiles(path.join(dir, 'known-recent.json'));
  kr.remember(r1);
  await new Promise((r) => setTimeout(r, 5));
  kr.remember(r2);
  let rec = kr.recent(5);
  ok(rec.length === 2 && rec[0].path === r2 && rec[0].name === 'Recent Two.wtpd', 'recent: newest first, real names');
  fs.rmSync(r2);
  rec = kr.recent(5);
  ok(rec.length === 1 && rec[0].path === r1, 'recent: a deleted file is not listed');

  // ---- moving the data of an older version (roaming → local app-data folder)
  const oldRoot = path.join(dir, 'Roaming', 'NWSDB WTP Designer');
  const newRoot = path.join(dir, 'Local', 'NWSDB WTP Designer');
  fs.mkdirSync(path.join(oldRoot, 'Backups', 'P1'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, 'Backups', 'P1', 'a.wtpd'), 'x');
  fs.mkdirSync(path.join(oldRoot, 'Logs'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, 'Logs', 'wtp.log'), 'old log');
  fs.mkdirSync(path.join(oldRoot, 'Local Storage', 'leveldb'), { recursive: true });
  fs.writeFileSync(path.join(oldRoot, 'Local Storage', 'leveldb', '000003.log'), 'settings');
  fs.writeFileSync(path.join(oldRoot, 'known-files.json'), '{}');
  fs.mkdirSync(path.join(newRoot, 'Logs'), { recursive: true });
  fs.writeFileSync(path.join(newRoot, 'Logs', 'wtp.log'), 'new log');
  const moved = files.migrateData(oldRoot, newRoot, ['Recovery', 'Backups', 'Logs', 'known-files.json'], {
    copy: ['Local Storage'],
  });
  ok(moved.join() === 'Backups,known-files.json,Local Storage', `data moved once (${moved.join()})`);
  ok(
    fs.existsSync(path.join(newRoot, 'Backups', 'P1', 'a.wtpd')) && !fs.existsSync(path.join(oldRoot, 'Backups')),
    'backups moved',
  );
  ok(
    fs.readFileSync(path.join(newRoot, 'Logs', 'wtp.log'), 'utf8') === 'new log',
    'data already at the new place kept',
  );
  ok(
    fs.existsSync(path.join(oldRoot, 'Local Storage', 'leveldb', '000003.log')) &&
      fs.existsSync(path.join(newRoot, 'Local Storage', 'leveldb', '000003.log')),
    'settings copied, old copy kept for older versions',
  );
  ok(
    files.migrateData(oldRoot, newRoot, ['Backups'], { copy: ['Local Storage'] }).length === 0,
    'second run moves nothing',
  );
  ok(files.migrateData(oldRoot, oldRoot, ['Logs']).length === 0, 'same folder: nothing to do');

  // ---- window position and last folders
  const js = files.jsonStore(path.join(dir, 'window-state.json'));
  js.set({ projectDir: dir });
  js.set({ window: { x: 10, y: 20, width: 1200, height: 800, maximized: false } });
  const js2 = files.jsonStore(path.join(dir, 'window-state.json'));
  ok(js2.get().projectDir === dir && js2.get().window.width === 1200, 'window state and folders kept');
  ok(files.jsonStore(path.join(dir, 'missing.json')).get() && true, 'missing settings file: empty settings');
  const disp = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  ok(
    files.visibleBounds({ x: 100, y: 50, width: 1400, height: 900 }, disp)?.width === 1400,
    'window on the screen: restored',
  );
  ok(
    files.visibleBounds({ x: 1920, y: 0, width: 1400, height: 900 }, disp) === null,
    'window on a screen no longer attached: not used',
  );
  ok(files.visibleBounds({ x: 0, y: 0, width: 300, height: 200 }, disp) === null, 'too small: not used');
  ok(
    files.visibleBounds({ x: 'a' }, disp) === null && files.visibleBounds(null, disp) === null,
    'bad values: not used',
  );

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`desktop file handling: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
