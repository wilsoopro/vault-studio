#!/usr/bin/env node
/**
 * Seller-only licence tool. NEVER ship the private key with the app.
 *
 *   node scripts/licence-tool.mjs keygen
 *       Creates the signing key pair in ~/.vault-studio-seller/ (outside this
 *       folder, so it is never zipped) and writes the PUBLIC key into
 *       shared/licence-public-key.ts. Refuses to overwrite an existing key.
 *
 *   node scripts/licence-tool.mjs issue --name "Jane Smith" [--email j@x.com] [--plan pro] [--days 365]
 *       Prints a licence key for one customer (no --days = never expires).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sellerDir = process.env.VAULT_STUDIO_SELLER_DIR || path.join(os.homedir(), '.vault-studio-seller');
const privFile = path.join(sellerDir, 'licence-signing-key.pem');
const pubTs = path.join(root, 'shared', 'licence-public-key.ts');
const [cmd, ...rest] = process.argv.slice(2);
const arg = (name) => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const fail = (m) => { console.error(m); process.exit(1); };

function writePublic(pem) {
  fs.writeFileSync(pubTs, `/**\n * shared/licence-public-key.ts — the PUBLIC half of the seller's licence\n * signing key (scripts/licence-tool.mjs keygen). Safe to ship. The private\n * half lives only on the seller's computer.\n */\nexport const LICENCE_PUBLIC_KEY_PEM = ${JSON.stringify(pem)};\n`);
}

if (cmd === 'keygen') {
  if (fs.existsSync(privFile)) fail(`A signing key already exists at ${privFile}. Delete it yourself only if you mean to invalidate every key you have issued.`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(sellerDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(privFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writePublic(publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`Private signing key: ${privFile}\nBack it up somewhere safe. Never share it or put it in the app folder.\nPublic key written to shared/licence-public-key.ts.`);
} else if (cmd === 'issue') {
  const name = arg('name');
  if (!name) fail('Usage: issue --name "Customer name" [--email x] [--plan pro] [--days 365]');
  if (!fs.existsSync(privFile)) fail(`No signing key at ${privFile}. Run: node scripts/licence-tool.mjs keygen`);
  const days = arg('days') ? Number(arg('days')) : undefined;
  if (days !== undefined && !(days > 0)) fail('--days must be a positive number');
  const payload = {
    name,
    ...(arg('email') ? { email: arg('email') } : {}),
    ...(arg('plan') ? { plan: arg('plan') } : {}),
    issued: new Date().toISOString().slice(0, 10),
    ...(days ? { expires: new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10) } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = crypto.sign(null, body, crypto.createPrivateKey(fs.readFileSync(privFile, 'utf8')));
  console.log(`${body.toString('base64url')}.${sig.toString('base64url')}`);
} else {
  fail('Commands: keygen | issue --name "..." [--email] [--plan] [--days]');
}
