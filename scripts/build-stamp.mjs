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

/** The commit this copy is at, or undefined for a copy without git (a zip download). */
function currentCommit(root) {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', shell: false, windowsHide: true });
  return r.status === 0 ? String(r.stdout).trim() : undefined;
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
