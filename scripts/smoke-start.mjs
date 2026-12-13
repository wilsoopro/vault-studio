#!/usr/bin/env node
/**
 * Real-run check of the one-command start: runs scripts/start.mjs --no-open
 * against a throwaway data home inside this folder, waits for the printed
 * single-use link, signs in with it, asks the health route, then stops the
 * app it started and removes the throwaway data. Loopback only; nothing is
 * mocked. Usage: node scripts/smoke-start.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The desktop launcher only accepts a data home inside the project folder.
const dataHome = path.join(root, '.desktop-data', `smoke-start-${process.pid}`);
/** Any text this script prints, with the single-use sign-in code taken out. */
const maskLink = (text) => text.replace(/(\/__desktop\/open\?n=)[^\s"'<>]+/g, '$1<single-use code>');
let child;
let output = '';
try {
  child = spawn(process.execPath, [path.join(root, 'scripts', 'start.mjs'), '--no-open'], {
    cwd: root,
    env: { ...process.env, VAULT_DESKTOP_DATA_HOME: dataHome },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  console.log(`started scripts/start.mjs --no-open (pid ${child.pid})`);
  const link = await new Promise((resolve, reject) => {
    // Generous: a first run installs dependencies and builds before it starts.
    const timer = setTimeout(() => reject(new Error(`no link within 10 minutes:\n${output}`)), 600_000);
    const done = (fn, value) => { clearTimeout(timer); fn(value); };
    child.once('error', (err) => done(reject, err));
    child.once('exit', (code) => done(reject, new Error(`start.mjs exited ${code} before printing a link:\n${output}`)));
    const onData = (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/__desktop\/open\?n=[^\s]+/);
      if (match) done(resolve, match[0]);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });
  const base = new URL(link).origin;
  for (const step of ['Installing dependencies', 'Building the app']) {
    console.log(`${step}: ${output.includes(step) ? 'ran' : 'not needed'}`);
  }
  console.log(`printed link: ${base}/__desktop/open?n=<single-use code>`);

  const anonymous = await fetch(`${base}/api/health`);
  assert.equal(anonymous.status, 401, 'health must refuse a caller that is not signed in');
  console.log(`GET ${base}/api/health without sign-in -> ${anonymous.status}`);

  const opened = await fetch(link, { redirect: 'manual' });
  const cookie = (opened.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  assert.ok(opened.status < 400 && cookie, `the link must sign in (got ${opened.status}, cookie ${cookie ? 'set' : 'missing'})`);
  console.log(`GET the printed link -> ${opened.status}, sign-in cookie set`);

  const health = await fetch(`${base}/api/health`, { headers: { cookie } });
  const body = await health.json();
  assert.equal(health.status, 200);
  assert.deepEqual(body, { ok: true });
  console.log(`GET ${base}/api/health signed in -> ${health.status} ${JSON.stringify(body)}`);

  const reused = await fetch(link, { redirect: 'manual' });
  assert.equal(reused.status, 403, 'the link must work once only');
  console.log(`GET the printed link a second time -> ${reused.status}`);
  console.log('start smoke: PASS');
} catch (err) {
  // The error may quote the app's output, which holds the sign-in link: mask it.
  console.error(`start smoke: FAIL\n${maskLink(String(err.stack ?? err))}`);
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGINT');
    const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
    const code = await exited;
    clearTimeout(timer);
    console.log(`stopped pid ${child.pid} (exit ${code})`);
  }
  fs.rmSync(dataHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  // Leave no empty .desktop-data behind (the leak scan refuses a tree that has
  // one when it is run with --distribution). rmdir only removes an empty
  // folder, so real app data is never touched.
  try { fs.rmdirSync(path.dirname(dataHome)); } catch { /* not empty: someone's real data, keep it */ }
}
