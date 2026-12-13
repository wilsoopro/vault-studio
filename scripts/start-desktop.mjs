#!/usr/bin/env node
/**
 * Daily desktop launcher (Windows). Starts the app on a free loopback port in a
 * child process (IPC readiness), then opens an installed Edge (else Chrome) app
 * window. No downloads, no startup/service registration, no shell.
 * Flags: --no-open (print a single-use link instead), --no-cli-path (hide your
 * PATH from agent CLIs; by default installed CLIs are found).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const fail = (m) => { console.error(m); process.exit(1); };
if (Number(process.versions.node.split('.')[0]) < 22) fail('Node.js 22 or newer is required. See START-HERE.md.');
if (!fs.existsSync(path.join(root, 'node_modules/tsx/dist/cli.mjs'))) fail('Dependencies are missing. Run: npm ci');
if (!fs.existsSync(path.join(root, 'dist/index.html'))) fail('Built UI is missing. Run: npm run build');
const args = process.argv.slice(2);
// --allow-cli-path is the default now and kept only so old shortcuts still start.
const known = ['--no-open', '--allow-cli-path', '--no-cli-path'];
const bad = args.filter((a) => !known.includes(a));
if (bad.length) fail(`Unknown option: ${bad.join(' ')}\nSupported: ${known.join(' ')}`);

const { register } = await import('tsx/esm/api');
register();
const { findBrowser, browserArgv, defaultOpenerArgv } = await import(pathToFileURL(path.join(root, 'server/desktop-browser.ts')).href);

const child = spawn(process.execPath, ['--import', 'tsx', 'server/desktop.ts', '--child', ...args.filter((a) => a === '--no-cli-path')], {
  cwd: root, env: process.env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], shell: false,
});
let ready = false;
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  if (child.connected) child.send({ type: 'stop' });
  setTimeout(() => child.kill(), 12000).unref();
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
child.on('error', (e) => fail(e.message));
child.on('exit', (code) => { process.exitCode = code ?? (ready ? 0 : 1); });
child.on('message', (m) => {
  if (!m || m.type !== 'ready' || ready) return;
  ready = true;
  const url = `http://127.0.0.1:${m.port}/__desktop/open?n=${encodeURIComponent(m.nonce)}`;
  console.log(`\nVault Studio desktop\nData (persistent, local): ${m.dataHome}\nWorkspace: ${m.workspace}\nLoopback only on port ${m.port}. First launch defaults to the kill switch ON and no providers.\nLater launches retain your saved choices. Check Settings before running tools.\nAutomations you enabled run on their schedule while this window is open; a missed Daily brief catches up. MCP servers you already switched on are reconnected.\nThis is NOT a sandbox. Press Ctrl+C (or close this window) to stop.\n`);
  const printLink = () => console.log(`Open this single-use link (valid 2 minutes) in a browser:\n${url}\n`);
  if (args.includes('--no-open')) { printLink(); return; }
  const browser = findBrowser(process.env, fs.existsSync);
  if (!browser) {
    // No Edge/Chrome app window (macOS, Linux): ask the OS for the default
    // browser. The link is printed as well, for when nothing opens.
    const opener = defaultOpenerArgv(url);
    if (opener) {
      const w = spawn(opener[0], opener.slice(1), { shell: false, detached: true, stdio: 'ignore' });
      w.on('error', () => { /* no opener on this machine: the printed link is the way in */ });
      w.unref();
      console.log('Opening your browser. If nothing opens:');
    }
    printLink();
    return;
  }
  try {
    const profile = path.join(m.dataHome, 'browser-profile');
    fs.mkdirSync(profile, { recursive: true });
    const w = spawn(browser.exe, browserArgv(url, profile), { shell: false, detached: true, stdio: 'ignore' });
    w.on('error', (e) => console.error(`Could not open ${browser.name}: ${e.message}`));
    w.unref();
    console.log(`Opened ${browser.name} app window.`);
  } catch (e) { console.error(e.message); }
});
