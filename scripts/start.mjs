#!/usr/bin/env node
/**
 * scripts/start.mjs — the one command a new user runs after getting the code.
 *
 *   1. checks Node.js is new enough (plain message and a link if not);
 *   2. installs the pinned dependencies when they are missing or out of date;
 *   3. builds the web UI when there is no build, or the build was made from
 *      another version or commit (its stamp says which);
 *   4. starts the app on loopback through the existing launcher and opens it.
 *
 * It decides and delegates only: the app itself is started by
 * start-desktop.mjs (default) or start-local.mjs (--preview, --full), which
 * own the port, the sign-in link and every safety default. The decisions are
 * pure functions in start-lib.mjs.
 */
import { needsBuild, needsInstall, nodeTooOld, nodeTooOldMessage, npmCliCandidates, parseStartArgs, START_HELP } from './start-lib.mjs';

// First, before anything that needs a modern runtime is loaded.
if (nodeTooOld(process.versions.node)) {
  console.error(nodeTooOldMessage(process.versions.node));
  process.exit(1);
}

const fs = (await import('node:fs')).default;
const path = (await import('node:path')).default;
const { fileURLToPath } = await import('node:url');
const { spawn, spawnSync } = await import('node:child_process');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const fail = (message) => { console.error(message); process.exit(1); };

const plan = parseStartArgs(process.argv.slice(2));
if (plan.mode === 'help') { console.log(START_HELP); process.exit(0); }
if (plan.bad.length > 0) fail(`Unknown option: ${plan.bad.join(' ')}\n\n${START_HELP}`);

const mtimeMs = (rel) => {
  try { return fs.statSync(path.join(root, rel)).mtimeMs; } catch { return undefined; }
};

/**
 * npm's own entry script, so it can run under this same Node with no shell
 * (on Windows `npm` is npm.cmd, which cannot be started without one).
 */
function npmCli() {
  return npmCliCandidates(path.dirname(process.execPath), process.env.npm_execpath, path.join, path.sep).find((c) => fs.existsSync(c));
}

/** Run one step with its output shown; `ok` is false when it did not finish cleanly, `notStarted` when the program could not be run at all. */
function runStep(file, args) {
  const r = spawnSync(file, args, { cwd: root, stdio: 'inherit', shell: false, windowsHide: true });
  return { ok: r.status === 0, notStarted: r.error !== undefined };
}

if (needsInstall({
  hasDependencies: fs.existsSync(path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs')),
  lockMtimeMs: mtimeMs('package-lock.json'),
  installedLockMtimeMs: mtimeMs(path.join('node_modules', '.package-lock.json')),
})) {
  console.log('Installing dependencies (a few minutes the first time)...');
  const cli = npmCli();
  const npmArgs = ['ci', '--no-audit', '--no-fund'];
  // No npm-cli.js found (an unusual Node install): fall back to `npm` on PATH.
  const step = cli ? runStep(process.execPath, [cli, ...npmArgs]) : runStep('npm', npmArgs);
  // The fallback could not even start npm: that is not a network problem, so say what is.
  if (!cli && step.notStarted) fail('npm was not found next to Node.js or on your PATH. Reinstall Node.js from https://nodejs.org/ (npm comes with it), then run this again.');
  if (!step.ok) fail('Dependencies did not install. Check your internet connection, then run this again.\nIf npm names a registry or E401, your npm is set to a private mirror.');
}

// Loaded here, not at the top: it needs a modern Node, which is known by now.
const { readBuiltStamp, readCurrentStamp } = await import('./build-stamp.mjs');
if (needsBuild({ hasBuild: fs.existsSync(path.join(root, 'dist', 'index.html')), builtStamp: readBuiltStamp(root), currentStamp: readCurrentStamp(root) })) {
  console.log('Building the app...');
  // The same build as `npm run build:web`, without needing npm on PATH. The
  // build writes its own stamp (vite.config.ts), so the next start skips this.
  if (!runStep(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']).ok) {
    fail('The build failed. The text above says why.');
  }
}

// Hand over to the launcher that owns this mode; it prints the link and opens the app.
const launcher = plan.mode === 'app' ? 'start-desktop.mjs' : 'start-local.mjs';
const child = spawn(process.execPath, [path.join(root, 'scripts', launcher), ...plan.pass], { cwd: root, env: process.env, stdio: 'inherit', shell: false });
// Ctrl+C reaches the launcher too (same terminal); forwarding covers a signal sent to this process alone.
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (child.exitCode === null) child.kill(sig); });
child.on('error', (err) => fail(err.message));
child.on('exit', (code) => { process.exitCode = code ?? 1; });
