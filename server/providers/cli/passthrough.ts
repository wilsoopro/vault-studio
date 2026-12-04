/**
 * server/providers/cli/passthrough.ts — what a host CLI WRAPPER may still see
 * of the real HOME when the CLI runs under a private one (fix round F2, A).
 *
 * Fix round F1 gave every build (M3) and every kiro chat turn (C1/M5) a
 * private HOME and a scrubbed env. That broke installs where the agent CLI on
 * PATH is not the CLI itself but a tool-manager WRAPPER: e.g. a `kiro-cli`
 * shim that execs `aim sandbox --client kiro-cli`, where `aim` is a
 * tool-manager exec shim that finds its tool registry through `$HOME/.toolbox`.
 * Under the private HOME the registry is gone and the run exits 1 before doing
 * any work ("Command "aim" doesn't appear to be associated with any tool").
 *
 * The passthrough is a short, per-CLI list of:
 *  - `home`: HOME-RELATIVE paths that are symlinked from the private HOME to
 *    the real one (`<private HOME>/.toolbox -> <real HOME>/.toolbox`), only
 *    when the real path exists;
 *  - `env`: env NAMES whose values are POINTERS (an id or an absolute path),
 *    e.g. `SANDBOX_SESSION_ID`, which tells an `aim` launched from inside an
 *    existing sandbox session not to try to nest a second one.
 * Defaults are per CLI (adapter.wrapperPassthrough) and auto-detected (an
 * entry is used only when it exists / is set); `cliTools.<id>.passthrough` in
 * config.json replaces them. It is shown read only in Settings and on the
 * build timeline (names only, never values).
 *
 * SECURITY BOUNDARY — what this does and does NOT grant:
 *  - It is for the WRAPPER PROCESS, not the model. The kiro agent profile
 *    still denies the model every link AND its real target, on top of the
 *    data home, ~/.ssh, ~/.aws, ~/.gnupg, ~/.kiro and the kiro login dir
 *    (kiro-agent.ts sensitivePaths); kiro's file tools also only reach the
 *    worktree / workspace roots.
 *  - The links live exactly as long as the CLI process: they are created
 *    right before the spawn (AFTER setup, so setup cannot pre-plant one — a
 *    path that already exists is refused, N3) and removed when the CLI exits,
 *    so verify (model-written code) never sees them. Before any link (and
 *    the kiro profile) is created, the private HOME itself must still be a
 *    real directory at its canonical path and every directory on the way to
 *    a link a real directory inside it (F3, M1: setup could otherwise swap
 *    HOME or an ancestor for a symlink to the worktree). Under bwrap the real
 *    HOME is masked, so a link there would dangle anyway.
 *  - A symlink is not a read-only mount: "read-only" here means Vault Studio
 *    only LINKS, never copies or writes, and the list is limited to tool
 *    install dirs. Credential stores can never be listed: an entry that is,
 *    contains or sits inside ~/.aws, ~/.ssh, ~/.gnupg, ~/.kiro, the kiro login
 *    dir, ~/.config/gh or the data home is refused, before and after realpath
 *    (case-insensitively on darwin / win32, F3 m3).
 *  - An env name that looks like a credential (secret/password/token/key/
 *    credential/cookie/auth, any AWS identity, VAULT_STUDIO_*) is refused, and
 *    a value is only passed when it LOOKS like a pointer (a UUID-ish id or an
 *    absolute path), so a misconfigured name cannot carry a secret.
 */
import fs from "node:fs";
import path from "node:path";
import type { CliPassthroughSettings } from "../../../shared/types.js";
import { isWithin } from "../../builds/worktree.js";
import { sensitivePaths } from "./kiro-agent.js";

/** A CLI's built-in default list (each entry used only when it exists / is set on this host). */
export interface PassthroughDefaults {
  home: readonly string[];
  env: readonly string[];
}

/** No defaults (an adapter that declares none). */
export const NO_PASSTHROUGH: PassthroughDefaults = Object.freeze({ home: [], env: [] });

