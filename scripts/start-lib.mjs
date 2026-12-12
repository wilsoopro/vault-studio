/**
 * scripts/start-lib.mjs — the decisions scripts/start.mjs makes, as pure
 * functions (unit-tested in server/start-script.test.ts). No imports on
 * purpose: start.mjs loads this before it knows the Node version is new
 * enough, so nothing here may need a modern runtime.
 */

export const MIN_NODE_MAJOR = 22;

/** True when `version` (process.versions.node, e.g. "20.11.1") is below the supported major. */
export function nodeTooOld(version) {
  const major = Number(String(version).replace(/^v/, '').split('.')[0]);
  return !Number.isInteger(major) || major < MIN_NODE_MAJOR;
}

/** What to tell someone whose Node is too old. Plain words and where to get it. */
export function nodeTooOldMessage(version) {
  return `Vault Studio needs Node.js ${MIN_NODE_MAJOR} or newer. This computer has ${version || 'an unknown version'}.\nGet the current LTS from https://nodejs.org/ then run this again.`;
}

/**
 * True when `npm ci` has to run: dependencies are missing, or package-lock.json
 * changed after the last install (npm writes node_modules/.package-lock.json
 * on every install, so its time is "when dependencies were last installed").
 * Times are mtimeMs; undefined means the file is not there.
 */
export function needsInstall({ hasDependencies, lockMtimeMs, installedLockMtimeMs }) {
  if (!hasDependencies) return true;
  if (lockMtimeMs === undefined || installedLockMtimeMs === undefined) return false;
  return lockMtimeMs > installedLockMtimeMs;
}

/**
 * The stamp file each build leaves in dist. A dotfile on purpose: the server's
 * static file handler does not serve dotfiles, so it is never sent to a browser.
 */
export const BUILD_STAMP_FILE = '.build-stamp.json';

const COMMIT_HASH = /^[0-9a-f]{40,64}$/;

/**
 * What a build was made from: the package version, plus the commit hash when
 * the copy has git history (null for a zip download).
 */
export function buildStamp({ version, commit }) {
  const hash = typeof commit === 'string' ? commit.trim().toLowerCase() : '';
  return { version: String(version ?? ''), commit: COMMIT_HASH.test(hash) ? hash : null };
}

/** The stamp read back from its file text; undefined when it is missing or unreadable. */
export function parseBuildStamp(text) {
  if (typeof text !== 'string') return undefined;
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== 'object' || typeof raw.version !== 'string' || raw.version === '') return undefined;
    return buildStamp(raw);
  } catch {
    return undefined;
  }
}

/**
 * True when the web UI has to be built: there is no build, the build has no
 * stamp, or the stamp names a different version or commit than this copy.
 * Comparing what was built (not file times) also covers unzipping a new
 * download over an old folder and checking out an older commit. Edits that
 * are not committed do not change the stamp: run `npm run build` for those.
 */
export function needsBuild({ hasBuild, builtStamp, currentStamp }) {
  if (!hasBuild || !builtStamp) return true;
  return builtStamp.version !== currentStamp.version || builtStamp.commit !== currentStamp.commit;
}

/**
 * Where npm's own entry script may be, in the order to try. The path npm puts
 * in the environment (npm_execpath) is used only when it sits inside the
 * running Node's own install: anything else could point this script at a
 * file someone else chose. `join` and `sep` are node:path's, passed in
 * because this file has no imports.
 */
export function npmCliCandidates(nodeDir, npmExecPath, join, sep) {
  const windowsLayout = join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const unixLayout = join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const trustedFolders = [join(nodeDir, 'node_modules'), join(nodeDir, '..', 'lib', 'node_modules')];
  const fromEnv = typeof npmExecPath === 'string' ? join(npmExecPath) : '';
  const trusted = /npm-cli\.js$/.test(fromEnv) && trustedFolders.some((folder) => fromEnv.startsWith(folder + sep));
  return trusted ? [fromEnv, windowsLayout, unixLayout] : [windowsLayout, unixLayout];
}

const APP_FLAGS = ['--no-open', '--no-cli-path'];
const FULL_FLAGS = ['--full', '--acknowledge-risk'];

/**
 * Sort the command line into what to start and what to hand on.
 *  - default: the desktop app (start-desktop.mjs), with --no-open / --no-cli-path passed on;
 *  - --preview: the read-only preview (start-local.mjs);
 *  - --full --acknowledge-risk: the full server (start-local.mjs checks that both are there).
 * Anything else is reported in `bad`; nothing is started then.
 */
export function parseStartArgs(argv) {
  const args = [...argv];
  if (args.includes('--help') || args.includes('-h')) return { mode: 'help', pass: [], bad: [] };
  if (args.includes('--preview')) {
    return { mode: 'preview', pass: [], bad: args.filter((a) => a !== '--preview') };
  }
  if (args.includes('--full')) {
    return { mode: 'full', pass: args.filter((a) => FULL_FLAGS.includes(a)), bad: args.filter((a) => !FULL_FLAGS.includes(a)) };
  }
  return { mode: 'app', pass: args.filter((a) => APP_FLAGS.includes(a)), bad: args.filter((a) => !APP_FLAGS.includes(a)) };
}

export const START_HELP = [
  'Vault Studio: one command to install what is missing, build, and start.',
  '',
  '  node scripts/start.mjs              start the app and open it',
  '  node scripts/start.mjs --no-open    start the app and print the link only',
  '  node scripts/start.mjs --no-cli-path  hide your PATH from agent CLIs',
  '  node scripts/start.mjs --preview    read-only preview with empty data',
  '  node scripts/start.mjs --full --acknowledge-risk  full server, your own config',
  '',
  'Stop it with Ctrl+C. See docs/INSTALL.md.',
].join('\n');
