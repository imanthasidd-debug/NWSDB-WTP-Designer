// Make a signed rate pack (.wtprates) from a pack JSON file (see example-pack.json):
//   WTP_LICENCE_PRIVATE_KEY=<path to the signing key> node scripts/ratepack/sign-rates.mjs <pack.json> [<out.wtprates>]
// The signing key ({x, d} JWK JSON, the same key as for licence keys) is kept by the owner outside the repository.
// The pack is checked against what this version can apply before it is signed, and the signed file is verified with
// the public key built into the program. Users install it in Settings → Rates (desktop program).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { signPack, verifyPack } = require('../../electron/ratepack.js');
const { PUBLIC_X } = require('../../electron/keys.js');
const { checkRatePack } = await import('../../src/core/ratebook.js');

const [src, outArg] = process.argv.slice(2);
const keyPath = process.env.WTP_LICENCE_PRIVATE_KEY || '';
if (!src || !keyPath) {
  console.error('usage: WTP_LICENCE_PRIVATE_KEY=<key file> node scripts/ratepack/sign-rates.mjs <pack.json> [out]');
  process.exit(2);
}
const pack = JSON.parse(fs.readFileSync(src, 'utf8'));
const problems = checkRatePack(pack);
if (problems.length) {
  console.error('The pack cannot be signed:\n  ' + problems.join('\n  '));
  process.exit(1);
}
const k = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
if (k.x !== PUBLIC_X) {
  console.error('This key does not match the public key built into the program (electron/keys.js).');
  process.exit(1);
}
const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x, d: k.d }, format: 'jwk' });
const text = signPack(pack, priv);
const v = verifyPack(text);
if (!v.ok) {
  console.error('Signed file does not verify: ' + v.error);
  process.exit(1);
}
const out = outArg || src.replace(/\.json$/i, '') + '.wtprates';
fs.writeFileSync(out, text);
console.log(
  `${out}: ${pack.id}, issued ${pack.issued}, ${Object.keys(pack.set || {}).length} values, ${Object.keys(pack.scale || {}).length} scale factors`,
);