/**
 * Defaults for an npm-installed CLI (claude / gemini / codex): the Node
 * version managers whose PATH shims find their installs through HOME. NOT
 * verified live — none of those CLIs is installed on the build host; covered
 * by fixture tests only.
 */
export const NODE_MANAGER_PASSTHROUGH: PassthroughDefaults = Object.freeze({
  home: [".volta", ".nvm", ".asdf", ".local/share/mise"],
  env: ["VOLTA_HOME", "NVM_DIR", "ASDF_DATA_DIR", "MISE_DATA_DIR"],
});

/** A credential-looking env NAME. `session` is deliberately not on this list: see pointerValue. */
const CREDENTIAL_NAME_RE = /(secret|password|passwd|token|api[_-]?key|credential|private[_-]?key|cookie|auth)/i;
const AWS_IDENTITY_RE = /^AWS_/i;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** A value that is an id (hex / UUID-ish, no secret entropy claims) or an absolute path. */
const POINTER_VALUE_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\/[^\0\r\n]{0,1023})$/i;

/** HOME-relative paths that may never be passed through, nor anything above / below them. */
function deniedRelatives(): string[] {
  // sensitivePaths(undefined, "/") gives "/.ssh", "/.aws", … — strip the root.
  return sensitivePaths(undefined, path.sep).map((p) => path.relative(path.sep, p));
}

/**
 * Fix round F3 (m3): on a case-insensitive filesystem (the default on macOS
 * and Windows) `~/.AWS` IS `~/.aws`, so every credential-store comparison
 * below folds case there. Linux keeps exact comparison (`.AWS` is a different
 * directory on a case-sensitive FS).
 */
function caseInsensitiveFs(platform: NodeJS.Platform): boolean {
  return platform === "darwin" || platform === "win32";
}

/** isWithin, case-folded on a case-insensitive filesystem (F3, m3). */
function within(parent: string, child: string, ci: boolean): boolean {
  return ci ? isWithin(parent.toLowerCase(), child.toLowerCase()) : isWithin(parent, child);
}

/** Why a HOME-relative passthrough entry is refused, or undefined when acceptable. */
export function homeEntryProblem(entry: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (typeof entry !== "string" || entry.length === 0 || entry.length > 256) return "must be 1-256 characters";
  if (/[\0\r\n]/.test(entry)) return "contains a control character";
  if (path.isAbsolute(entry) || /^[A-Za-z]:/.test(entry)) return "must be relative to HOME, not absolute";
  const norm = path.normalize(entry);
  if (norm === "." || norm === "" || norm.split(/[\\/]/).includes("..")) return "must name a path inside HOME (no '.' or '..')";
  const ci = caseInsensitiveFs(platform);
  for (const d of deniedRelatives()) {
    if (within(d, norm, ci) || within(norm, d, ci)) return `"${entry}" is or contains a credential / login store (${d}) and is never passed through`;
  }
  return undefined;
}

/**
 * Fix round F3 (m5): how a skipped HOME entry is named on the timeline and in
 * Settings. An entry refused for its SHAPE (absolute, control characters, bad
 * length) is replaced by a placeholder, so a configured `/etc` never puts an
 * absolute path (or arbitrary text) on the record; a relative entry is shown
 * as `~/<entry>` so the user can see which one was skipped.
 */
function homeEntryLabel(entry: string): string {
  if (typeof entry !== "string" || entry.length === 0 || entry.length > 256 || /[\0\r\n]/.test(entry)) return "<refused invalid entry>";
  if (path.isAbsolute(entry) || /^[A-Za-z]:/.test(entry)) return "<refused absolute entry>";
  return `~/${entry}`;
}

/** F3 (m5): the env counterpart — a name that is not an env var name is never echoed. */
function envNameLabel(name: string): string {
  return typeof name === "string" && ENV_NAME_RE.test(name) ? `env ${name}` : "env <refused invalid env name>";
}

