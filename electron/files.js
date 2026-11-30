// File handling of the main process that does not need Electron (tested by test/files.test.cjs):
// safe project saving, background (coalesced) atomic writes, the list of project files the program itself opened or
// saved (save allow-list and external-change check) and the size limits of the Backups folder.
'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const PROJECT_EXT = /\.(wtpd|json)$/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RETRY = new Set(['EPERM', 'EBUSY', 'EACCES']); // Windows: virus scanner or indexer briefly holding the file

/** write to <file>.tmp, flush to disk, then rename over the file (a power cut leaves the old or the new file) */
function writeAtomic(file, content) {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  renameRetry(tmp, file);
}
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i >= 4 || !RETRY.has(err.code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (i + 1)); // short pause, then try again
    }
  }
}
async function writeAtomicAsync(file, content) {
  const tmp = `${file}.tmp`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(content, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (err) {
      if (i >= 4 || !RETRY.has(err.code)) throw err;
      await sleep(60 * (i + 1));
    }
  }
}

/**
 * Background writer for a file that is rewritten often (crash-recovery autosave): writes run one at a time off the
 * main thread and only the newest content waiting is written. idle() resolves when everything has been written.
 */
function coalescedWriter(file, onError = () => {}) {
  let pending = null;
  let busy = null;
  const run = async () => {
    while (pending !== null) {
      const c = pending;
      pending = null;
      try {
        await writeAtomicAsync(file, c);
      } catch (err) {
        onError(err);
      }
    }
    busy = null;
  };
  return {
    write(content) {
      pending = String(content);
      if (!busy) busy = run();
      return busy;
    },
    idle: () => busy || Promise.resolve(),
  };
}

/**
 * Save a project file safely: the content must be a project (JSON with inputs); it is written to <file>.saving and
 * flushed, the previous version is kept as <file>.bak, then the new file replaces the old one.
 */
function saveProjectFile(file, content) {
  let p;
  try {
    p = JSON.parse(content);
  } catch {
    throw new Error('the project data is not valid (not saved)');
  }
  if (!p || typeof p !== 'object' || !p.inputs) throw new Error('the project data is not valid (not saved)');
  const tmp = `${file}.saving`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    renameRetry(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Project files this program opened or saved (kept in <app data>/known-files.json, written by the main process only).
 * A save request from the window may only overwrite one of these without asking – any other path opens the Save
 * dialog – and the size and time recorded at the last open or save show whether another program changed the file.
 */
function knownFiles(store, { max = 200, platform = process.platform } = {}) {
  const key = (p) => (platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  let list = null;
  const load = () => {
    if (list) return list;
    try {
      list = JSON.parse(fs.readFileSync(store, 'utf8'));
      if (!list || typeof list !== 'object' || Array.isArray(list)) list = {};
    } catch {
      list = {};
    }
    return list;
  };
  const persist = () => {
    const entries = Object.entries(list)
      .sort((a, b) => (b[1].t || 0) - (a[1].t || 0))
      .slice(0, max);
    list = Object.fromEntries(entries);
    try {
      writeAtomic(store, JSON.stringify(list));
    } catch {
      /* the list is a convenience: without it the Save dialog is shown */
    }
  };
  return {
    /** record the file as opened or saved now */
    remember(p) {
      load();
      try {
        const st = fs.statSync(p);
        list[key(p)] = { mtime: st.mtimeMs, size: st.size, t: Date.now() };
        persist();
      } catch {
        /* file not readable – nothing to record */
      }
    },
    /** may the window overwrite this path without the Save dialog? */
    allowed: (p) => typeof p === 'string' && path.isAbsolute(p) && PROJECT_EXT.test(p) && !!load()[key(p)],
    /** has the file been changed by another program since it was last opened or saved here? */
    changed(p) {
      const k = load()[key(p)];
      if (!k) return false;
      try {
        const st = fs.statSync(p);
        return Math.abs(st.mtimeMs - k.mtime) > 2 || st.size !== k.size;
      } catch {
        return false; // moved or deleted: saving writes it again
      }
    },
  };
}

/**
 * Keep the Backups folder in bounds: project folders without a new backup for maxAgeDays are removed (except the
 * project being worked on), then the oldest backups go until the folder is under maxBytes – the newest backup of
 * every project is always kept. Returns the number of files removed.
 */
function pruneBackups(root, { maxBytes = 500 * 2 ** 20, maxAgeDays = 365, keepDir = '', now = Date.now() } = {}) {
  let removed = 0;
  let dirs;
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return 0;
  }
  const files = [];
  for (const d of dirs) {
    const dir = path.join(root, d.name);
    const list = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.wtpd'))
      .map((f) => {
        const p = path.join(dir, f);
        const st = fs.statSync(p);
        return { p, dir: d.name, t: st.mtimeMs, size: st.size };
      });
    const newest = Math.max(0, ...list.map((f) => f.t));
    if (d.name !== keepDir && (!list.length || now - newest > maxAgeDays * 864e5)) {
      fs.rmSync(dir, { recursive: true, force: true });
      removed += list.length;
      continue;
    }
    list.sort((a, b) => b.t - a.t).forEach((f, i) => files.push({ ...f, newest: i === 0 }));
  }
  let total = files.reduce((s, f) => s + f.size, 0);
  for (const f of files.filter((x) => !x.newest).sort((a, b) => a.t - b.t)) {
    if (total <= maxBytes) break;
    fs.rmSync(f.p, { force: true });
    total -= f.size;
    removed++;
  }
  return removed;
}

module.exports = {
  PROJECT_EXT,
  writeAtomic,
  writeAtomicAsync,
  coalescedWriter,
  saveProjectFile,
  knownFiles,
  pruneBackups,
};
