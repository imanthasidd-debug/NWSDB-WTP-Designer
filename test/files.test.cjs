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

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`desktop file handling: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