/** Why an env passthrough NAME is refused, or undefined when acceptable. */
export function envNameProblem(name: string): string | undefined {
  if (typeof name !== "string" || !ENV_NAME_RE.test(name)) return "must be an env var name";
  if (CREDENTIAL_NAME_RE.test(name) || AWS_IDENTITY_RE.test(name) || name.toUpperCase().startsWith("VAULT_STUDIO")) {
    return `"${name}" looks like a credential or Vault Studio's own setting and is never passed through`;
  }
  return undefined;
}

/** The effective list for one CLI: the config's when set, else the CLI's defaults. */
export function effectivePassthrough(
  configured: CliPassthroughSettings | undefined,
  defaults: PassthroughDefaults = NO_PASSTHROUGH,
): { home: string[]; env: string[]; source: "config" | "default" } {
  if (configured) return { home: [...(configured.home ?? [])], env: [...(configured.env ?? [])], source: "config" };
  return { home: [...defaults.home], env: [...defaults.env], source: "default" };
}

export interface PassthroughPlan {
  /** HOME-relative entries that will be linked (exist on this host, pass every check). */
  home: string[];
  /** Env names that will be passed (set on this host, value is a pointer). */
  env: string[];
  /** Entries left out, with why (names only, never values). */
  skipped: string[];
  source: "config" | "default";
}

export interface ResolveInput {
  configured: CliPassthroughSettings | undefined;
  /** The CLI adapter's defaults (adapter.wrapperPassthrough). */
  defaults?: PassthroughDefaults;
  /** The REAL HOME the links point into. */
  realHome: string | undefined;
  /** The env the wrapper values come from (the server's own env). */
  baseEnv: NodeJS.ProcessEnv;
  /** Vault Studio's data home: never linked, nor anything containing it. */
  dataHome?: string;
  /** The filesystem's platform (default process.platform); darwin / win32 compare case-insensitively (F3, m3). */
  platform?: NodeJS.Platform;
}

function safeRealpath(p: string): string | undefined {
  try {
    // F3 (m3): .native returns the on-disk letter case on a case-insensitive
    // FS (plain realpathSync keeps the case it was given: `.AWS` stays `.AWS`).
    return fs.realpathSync.native(p);
  } catch {
    return undefined;
  }
}

/** Decide what to pass for this run (no filesystem writes). */
export function resolvePassthrough(i: ResolveInput): PassthroughPlan {
  const eff = effectivePassthrough(i.configured, i.defaults);
  const plan: PassthroughPlan = { home: [], env: [], skipped: [], source: eff.source };
  const platform = i.platform ?? process.platform;
  const ci = caseInsensitiveFs(platform);
  const realHome = i.realHome && path.isAbsolute(i.realHome) ? i.realHome : undefined;
  const denyAbs = realHome ? sensitivePaths(i.dataHome, realHome) : [];
  if (i.dataHome) denyAbs.push(i.dataHome);
  const denyReal = denyAbs.map((d) => safeRealpath(d) ?? d);
  for (const entry of eff.home) {
    const problem = homeEntryProblem(entry, platform);
    if (problem) {
      plan.skipped.push(`${homeEntryLabel(entry)}: ${problem}`);
      continue;
    }
    if (!realHome) {
      plan.skipped.push(`~/${entry}: no real HOME`);
      continue;
    }
    const target = path.join(realHome, path.normalize(entry));
    const real = safeRealpath(target);
    if (!real) {
      // Auto-detect: an entry that does not exist on this host is simply not used.
      if (eff.source === "config") plan.skipped.push(`~/${entry}: not found`);
      continue;
    }
    // The realpath check catches `~/.toolbox -> ~/.aws` style indirection.
    if ([...denyAbs, ...denyReal].some((d) => within(d, real, ci) || within(real, d, ci) || within(d, target, ci) || within(target, d, ci))) {
      plan.skipped.push(`~/${entry}: resolves into a credential / login store or the data home`);
      continue;
    }
    plan.home.push(path.normalize(entry));
  }
  for (const name of eff.env) {
    const problem = envNameProblem(name);
    if (problem) {
      plan.skipped.push(`${envNameLabel(name)}: ${problem}`);
      continue;
    }
    const v = i.baseEnv[name];
    if (v === undefined || v === "") continue;
    if (!POINTER_VALUE_RE.test(v)) {
      plan.skipped.push(`env ${name}: value is not an id or an absolute path`);
      continue;
    }
    plan.env.push(name);
  }
  return plan;
}

