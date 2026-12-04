/**
 * server/providers/cli/winshim.ts — launch plan for a CLI binary on Windows.
 *
 * Node refuses to spawn `.cmd` / `.bat` without a shell (EINVAL, the
 * CVE-2024-27980 hardening), and running them through cmd.exe would put the
 * prompt in a command line cmd.exe interprets. So instead of a shell we READ
 * the shim, and only when it is exactly the stock npm `cmd-shim` form
 *
 *     ... & "%_prog%"  "%dp0%\node_modules\<pkg>\<entry>.js" %*
 *
 * we launch  node.exe <validated entry.js> ...args  with an argv ARRAY and
 * shell:false. The shim text is never executed or interpolated: only a
 * relative path that passes strict validation is extracted. Anything else
 * (hand-written scripts, extra flags, env tricks, `..`, absolute paths,
 * cmd metacharacters, entries outside the shim directory, non-JS entries,
 * unreadable or huge files) is rejected with a clear message.
 *
 * `.exe` / `.com` are launched directly. The configured executable path is
 * not rewritten anywhere else; only the spawn plan changes.
 */
import fs from "node:fs";
import path from "node:path";

export interface LaunchPlan {
  ok: true;
  /** The program to spawn. */
  command: string;
  /** Argument prefix placed before the caller's own args. */
  prefix: string[];
  /** Set when a shim was translated. */
  viaShim?: { shim: string; entry: string; node: string };
}
export interface LaunchRejection {
  ok: false;
  error: string;
}

const MAX_SHIM_BYTES = 16 * 1024;
/** Path segments an npm package entry may contain. No cmd/shell metacharacters. */
const SAFE_SEGMENT = /^[A-Za-z0-9@._+-][A-Za-z0-9@._ +-]*$/;
const ENTRY_EXT = new Set([".js", ".cjs", ".mjs"]);

// Modern cmd-shim (npm >= 7 / cmd-shim 4+).
const MODERN =
  /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%"  "%dp0%\\([^"\r\n]+)" %\*$/;
// Older cmd-shim: `"%~dp0\node.exe" "%~dp0\node_modules\...\x.js" %*` and `node "%~dp0\..." %*` branches.
const LEGACY = /^\s*(?:"%~dp0\\node\.exe"|node)\s+"%~dp0\\([^"\r\n]+)"\s+%\*\s*$/;

function reject(shim: string, why: string): LaunchRejection {
  return {
    ok: false,
    error: `cannot launch ${path.basename(shim)}: ${why}. Vault Studio only runs standard npm command shims (it will not run arbitrary .cmd/.bat scripts); configure the CLI's .exe or its node entry point instead.`,
  };
}

/** Validate the relative entry from a shim; returns the absolute real path or a reason. */
export function validateShimEntry(shimDir: string, rel: string): { entry: string } | { why: string } {
  if (rel.length > 400) return { why: "entry path too long" };
  const segs = rel.split("\\");
  if (segs.length < 2) return { why: "entry is not inside a package directory" };
  if (segs[0] !== "node_modules") return { why: "entry is not under node_modules" };
  for (const s of segs) {
    if (s === "" || s === "." || s === ".." || !SAFE_SEGMENT.test(s) || s.endsWith(".") || s.endsWith(" ")) {
      return { why: `unsafe path segment "${s.slice(0, 40)}"` };
    }
  }
  const ext = path.extname(segs[segs.length - 1]!).toLowerCase();
  if (!ENTRY_EXT.has(ext)) return { why: `entry is not a JavaScript file (${ext || "no extension"})` };
  let realDir: string;
  let realEntry: string;
  try {
    realDir = fs.realpathSync(shimDir);
    realEntry = fs.realpathSync(path.join(shimDir, ...segs));
    if (!fs.statSync(realEntry).isFile()) return { why: "entry is not a file" };
  } catch {
    return { why: "entry file does not exist" };
  }
  const relBack = path.relative(realDir, realEntry);
  if (relBack.startsWith("..") || path.isAbsolute(relBack)) return { why: "entry resolves outside the shim directory" };
  return { entry: realEntry };
}

export interface PlanOptions {
  env?: NodeJS.ProcessEnv;
  /** Test/override: the node.exe to use when the shim has no sibling node. */
  nodePath?: string;
  platform?: NodeJS.Platform;
}

