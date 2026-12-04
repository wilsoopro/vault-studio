/**
 * server/providers/cli/kiro-agent.ts — confine kiro-cli with a per-run agent
 * profile (fix round F1, C1 build engine + M5 chat).
 *
 * `--trust-tools=fs_read,fs_write` on its own lets kiro read and write ANY
 * path the user can (~/.ssh, ~/.vault-studio/secrets.json, <repo>/.git/config).
 * kiro-cli 2.28.0 scopes its file tools through the agent profile's
 * `toolsSettings.<tool>.allowedPaths` / `deniedPaths`. Checked live on this
 * host (2026-10-08, headless `chat --no-interactive --output-format
 * stream-json --agent <name> --trust-tools=fs_read,fs_write`):
 *  - a write inside allowedPaths ran; a write outside it was refused ("tool
 *    permission approval is not supported in non-interactive mode") — EVEN
 *    WITH --trust-tools;
 *  - a read under deniedPaths was refused even though an allowedPaths glob
 *    also matched it (deny wins).
 *
 * The profile is written to `<private HOME>/.kiro/agents/<name>.json` — the
 * child's HOME is the build's scratch home (or a temp dir for chat), so the
 * profile is a kiro "global" agent that never lives in the committed tree and
 * is deleted with that HOME. The name is random per run, so a `.kiro/agents`
 * profile committed in the repo (a workspace agent, which kiro would prefer)
 * cannot shadow it. `mcpServers: {}` + `includeMcpJson: false` keep the
 * user's own MCP servers out of an unattended run.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLI_AGENT_NAME_RE } from "../../../shared/cli-engines.js";

export interface KiroScope {
  mode: "chat" | "build";
  /** Directories kiro may read (recursively). */
  read: readonly string[];
  /** Build only: files/dirs kiro may write. A directory is written as `<dir>/**`. */
  write?: readonly string[];
  /** Always refused, even inside an allowed dir. A directory is denied as `<dir>` + `<dir>/**`. */
  denied: readonly string[];
}

/** `<dir>` and `<dir>/**` for a directory, the path itself for a file. */
function globsFor(p: string, isDir: boolean): string[] {
  return isDir ? [p, `${p}/**`] : [p];
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    // A not-yet-existing allowed path ("src" before the engine creates it) is a directory prefix.
    return path.extname(p) === "";
  }
}

/** The agent profile document (kiro-cli 2.28 agent config format). */
export function kiroAgentProfile(name: string, scope: KiroScope): Record<string, unknown> {
  const read = scope.read.flatMap((p) => globsFor(p, true));
  const denied = [...new Set(scope.denied.flatMap((p) => globsFor(p, isDir(p))))];
  const toolsSettings: Record<string, unknown> = { fs_read: { allowedPaths: read, deniedPaths: denied } };
  const tools = ["fs_read"];
  if (scope.mode === "build") {
    tools.push("fs_write");
    toolsSettings.fs_write = { allowedPaths: (scope.write ?? []).flatMap((p) => (isDir(p) ? [`${p}/**`] : [p])), deniedPaths: denied };
  }
  return {
    name,
    description: scope.mode === "build" ? "Vault Studio build (confined to the build worktree)" : "Vault Studio chat (read-only, workspace roots)",
    prompt: null,
    tools,
    // Nothing is auto-approved by the profile itself; --trust-tools names the
    // tools, and the path scopes above still apply to them.
    allowedTools: [],
    toolsSettings,
    mcpServers: {},
    includeMcpJson: false,
    resources: [],
  };
}

/** Write the profile under `<home>/.kiro/agents/` (0600) and return its agent name. */
export function writeKiroAgent(home: string, scope: KiroScope): { name: string; file: string } {
  const name = `vs-${scope.mode}-${crypto.randomBytes(6).toString("hex")}`;
  const dir = path.join(home, ".kiro", "agents");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${name}.json`);
  fs.writeFileSync(file, JSON.stringify(kiroAgentProfile(name, scope), null, 2), { encoding: "utf8", mode: 0o600, flag: "wx" });
  return { name, file };
}

/**
 * Paths kiro must never touch, whatever its scope: the data home's settings,
 * secrets, token and agent files, and the user's credential stores (including
 * kiro's own login database). Wave 1 review (M1): also what the server reads
 * as instructions or code — skills/, lessons.json and plugins/ (imported at
 * boot) — so they are denied up front, not only caught afterwards by the
 * build guard.
 *
 * Wave 3 review (M2): userscripts/ too — what it holds is offered to the
 * browser for install, so a build may not write it.
 *
 * Wave 5: the long-term memory database (and the journal names SQLite would
 * replay), the old memory note folder, and the stored meeting briefs.
 * Wave 5 review: memory.db-shm (m4) and the usage ledger (M2).
 *
 * Wave 6: services.json (one-click launchers), and the two wave 4 files it is
 * modelled on, commands.json and presets.json, which were guarded for the
 * agent file tools and builds but missing here, so a kiro-engine build could
 * have rewritten them.
 *
 * S5: devices.json (paired-device token digests, server/devices.ts) — no CLI,
 * agent tool or Files route may read or write it.
 */
export function sensitivePaths(dataHome: string | undefined, userHome: string = os.homedir()): string[] {
  const out: string[] = [];
  if (dataHome) {
    for (const f of ["config.json", "secrets.json", "token", "mcp-servers.json", "mcp.json", "agents", "skills", "lessons.json", "plugins", ".guard-snapshot", "userscripts", "memory.db", "memory.db-journal", "memory.db-wal", "memory.db-shm", "memory", "meeting-briefs.json", "calendar-hub", "usage-ledger.jsonl", "usage-checkpoint.json", "commands.json", "presets.json", "services.json", "devices.json", path.join("jarvis", "actions.json")]) out.push(path.join(dataHome, f));
  }
  for (const d of [".ssh", ".aws", ".gnupg", ".kiro", path.join(".local", "share", "kiro-cli"), path.join(".config", "gh")]) out.push(path.join(userHome, d));
  return out;
}

/** Most agent names listed for the Settings dropdown (a large agents dir is cut, sorted first). */
export const MAX_LISTED_KIRO_AGENTS = 500;

/**
 * W1-B: the names of the user's own kiro agents (`name` inside each
 * `<dir>/*.json`), for "Use my own agents & plugins". Read-only, best effort:
 * an unreadable or invalid file is skipped; only names kiro's `--agent` and
 * our schema accept (CLI_AGENT_NAME_RE) are listed, and never a per-run
 * profile this app generated (`vs-chat-*` / `vs-build-*`). Sorted, de-duplicated.
 */
export function listKiroAgentNames(dir: string | null | undefined): string[] {
  if (!dir) return [];
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const names = new Set<string>();
  for (const f of files) {
    try {
      const data: unknown = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const name = typeof data === "object" && data !== null ? (data as Record<string, unknown>).name : undefined;
      if (typeof name === "string" && CLI_AGENT_NAME_RE.test(name) && !/^vs-(chat|build)-[0-9a-f]+$/.test(name)) names.add(name);
    } catch {
      // Skip an unreadable / invalid file rather than failing the list.
    }
  }
  return [...names].sort().slice(0, MAX_LISTED_KIRO_AGENTS);
}
