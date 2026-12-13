/**
 * scripts/build-stamp.mjs — reads and writes the build stamp (see
 * start-lib.mjs for the format and the rebuild decision). Used by the build
 * (vite.config.ts writes it after every successful build) and by
 * scripts/start.mjs (compares it with this copy before starting).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BUILD_STAMP_FILE, buildStamp, parseBuildStamp } from './start-lib.mjs';

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', shell: false, windowsHide: true });
  return r.status === 0 ? String(r.stdout).trim() : undefined;
}

/**
 * The folder with links resolved; the text itself when it cannot be read.
 * The native realpath also expands a Windows short name (C:\Users\RUNNER~1):
 * git prints the long name, so the plain one made a copy reached through its
 * short name look like it was not its own top level.
 */
function realFolder(folder) {
  try {
    return fs.realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
}

/** True when two folder paths name the same folder (Windows paths compare without case). */
export function sameFolder(a, b, platform = process.platform) {
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** The commit this copy is at, or undefined for a copy without git (a zip download). */
function currentCommit(root) {
  // A zip copy unpacked inside some other git repository is not that
  // repository: its commit says nothing about this copy, so it is ignored.
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top || !sameFolder(realFolder(top), realFolder(root))) return undefined;
  return git(root, ['rev-parse', 'HEAD']);
}

/** The stamp a build of this copy would carry right now. */
export function readCurrentStamp(root) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return buildStamp({ version, commit: currentCommit(root) });
}

/** The stamp the existing build carries; undefined when there is none. */
export function readBuiltStamp(root) {
  try {
    return parseBuildStamp(fs.readFileSync(path.join(root, 'dist', BUILD_STAMP_FILE), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Record what the build in dist was made from. */
export function writeBuildStamp(root) {
  fs.writeFileSync(path.join(root, 'dist', BUILD_STAMP_FILE), `${JSON.stringify(readCurrentStamp(root))}\n`);
}