export interface LinkedPassthrough {
  /** Env overlay for the CLI child (wrapper pointer names -> values). */
  env: Record<string, string>;
  /** Absolute link paths created under the private HOME. */
  links: string[];
  /** Real targets the links point to (deny them to the model). */
  targets: string[];
  /** Remove the links (never the targets). Idempotent; never throws. */
  dispose: () => void;
}

/**
 * Fix round F3 (M1): require the private HOME to still be the real directory
 * Vault Studio created. THREAT: setup (repo-controlled install scripts) runs
 * before the CLI with the whole scratch dir writable (runner.ts, bwrap
 * `writable`), so it can rename `scratch/home` away and put a symlink to the
 * worktree in its place. Every later check on `<HOME>/.kiro` or
 * `<HOME>/.toolbox` would then look at `<worktree>/.kiro` / `<worktree>/.toolbox`
 * (absent, so "not pre-planted"), and the engine would create
 * `<worktree>/.toolbox -> <real HOME>/.toolbox` and write the kiro profile
 * into `<worktree>/.kiro` — a path the model may write (fs_write on the
 * worktree), and whose name is not on the deny list. So: HOME must lstat as a
 * directory (not a symlink) AND its realpath must be itself (no symlinked
 * ancestor either; the callers create HOME at its canonical path). Throws a
 * build/turn-ending error otherwise. Call after setup and before anything is
 * linked or written under HOME.
 */
export function verifyPrivateHome(home: string): void {
  let ok = false;
  try {
    const st = fs.lstatSync(home);
    ok = st.isDirectory() && !st.isSymbolicLink() && fs.realpathSync.native(home) === home;
  } catch {
    ok = false;
  }
  // No absolute path in the message: it lands on the build timeline.
  if (!ok) throw new Error("refusing to run: the private HOME is no longer the real directory Vault Studio created (it was moved or replaced by a symlink before the CLI started, e.g. by setup)");
}

/**
 * Fix round F3 (M1): make every directory between `home` and the link's
 * parent a REAL directory inside `home`. A missing one is created here (0700,
 * one level at a time, never `recursive`, which would follow a planted
 * symlink); one that exists must lstat as a directory, not a symlink — setup
 * could have replaced e.g. `<HOME>/.config` or `<HOME>/.local/share` with a
 * symlink to the worktree so that the link lands there instead. Finally the
 * realpath of the parent must be exactly `<home>/<dirs>` (inside HOME).
 */
function ensureRealParentDirs(home: string, entry: string): void {
  const segs = entry.split(path.sep).filter((s) => s !== "");
  let cur = home;
  for (let n = 0; n < segs.length - 1; n++) {
    cur = path.join(cur, segs[n]!);
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(cur);
    } catch {
      fs.mkdirSync(cur, { mode: 0o700 });
      st = fs.lstatSync(cur);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`refusing to run: ~/${segs.slice(0, n + 1).join("/")} in the private HOME is not a real directory (something before the CLI replaced it, e.g. with a symlink)`);
    }
  }
  const parent = path.dirname(path.join(home, entry));
  let real: string | undefined;
  try {
    real = fs.realpathSync.native(parent);
  } catch {
    real = undefined;
  }
  if (real !== parent || !isWithin(home, real)) throw new Error(`refusing to run: the parent of ~/${entry} does not resolve inside the private HOME`);
}

/**
 * Create the links for `plan` under `privateHome`. Refuses (throws) when the
 * private HOME is not the real directory it was (F3, M1), when a directory
 * on the way to a link is not a real directory inside it (F3, M1), or when a
 * link path already exists: setup ran before this and could have planted a
 * symlink or a dir there (N3). Call dispose() as soon as the CLI exits.
 */
