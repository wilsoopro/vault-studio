/**
 * server/tmp-testing.ts — the temp folder tests should build under.
 *
 * On Windows os.tmpdir() can be a short name (C:\Users\RUNNER~1\AppData\...),
 * while git, the home folder and the native realpath all give the long one
 * (C:\Users\runneradmin\...). A test that makes a folder under the short name
 * and then compares it with a path the product resolved fails on spelling
 * alone. The plain fs.realpathSync does not expand a short name; the native
 * one does. Elsewhere this is os.tmpdir() with links resolved.
 */
import fs from "node:fs";
import os from "node:os";

/** os.tmpdir() as the file system itself spells it. */
export function realTmpdir(): string {
  return fs.realpathSync.native(os.tmpdir());
}

/**
 * Windows only: point TEMP and TMP at realTmpdir() so every os.tmpdir() call
 * in this process and its children gives the long name. Run once per test
 * file by vitest (server/vitest-setup.ts). Other systems are left alone.
 */
export function pinRealTmpdirOnWindows(platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") return;
  const real = realTmpdir();
  process.env["TEMP"] = real;
  process.env["TMP"] = real;
}
