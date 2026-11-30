// Signed rate packs: signature checks (electron/ratepack.js, with a throwaway key – the owner's key is not needed),
// what a pack may change (src/core/ratebook.js checkRatePack) and that an applied pack changes the results the same
// way on the screen thread and in the calculation worker.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const RP = require('../electron/ratepack.js');
const { PUBLIC_X } = require('../electron/keys.js');
const { checkRatePack } = await import('../src/core/ratebook.js');
const here = path.dirname(fileURLToPath(import.meta.url));

let pass = 0,
  fail = 0;
const ok = (c, msg) => {
  if (c) pass++;
  else {
    fail++;
    console.error('✗ ' + msg);
  }
};
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const testX = publicKey.export({ format: 'jwk' }).x;
const pack = {
  id: 'TEST-RATES-2027',
  title: 'Test rates 2027',
  issued: '2027-01-15',
  set: { 'CHEM.alum.v': 200, 'RB.usd': 400, 'RB.short': 'Test Rates 2027', 'CIVIL.concrete.v': 45000 },
  scale: { unitCostGraphs: 1.2, valves: 1.1 },
};

// ---- signatures
const file = RP.signPack(pack, privateKey);
const v = RP.verifyPack(file, { publicX: testX });
ok(v.ok && v.pack.id === pack.id, 'signed pack verifies with its key');
ok(!RP.verifyPack(file).ok, 'a pack signed with another key is refused by the program key');
const f = JSON.parse(file);
const tampered = JSON.parse(Buffer.from(f.data, 'base64url').toString());
tampered.set['CHEM.alum.v'] = 1;
const t2 = JSON.stringify({ ...f, data: Buffer.from(JSON.stringify(tampered)).toString('base64url') });
ok(!RP.verifyPack(t2, { publicX: testX }).ok, 'changed pack data fails the signature check');
ok(!RP.verifyPack('{"format":"nwsdb-wtp-rates"}', { publicX: testX }).ok, 'incomplete file refused');
ok(!RP.verifyPack('not json', { publicX: testX }).ok, 'not a rate pack refused');
// a licence-key signature (over the bare payload) cannot pass as a rate pack signature
const lic = Buffer.from(JSON.stringify(pack)).toString('base64url');
const licSig = crypto.sign(null, Buffer.from(lic), privateKey).toString('base64url');
ok(
  !RP.verifyPack(JSON.stringify({ format: RP.FORMAT, data: lic, sig: licSig }), { publicX: testX }).ok,
  'licence-style signature refused',
);
ok(
  !RP.verifyPack(RP.signPack({ ...pack, minApp: '9.0.0' }, privateKey), { publicX: testX, appVersion: '1.10.0' }).ok,
  'pack for a newer program version refused',
);
ok(typeof PUBLIC_X === 'string' && PUBLIC_X.length === 43, 'program public key present');

// ---- folder: the newest valid pack is used, bad files are listed
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtp-rates-'));
fs.writeFileSync(path.join(dir, 'a.wtprates'), RP.signPack({ ...pack, id: 'OLD', issued: '2026-12-01' }, privateKey));
fs.writeFileSync(path.join(dir, 'b.wtprates'), file);
fs.writeFileSync(path.join(dir, 'c.wtprates'), t2);
const L = RP.loadPacks(dir, { publicX: testX });
ok(L.pack?.id === pack.id && L.file === 'b.wtprates', 'newest valid pack chosen');
ok(L.rejected.length === 1 && L.rejected[0].file === 'c.wtprates', 'damaged pack listed as not used');
ok(RP.loadPacks(path.join(dir, 'none')).pack === null, 'no Rates folder: built-in rates');

// ---- what a pack may change
ok(checkRatePack(pack).length === 0, 'test pack can be applied');
const ex = JSON.parse(fs.readFileSync(path.join(here, '..', 'scripts', 'ratepack', 'example-pack.json'), 'utf8'));
ok(checkRatePack(ex).length === 0, `example pack can be applied (${checkRatePack(ex).join('; ')})`);
const bad = checkRatePack({
  id: 'x',
  issued: '2027-01-01',
  set: { 'RB_DATA.x': 1, 'CHEM.nothing.v': 3, 'CHEM.alum.v': -1, 'RB.usd': 'a lot', 'CIVIL.concrete.v': 0 },
  scale: { pipes: 1.1, valves: 9 },
});
ok(bad.length === 7, `invalid entries reported (${bad.length}: ${bad.join('; ')})`);
ok(
  checkRatePack({ set: {} }).some((p) => /id/.test(p)),
  'pack without id reported',
);

// ---- applied: screen thread and worker give the same, changed results
const pf = path.join(dir, 'pack.json');
fs.writeFileSync(pf, JSON.stringify(pack));
const run = (...a) =>
  JSON.parse(execFileSync(process.execPath, [path.join(here, 'ratepack-run.mjs'), ...a], { encoding: 'utf8' }));
const base = run('-');
const scr = run(pf, 'screen');
const wrk = run(pf, 'worker');
ok(base.rates.source === 'built-in' && !base.errors.length, `built-in rates: ${base.rates.id}`);
ok(
  scr.rates.source === 'pack' && scr.rates.id === pack.id && scr.rates.changes === 6,
  `pack applied (${scr.rates.changes} changes)`,
);
ok(scr.alum === 200 && scr.usd === 400 && scr.short === 'Test Rates 2027', 'pack values in the rate book');
ok(scr.defaultUsd === 400, 'pack values reach the engine defaults of a new project');
ok(
  scr.capex > base.capex * 1.02 && !scr.errors.length,
  `capital cost follows the pack (${(scr.capex / base.capex).toFixed(3)} ×)`,
);
ok(wrk.rates.id === scr.rates.id && wrk.capex === scr.capex, 'worker applies the same pack, same results');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`rate packs: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
