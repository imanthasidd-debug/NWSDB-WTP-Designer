// Signed rate packs (.wtprates): newer NWSDB rates issued without a new program version.
//   file:   { "format": "nwsdb-wtp-rates", "data": "<base64url of the pack JSON>", "sig": "<base64url Ed25519>" }
//   signed: "NWSDB-WTP-RATES-1." + data, with the owner's key (keys.js holds the public half). The prefix keeps rate
//           pack and licence-key signatures apart: neither can be passed off as the other.
//   pack:   { id, title, issued: "YYYY-MM-DD", minApp?, set: { "CHEM.alum.v": 112.5, … }, scale: { valves: 1.05 } }
//           (what may be set: src/core/ratebook.js RATE_PATHS / RATE_SCALES; it checks every entry again on use)
// Packs live in <app data>/Rates/. At start the newest valid pack (by issued date) is used.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PUBLIC_X } = require('./keys.js');

const FORMAT = 'nwsdb-wtp-rates';
const PREFIX = 'NWSDB-WTP-RATES-1.';
const MAX_BYTES = 512 * 1024;
const pubKey = (x) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
const ver = (v) => (String(v || '').match(/^(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number);
const older = (a, b) => {
  const x = ver(a),
    y = ver(b);
  if (x.length < 3 || y.length < 3) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

/**
 * Check a rate pack file → { ok: true, pack } or { ok: false, error }. publicX is for tests only; the program
 * always uses the owner's key.
 */
function verifyPack(text, { publicX = PUBLIC_X, appVersion = '' } = {}) {
  let f;
  try {
    if (Buffer.byteLength(String(text)) > MAX_BYTES)
      return { ok: false, error: 'The file is too large for a rate pack.' };
    f = JSON.parse(String(text));
  } catch {
    return { ok: false, error: 'This is not a rate pack file.' };
  }
  if (!f || f.format !== FORMAT || typeof f.data !== 'string' || typeof f.sig !== 'string')
    return { ok: false, error: 'This is not a rate pack file.' };
  let good = false;
  try {
    good = crypto.verify(null, Buffer.from(PREFIX + f.data), pubKey(publicX), Buffer.from(f.sig, 'base64url'));
  } catch {
    good = false;
  }
  if (!good) return { ok: false, error: 'The rate pack is not signed by NWSDB WTP Designer (signature check failed).' };
  let pack;
  try {
    pack = JSON.parse(Buffer.from(f.data, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, error: 'The rate pack is damaged.' };
  }
  if (!pack || typeof pack.id !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(String(pack.issued || '')))
    return { ok: false, error: 'The rate pack has no id or issue date.' };
  if (pack.minApp && appVersion && older(appVersion, pack.minApp))
    return { ok: false, error: `This rate pack needs version ${pack.minApp} of the program or later.` };
  return { ok: true, pack };
}

/** make a rate pack file (used by scripts/ratepack/sign-rates.mjs and the tests; the key never enters the repo) */
function signPack(pack, privateKey) {
  const data = Buffer.from(JSON.stringify(pack)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(PREFIX + data), privateKey).toString('base64url');
  return JSON.stringify({ format: FORMAT, id: pack.id, issued: pack.issued, data, sig }, null, 1);
}

/**
 * The pack to use from a Rates folder: the newest valid one by issue date → { pack, file, rejected: [{file, error}] }
 */
function loadPacks(dir, opts = {}) {
  const out = { pack: null, file: '', rejected: [] };
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /\.wtprates$/i.test(n));
  } catch {
    return out;
  }
  for (const n of names.sort()) {
    const file = path.join(dir, n);
    let r;
    try {
      r = verifyPack(fs.readFileSync(file, 'utf8'), opts);
    } catch (err) {
      r = { ok: false, error: String(err.message || err) };
    }
    if (!r.ok) out.rejected.push({ file: n, error: r.error });
    else if (!out.pack || `${r.pack.issued} ${r.pack.id}` > `${out.pack.issued} ${out.pack.id}`) {
      out.pack = r.pack;
      out.file = n;
    }
  }
  return out;
}

module.exports = { FORMAT, PREFIX, verifyPack, signPack, loadPacks };
