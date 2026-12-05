/**
 * server/providers/cli/mcp.ts — hand the user's MCP servers to an agent CLI
 * (phase 3, item 8).
 *
 * Only Claude Code takes an explicit config today (`--mcp-config <file>
 * --strict-mcp-config`). The file is the ONLY place a clear secret value is
 * written outside the 0600 secrets store, so it is: created in a fresh
 * private directory (0700) under the OS temp dir, written 0600 with O_EXCL,
 * passed by path (never on the command line or in the env), and removed with
 * its directory as soon as the CLI run ends — success, failure or cancel.
 * Antigravity / Codex / Kiro keep using their own MCP configuration for now.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pidAlive, procStartTime } from "../../builds/children.js";
import { unlinkKiroStoreLink } from "./kiro-home.js";

/** A server with its secret refs RESOLVED (built by the MCP manager, never persisted). */
export interface ResolvedMcpServer {
  id: string;
  transport: "stdio" | "http";
  command?: string;
  args: string[];
  url?: string;
  env: Record<string, string>;
  headers: Record<string, string>;
}

/** Claude Code's `mcpServers` document for these servers. */
export function claudeMcpConfig(servers: readonly ResolvedMcpServer[]): { mcpServers: Record<string, Record<string, unknown>> } {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const s of servers) {
    if (s.transport === "http") {
      mcpServers[s.id] = { type: "http", url: s.url, ...(Object.keys(s.headers).length > 0 ? { headers: s.headers } : {}) };
    } else {
      mcpServers[s.id] = { command: s.command, args: s.args, ...(Object.keys(s.env).length > 0 ? { env: s.env } : {}) };
    }
  }
  return { mcpServers };
}

/** Every secret value in these servers (for redaction of the CLI's output). */
export function mcpSecretValues(servers: readonly ResolvedMcpServer[]): string[] {
  return servers.flatMap((s) => [...Object.values(s.env), ...Object.values(s.headers)]).filter((v) => v.length >= 4);
}

export interface TempMcpConfig {
  file: string;
  /** Remove the file and its private directory. Idempotent; never throws. */
  dispose: () => void;
}

/** Write a 0600 temp config in a 0700 private dir; call dispose() when the run ends. */
export function writeTempMcpConfig(doc: unknown): TempMcpConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mcp-"));
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, "mcp.json");
  try {
    // F2 (N2): the owner marker first, so the boot sweep of ANOTHER instance
    // never mistakes this live run's dir for a crashed one.
    writeOwnerMarker(dir);
    fs.writeFileSync(file, JSON.stringify(doc), { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return {
    file,
    dispose: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort: the OS temp cleaner is the backstop */
      }
    },
  };
}

/** Temp-dir prefixes that may hold a clear MCP value or a CLI agent profile. */
const STALE_PREFIXES = ["vs-mcp-", "vs-kiro-"];

/**
 * Fix round F2 (N2): the longest a CLI run that owns one of these dirs may
 * last — the build engine's default timeout (chat turns are shorter). A dir
 * younger than this may belong to a run that is still going.
 */
export const LONGEST_CLI_RUN_MS = 25 * 60_000;

/** Fix round F2 (N2): the file in each temp dir naming the process that owns it. */
export const OWNER_MARKER = ".vs-owner.json";

/**
 * Record this process as the owner of `dir` (pid + kernel start time, so a
 * later reuse of the pid by an unrelated process is not mistaken for us).
 */
export function writeOwnerMarker(dir: string): void {
  const start = procStartTime(process.pid);
  fs.writeFileSync(path.join(dir, OWNER_MARKER), JSON.stringify({ pid: process.pid, ...(start ? { start } : {}) }), { encoding: "utf8", mode: 0o600, flag: "wx" });
}

/**
 * Is the owner named by `dir`'s marker provably gone? No / unreadable marker
 * = cannot prove it (a dir from an older build, or another program) = false.
 * A live pid is gone only when its start time provably differs (pid reuse).
 */
function ownerProvablyDead(dir: string): boolean {
  let m: { pid?: unknown; start?: unknown };
  try {
    m = JSON.parse(fs.readFileSync(path.join(dir, OWNER_MARKER), "utf8")) as typeof m;
  } catch {
    return false;
  }
  if (typeof m.pid !== "number" || !Number.isInteger(m.pid) || m.pid <= 0) return false;
  if (!pidAlive(m.pid)) return true;
  if (typeof m.start !== "string") return false;
  const now = procStartTime(m.pid);
  return now !== undefined && now !== m.start;
}

/** Newest mtime of the dir itself and its marker (the dir's age signal). */
function newestMtimeMs(dir: string, st: fs.Stats): number {
  let t = st.mtimeMs;
  try {
    t = Math.max(t, fs.statSync(path.join(dir, OWNER_MARKER)).mtimeMs);
  } catch {
    /* no marker */
  }
  return t;
}

/**
 * Fix round F1 (M4): boot sweep. A run cut off by a crash or a kill -9 never
 * reaches its dispose(), leaving a `vs-mcp-*` dir with CLEAR MCP secret
 * values (or a `vs-kiro-*` private HOME) in the OS temp dir.
 *
 * Fix round F2 (N2): the temp dir is shared by EVERY Vault Studio instance
 * this user runs (another data home / port), so "this server owns no run
 * yet" says nothing about the others. A dir is removed only when it is
 * PROVABLY stale: older than the longest CLI run AND its owner marker names a
 * process that is gone. A live owner (any age), a young dir, or a dir with no
 * marker is never touched. Plain files, symlinks and other users' dirs are
 * left alone. Returns the names removed.
 */
export function sweepStaleTempDirs(dir: string = os.tmpdir(), opts: { minAgeMs?: number; now?: number } = {}): string[] {
  const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
  const minAge = opts.minAgeMs ?? LONGEST_CLI_RUN_MS;
  const now = opts.now ?? Date.now();
  const removed: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!STALE_PREFIXES.some((p) => name.startsWith(p))) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.lstatSync(full);
      if (!st.isDirectory() || st.isSymbolicLink()) continue;
      if (uid !== undefined && st.uid !== uid) continue;
      if (now - newestMtimeMs(full, st) <= minAge) continue;
      if (!ownerProvablyDead(full)) continue;
      // A cut-off kiro run on Windows may have left the link to kiro's sign-in
      // store (./kiro-home.ts): remove the link itself first, so the recursive
      // delete below never has a link to walk.
      // Only through plain folders, so a redirected parent never leads it elsewhere.
      unlinkKiroStoreLink(full);
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(name);
    } catch {
      /* raced with another cleaner, or not ours: leave it */
    }
  }
  return removed;
}