export function linkPassthrough(plan: PassthroughPlan, privateHome: string, realHome: string, baseEnv: NodeJS.ProcessEnv): LinkedPassthrough {
  const links: string[] = [];
  const targets: string[] = [];
  const dispose = (): void => {
    for (const l of links.splice(0)) {
      try {
        // unlink removes the link itself; it never follows it to the target.
        if (fs.lstatSync(l).isSymbolicLink()) fs.unlinkSync(l);
      } catch {
        /* already gone (the scratch dir is removed with the run anyway) */
      }
    }
  };
  try {
    verifyPrivateHome(privateHome);
    for (const entry of plan.home) {
      const link = path.join(privateHome, entry);
      if (!isWithin(privateHome, link) || link === privateHome) throw new Error(`passthrough ~/${entry} escapes the private HOME`);
      // F3 (M1): ancestors first, so the N3 check below cannot be answered through a planted symlink.
      ensureRealParentDirs(privateHome, path.relative(privateHome, link));
      if (lexists(link)) throw new Error(`refusing to run: ~/${entry} already exists in the private HOME (something before the CLI planted it)`);
      const target = path.join(realHome, entry);
      // Windows: a file symlink needs Developer Mode / elevation (EPERM), a directory junction does not.
      // Node reports a junction as a symbolic link, so the checks and unlink() above still apply.
      let isDir = false;
      try {
        isDir = fs.statSync(target).isDirectory();
      } catch {
        /* dangling target: plain link as before */
      }
      fs.symlinkSync(target, link, process.platform === "win32" && isDir ? "junction" : undefined);
      links.push(link);
      targets.push(target);
      const real = safeRealpath(target);
      if (real && real !== target) targets.push(real);
    }
  } catch (err) {
    dispose();
    throw err;
  }
  const env: Record<string, string> = {};
  for (const name of plan.env) {
    const v = baseEnv[name];
    if (v !== undefined) env[name] = v;
  }
  return { env, links: [...links], targets, dispose };
}

/** lstat-exists: true for a dangling symlink too. */
function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** One timeline / Settings line: names only, never values or absolute paths (refused entries are placeholders, F3 m5). */
export function describePassthrough(plan: PassthroughPlan): string {
  const parts: string[] = [];
  parts.push(plan.home.length > 0 ? `HOME links ${plan.home.map((h) => `~/${h}`).join(", ")}` : "no HOME links");
  parts.push(plan.env.length > 0 ? `env ${plan.env.join(", ")}` : "no env pointers");
  return `wrapper passthrough (${plan.source}, read-only for the CLI wrapper, denied to the model): ${parts.join("; ")}${plan.skipped.length > 0 ? `; skipped ${plan.skipped.join("; ")}` : ""}`;
}

/**
 * Resolve + link in one step, for a CLI about to run under `privateHome`
 * (the build engine and the kiro chat provider share this). The caller MUST
 * call `linked.dispose()` when the CLI exits, add `linked.links` +
 * `linked.targets` to a path-scoped CLI's denied list, and apply `linked.env`
 * after the scrubber.
 */
export function preparePassthrough(i: ResolveInput & { privateHome: string }): { plan: PassthroughPlan; linked: LinkedPassthrough } {
  const plan = resolvePassthrough(i);
  const linked = linkPassthrough(plan, i.privateHome, i.realHome ?? "", i.baseEnv);
  return { plan, linked };
}

/**
 * W1-B: for a CLI run with the user's OWN config under the REAL HOME (opt-in
 * "Use my own agents & plugins"): no HOME links are needed, but the wrapper's
 * pointer env (e.g. SANDBOX_SESSION_ID, which the env scrubber drops) still
 * is, so a tool-manager shim does not try to nest a second sandbox. Same
 * checks as resolvePassthrough (names and pointer-shaped values only).
 */
export function pointerEnvOnly(i: ResolveInput): Record<string, string> {
  const plan = resolvePassthrough(i);
  const env: Record<string, string> = {};
  for (const name of plan.env) {
    const v = i.baseEnv[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}
