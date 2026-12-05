/**
 * server/providers/cli/kiro-home.ts — what kiro-cli needs from the host to
 * run under a per-run private HOME: which profile format it reads, and (on
 * Windows) its sign-in store.
 *
 * Checked live on kiro-cli 3.8.2, Windows, 2026-12-05, with HOME and
 * USERPROFILE pointed at a private folder:
 *  - a bare folder: exit 1, "home directory not found";
 *  - with `AppData\Roaming` and `AppData\Local` created inside it: runs, but
 *    "Not logged in" (the sign-in lives in `%LOCALAPPDATA%\Kiro-Cli`, found
 *    through the profile folder, not through the APPDATA / LOCALAPPDATA
 *    variables: pointing only those at the real folders did not help);
 *  - with `AppData\Local\Kiro-Cli` in the private folder linked (a directory
 *    junction, no admin right needed) to the real store: `whoami` exits 0 and
 *    a chat run answers.
 * The link is for the kiro process only: the model is denied both the link
 * and its target in the run's profile, and the link is removed (never its
 * target) as soon as the run ends. Linux keeps using the XDG_DATA_HOME pointer
 * (./kiro.ts loginEnv); nothing here runs there.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runProbe } from "./spawn.js";
import type { KiroProfileFormat } from "./kiro-agent.js";

const formatCache = new Map<string, KiroProfileFormat>();

/** Tests: forget every remembered kiro version. */
export function resetKiroFormatCache(): void {
  formatCache.clear();
}

/** The profile format for a `kiro-cli --version` line: 3.x and later read rules, 2.x the old settings. */
export function kiroFormatForVersion(text: string): KiroProfileFormat | undefined {
  // The number kiro prints after its own name wins over any other number in
  // the text (a wrapper's banner, a path); without that name, the first one.
  const m = /kiro[-_ ]?cli\D{0,24}?(\d{1,4})\.\d{1,6}/i.exec(text) ?? /(?:^|[^0-9.])(\d{1,4})\.\d{1,6}(?:\.\d{1,6})?/.exec(text);
  if (!m) return undefined;
  return Number(m[1]) >= 3 ? "rules" : "legacy";
}

/**
 * Which profile format this kiro-cli reads, asked once per program
 * (`--version`) and remembered. An unreadable version means "legacy": a 3.x
 * CLI refuses that document outright (exit 4), so a wrong guess fails closed.
 */
export async function kiroProfileFormat(bin: string, opts: { baseEnv?: NodeJS.ProcessEnv; envPassthrough?: readonly string[] } = {}): Promise<KiroProfileFormat> {
  // Remembered per program FILE (its size and change time), so an upgrade in
  // place is asked again instead of served the old answer.
  let key = bin;
  try {
    const st = fs.statSync(bin);
    key = `${bin}\0${st.size}\0${st.mtimeMs}`;
  } catch {
    /* not a plain path: remember by name */
  }
  const known = formatCache.get(key);
  if (known) return known;
  try {
    const v = await runProbe({
      argv: [bin, "--version"],
      cwd: os.tmpdir(),
      timeoutMs: 15_000,
      ...(opts.baseEnv ? { baseEnv: opts.baseEnv } : {}),
      ...(opts.envPassthrough ? { envPassthrough: opts.envPassthrough } : {}),
    });
    const format = v.exit.ok ? kiroFormatForVersion(v.stdout) : undefined;
    if (format) {
      formatCache.set(key, format);
      return format;
    }
  } catch {
    /* fall through: legacy */
  }
  return "legacy";
}

export interface KiroHomeLinks {
  /** Link paths created inside the private HOME (deny these to the model). */
  links: string[];
  /** What they point at (deny these too). */
  targets: string[];
  /** Remove the links, never their targets. Safe to call twice. */
  dispose: () => void;
}

function lstat(p: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(p);
  } catch {
    return undefined;
  }
}

/** Create `dir` as a real directory, or accept an existing real one; a link or a file there is refused. */
function realDir(dir: string): void {
  const st = lstat(dir);
  if (!st) {
    fs.mkdirSync(dir, { mode: 0o700 });
    return;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`refusing to use ${path.basename(dir)} in the private HOME: it is not a plain folder`);
}

/** `dir` is a plain folder (not a link, not a file) right now. */
function isPlainDir(dir: string): boolean {
  const st = lstat(dir);
  return !!st && st.isDirectory() && !st.isSymbolicLink();
}

/**
 * Remove the sign-in link from a private HOME, and only that: nothing is
 * touched unless `AppData` and `AppData\Local` in it are still plain folders
 * (so a redirected parent can never lead this to someone else's Kiro-Cli),
 * and only a LINK is removed, never a real folder or its target.
 */
export function unlinkKiroStoreLink(privateHome: string): boolean {
  const appData = path.join(privateHome, "AppData");
  const local = path.join(appData, "Local");
  if (!isPlainDir(privateHome) || !isPlainDir(appData) || !isPlainDir(local)) return false;
  const link = path.join(local, "Kiro-Cli");
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return false;
    fs.unlinkSync(link);
    return true;
  } catch {
    return false;
  }
}

/**
 * Windows only: give the private HOME the profile folders kiro-cli requires
 * and link its sign-in store into it (see the file header). Without a store
 * (never signed in, or LOCALAPPDATA unset) no link is made and kiro reports
 * "not logged in" itself. Throws when the private HOME already holds
 * something where the folders or the link belong (e.g. planted by a build's
 * setup step), rather than writing through it.
 */
export function prepareKiroWindowsHome(privateHome: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): KiroHomeLinks {
  const none: KiroHomeLinks = { links: [], targets: [], dispose: () => undefined };
  if (platform !== "win32") return none;
  const appData = path.join(privateHome, "AppData");
  const local = path.join(appData, "Local");
  realDir(appData);
  realDir(path.join(appData, "Roaming"));
  realDir(local);
  const link = path.join(local, "Kiro-Cli");
  if (lstat(link)) throw new Error("refusing to link the Kiro sign-in store: AppData/Local/Kiro-Cli already exists in the private HOME");
  const realLocal = env.LOCALAPPDATA;
  if (!realLocal || !path.isAbsolute(realLocal)) return none;
  const store = path.join(realLocal, "Kiro-Cli");
  let target: string;
  try {
    target = fs.realpathSync.native(store);
    if (!fs.statSync(target).isDirectory()) return none;
  } catch {
    return none;
  }
  // Never a link back into the private HOME itself.
  const rel = path.relative(privateHome, target);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return none;
  fs.symlinkSync(target, link, "junction");
  // Look again now the link exists: if a parent folder was swapped for a link
  // between the checks above and the create, the store link has landed
  // somewhere this run does not own. Refuse to run rather than carry on.
  let landed = false;
  try {
    landed = isPlainDir(appData) && isPlainDir(local) && fs.realpathSync.native(local) === path.join(fs.realpathSync.native(privateHome), "AppData", "Local");
  } catch {
    landed = false;
  }
  if (!landed) {
    unlinkKiroStoreLink(privateHome);
    throw new Error("refusing to run: the private HOME changed while the Kiro sign-in store was being linked");
  }
  const dispose = (): void => {
    unlinkKiroStoreLink(privateHome);
  };
  return { links: [link], targets: [...new Set([target, store])], dispose };
}
