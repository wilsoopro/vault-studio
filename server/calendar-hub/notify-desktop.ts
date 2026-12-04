/**
 * server/calendar-hub/notify-desktop.ts — one desktop notification per OS
 * (D1), shown while Studio runs. No third-party push service is used.
 *
 *  - Windows: Windows PowerShell 5.1 by its absolute path (powershellPath)
 *    runs scripts/windows/notify-toast.ps1 with -File. The title and body
 *    travel in the environment (VS_NOTIFY_TITLE / VS_NOTIFY_BODY), never on
 *    the command line; the script XML-escapes them for the toast.
 *  - macOS: /usr/bin/osascript with an `on run argv` handler; the text is
 *    passed as argv items, never spliced into the script.
 *  - Linux: notify-send, found by scanning PATH, with `--` before the text.
 *  - Anything else: not supported (reported, never thrown).
 *
 * The text is cleaned first (control and bidi characters removed, one line,
 * title ≤ 64, body ≤ 200). The program runs through execFile: no shell, a
 * 10 s timeout, windowsHide, and a scrubbed environment. A failure is
 * returned as { ok: false, detail } and is never fatal.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scrubEnv } from "../builds/env.js";
import { powershellPath } from "../desktop-apps.js";

/** The toast script, shipped in this repo. */
export const NOTIFY_TOAST_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "windows", "notify-toast.ps1");
export const TITLE_MAX = 64;
export const BODY_MAX = 200;
export const NOTIFY_TIMEOUT_MS = 10_000;
const OSASCRIPT = "/usr/bin/osascript";

export interface DesktopNote {
  title: string;
  body: string;
}

/** The program to run: argv only, plus the extra environment it needs. */
export interface DesktopCommand {
  file: string;
  args: string[];
  /** Added to the scrubbed environment (Windows: the text). */
  env: Record<string, string>;
}

// Control characters, and the bidi controls that can make text read differently than it is.
// eslint-disable-next-line no-control-regex
const STRIP_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** One line, no control or bidi characters, capped with an ellipsis. */
export function cleanNoteText(s: string, max: number): string {
  const one = String(s ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(STRIP_RE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** An argv item that cannot be read as an option (a leading dash gets a space). */
function notAnOption(s: string): string {
  return s.startsWith("-") ? ` ${s}` : s;
}

function isExecutableFile(p: string): boolean {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first `name` in env.PATH (absolute directories only). */
export function findOnPath(name: string, env: NodeJS.ProcessEnv, isExec: (p: string) => boolean = isExecutableFile): string | undefined {
  for (const dir of (env["PATH"] ?? "").split(":")) {
    if (!dir || !path.posix.isAbsolute(dir)) continue;
    const p = path.posix.join(dir, name);
    if (isExec(p)) return p;
  }
  return undefined;
}

/**
 * The command that shows `n` on `platform`, or why it cannot. Pure apart
 * from the PATH lookup on Linux (injectable for tests).
 */
export function desktopCommand(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  n: DesktopNote,
  opts: { isExec?: (p: string) => boolean; script?: string } = {},
): DesktopCommand | { unsupported: string } {
  const title = cleanNoteText(n.title, TITLE_MAX) || "Vault Studio";
  const body = cleanNoteText(n.body, BODY_MAX);
  if (platform === "win32") {
    return {
      file: powershellPath(env),
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", opts.script ?? NOTIFY_TOAST_SCRIPT],
      env: { VS_NOTIFY_TITLE: title, VS_NOTIFY_BODY: body },
    };
  }
  if (platform === "darwin") {
    return {
      file: OSASCRIPT,
      args: ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", notAnOption(title), notAnOption(body)],
      env: {},
    };
  }
  if (platform === "linux") {
    const bin = findOnPath("notify-send", env, opts.isExec);
    if (!bin) return { unsupported: "notify-send is not installed" };
    return { file: bin, args: ["--app-name=Vault Studio", "--", title, body], env: {} };
  }
  return { unsupported: `desktop notifications are not supported on ${platform}` };
}

/** Runs a program: argv only, no shell. Resolves with how it ended; never rejects. */
export type NotifySpawn = (
  file: string,
  args: readonly string[],
  opts: { env: NodeJS.ProcessEnv; timeout: number; windowsHide: true; shell: false },
) => Promise<{ ok: boolean; detail: string }>;

const defaultSpawn: NotifySpawn = (file, args, opts) =>
  new Promise((resolve) => {
    try {
      execFile(file, [...args], { ...opts, maxBuffer: 64 * 1024 }, (err, _stdout, stderr) => {
        if (!err) return resolve({ ok: true, detail: "" });
        const why = String(stderr || err.message).replace(/\s+/g, " ").trim().slice(0, 200);
        resolve({ ok: false, detail: why || "the notification program failed" });
      });
    } catch (err) {
      resolve({ ok: false, detail: (err as Error).message.slice(0, 200) });
    }
  });

/** Environment names a desktop notifier needs on Linux (display and session bus). */
const LINUX_PASS = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"];

/** The per-OS notifier the hub uses. */
export function createDesktopNotifier(deps: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; spawn?: NotifySpawn; isExec?: (p: string) => boolean } = {}) {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const spawn = deps.spawn ?? defaultSpawn;
  return async (n: DesktopNote): Promise<{ ok: boolean; detail: string }> => {
    try {
      const cmd = desktopCommand(platform, env, n, deps.isExec ? { isExec: deps.isExec } : {});
      if ("unsupported" in cmd) return { ok: false, detail: cmd.unsupported };
      if (platform === "win32" && !deps.spawn && (!fs.existsSync(cmd.file) || !fs.existsSync(NOTIFY_TOAST_SCRIPT))) {
        return { ok: false, detail: "Windows PowerShell or the toast script was not found" };
      }
      const base = scrubEnv(env, platform === "linux" ? LINUX_PASS : []);
      // The session bus address names a socket, not a secret; scrubEnv drops it by its name.
      const bus = platform === "linux" ? env["DBUS_SESSION_BUS_ADDRESS"] : undefined;
      const full: NodeJS.ProcessEnv = { ...base, ...(bus ? { DBUS_SESSION_BUS_ADDRESS: bus } : {}), ...cmd.env };
      return await spawn(cmd.file, cmd.args, { env: full, timeout: NOTIFY_TIMEOUT_MS, windowsHide: true, shell: false });
    } catch (err) {
      return { ok: false, detail: (err as Error).message.slice(0, 200) };
    }
  };
}