function findNode(shimDir: string, o: PlanOptions): string | undefined {
  const sibling = path.join(shimDir, "node.exe");
  try {
    if (fs.statSync(sibling).isFile()) return sibling;
  } catch {
    /* none */
  }
  if (o.nodePath) return o.nodePath;
  const env = o.env ?? process.env;
  for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const c = path.join(dir, "node.exe");
    try {
      if (fs.statSync(c).isFile()) return c;
    } catch {
      /* next */
    }
  }
  // Last resort: the node running this server (only when it really is node).
  if (/^node(\.exe)?$/i.test(path.basename(process.execPath))) return process.execPath;
  return undefined;
}

/** Decide how to start `bin` (an absolute path). Non-Windows: always direct. */
export function planLaunch(bin: string, o: PlanOptions = {}): LaunchPlan | LaunchRejection {
  const platform = o.platform ?? process.platform;
  if (platform !== "win32") return { ok: true, command: bin, prefix: [] };
  const ext = path.extname(bin).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") {
    let text: string;
    try {
      const st = fs.statSync(bin);
      if (!st.isFile()) return reject(bin, "not a file");
      if (st.size > MAX_SHIM_BYTES) return reject(bin, "script is too large to be an npm command shim");
      text = fs.readFileSync(bin, "utf8");
    } catch (err) {
      return reject(bin, `unreadable (${(err as NodeJS.ErrnoException).code ?? "error"})`);
    }
    if (text.includes("\0")) return reject(bin, "not a text script");
    const lines = text.split(/\r?\n/);
    const rels = new Set<string>();
    for (const line of lines) {
      const m = MODERN.exec(line) ?? LEGACY.exec(line);
      if (m) rels.add(m[1]!);
    }
    const rel = rels.size === 1 ? [...rels][0] : undefined;
    if (!rel) return reject(bin, "not a recognised npm command shim");
    // Reject any other line that could run something else: only the known cmd-shim scaffolding is allowed.
    if (!lines.every(isScaffoldLine)) return reject(bin, "contains commands beyond the standard npm shim");
    const shimDir = path.dirname(bin);
    const v = validateShimEntry(shimDir, rel);
    if ("why" in v) return reject(bin, v.why);
    const node = findNode(shimDir, o);
    if (!node) return reject(bin, "node.exe was not found next to the shim or on PATH");
    return { ok: true, command: node, prefix: [v.entry], viaShim: { shim: bin, entry: v.entry, node } };
  }
  if (ext === ".exe" || ext === ".com") return { ok: true, command: bin, prefix: [] };
  // A path that does not exist (or has no extension) goes to spawn, which reports ENOENT clearly.
  if (!fs.existsSync(bin) || ext === "") return { ok: true, command: bin, prefix: [] };
  return reject(bin, `unsupported file type "${ext || "none"}"`);
}

const SCAFFOLD: RegExp[] = [
  /^\s*$/,
  /^@ECHO off$/i,
  /^GOTO start$/,
  /^:find_dp0$/,
  /^SET dp0=%~dp0$/,
  /^EXIT \/b$/,
  /^:start$/,
  /^SETLOCAL$/,
  /^CALL :find_dp0$/,
  /^IF EXIST "%dp0%\\node\.exe" \($/,
  /^\s+SET "_prog=%dp0%\\node\.exe"$/,
  /^\) ELSE \($/,
  /^\s+SET "_prog=node"$/,
  /^\s+SET PATHEXT=%PATHEXT:;\.JS;=;%$/,
  /^\)$/,
  // legacy forms
  /^@IF EXIST "%~dp0\\node\.exe" \($/i,
  /^\s*"%~dp0\\node\.exe"\s+"%~dp0\\[^"\r\n]+"\s+%\*\s*$/,
  /^\s*node\s+"%~dp0\\[^"\r\n]+"\s+%\*\s*$/,
  /^\) ELSE \($/,
  /^\s*SETLOCAL\s*$/,
  /^\s*SET PATHEXT=%PATHEXT:;\.JS;=;%\s*$/,
  /^@SETLOCAL$/i,
  MODERN,
];
function isScaffoldLine(line: string): boolean {
  return SCAFFOLD.some((r) => r.test(line));
}
