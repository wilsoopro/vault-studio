/**
 * server/config.ts — resolve the user's data home ($VAULT_STUDIO_HOME, default
 * ~/.vault-studio) and load a validated Config by merging the user's
 * config.json over the repo's config.example.json defaults.
 *
 * Nothing personal or employer-internal is ever written here; all user state
 * lives under the data home, never in the repo.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigSchema, RETIRED_CLI_IDS, type Config } from "../shared/types.js";

/** Resolve the data-home directory from the environment. */
export function resolveHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.VAULT_STUDIO_HOME;
  if (fromEnv && fromEnv.trim() !== "") {
    return path.resolve(fromEnv);
  }
  return path.join(os.homedir(), ".vault-studio");
}

/** The set of well-known paths inside the data home. */
export interface StudioPaths {
  home: string;
  configJson: string;
  token: string;
  agentsDir: string;
  mcpJson: string;
  sessionsDir: string;
  auditLog: string;
  memoryDir: string;
  secretsJson: string;
  automationsJson: string;
  lessonsJson: string;
  observationsJson: string;
  lessonApplicationsJson: string;
  evolveJson: string;
  evolveStagingDir: string;
  skillsDir: string;
  /** Review round 1: the accepted-skills manifest (name + sha256 + acceptedAt). */
  skillsManifestJson: string;
  /** Phase 3: CI builds (records, timelines, git worktrees) and the project registry. */
  buildsDir: string;
  /** Phase 3 item 5: the self-build backlog. */
  backlogJson: string;
  /** Phase 3 item 8: MCP servers managed in Settings > MCP (secret values live in secretsJson). */
  mcpServersJson: string;
  /** Wave 1 (F1): data-home plugins, `<pluginsDir>/<id>/plugin.mjs` (server/plugins/loader.ts). */
  pluginsDir: string;
  /** Wave 1 (#1): the user's own intro video + poster (server/intro-assets.ts). */
  introDir: string;
  /** Wave 2 (#3): stored Morning briefs, `<briefsDir>/<date>.json`. */
  briefsDir: string;
  /** Wave 2 (#4): the Home inbox's dismissals. */
  dismissalsJson: string;
  /** Wave 2 (#5): the optional Vault Brain inventory (names, tracks, tags). */
  brainInventoryJson: string;
  /** Wave 3 (#10a): captured workflow events, the per-install capture secrets (hashed) and candidate state. */
  captureDir: string;
  /** Wave 3 (#9): the user's own userscript registry plus the scripts accepted builds added. */
  userscriptsDir: string;
  /** Wave 4 (#6): the user's saved commands (argv arrays), guarded like plugins. */
  commandsJson: string;
  /** Wave 4 (#7): the Command Deck preset chips, guarded like plugins. */
  presetsJson: string;
  /** Wave 4 (#7): the runs ledger, one JSONL row per chat send. */
  runsJsonl: string;
  /** S4: the artifacts log, one JSONL row per CLI panel Save (chat writes are in runsJsonl). */
  artifactsJsonl: string;
  /** Wave 4 (#8): the pick-next agent's decisions and the build outcomes. */
  pipelineTraceJsonl: string;
  /** Wave 5 (#14): long-term memory (SQLite + fts5), shared by the Memory view and the `memory` tool. */
  memoryDb: string;
  /** Wave 5 (#13): stored meeting prep briefs. */
  meetingBriefsJson: string;
  /** Calendar Hub: sources/<id>.json event stores, reminders.json, drafts.json (0700 dir, 0600 files, guarded). */
  calendarHubDir: string;
  communicationsSourcesJson: string;
  communicationsRulesJson: string;
  communicationsPreviewsJson: string;
  communicationsDraftsJson: string;
  /** The optional email outbox: one send tool and its argument names (0600, guarded). */
  communicationsOutboxJson: string;
  /** Wave 5 review (M2): the usage ledger the budget sums. */
  usageLedgerJsonl: string;
  /** Wave 5 re-review (M2-bis): the ledger's signed checkpoint. */
  usageCheckpointJson: string;
  /** Wave 6 (#19): the user's local companion apps (port + optional argv launcher), guarded like commands.json. */
  servicesJson: string;
  /** S5: paired devices — id, name, user agent, dates and a keyed digest of each device's own token. */
  devicesJson: string;
  /** S7: the setup wizard's state — when it was finished and which providers passed a test (no secrets). */
  setupJson: string;
}

export function studioPaths(home: string): StudioPaths {
  return {
    home,
    configJson: path.join(home, "config.json"),
    token: path.join(home, "token"),
    agentsDir: path.join(home, "agents"),
    mcpJson: path.join(home, "mcp.json"),
    sessionsDir: path.join(home, "sessions"),
    auditLog: path.join(home, "audit.log"),
    memoryDir: path.join(home, "memory"),
    secretsJson: path.join(home, "secrets.json"),
    automationsJson: path.join(home, "automations.json"),
    lessonsJson: path.join(home, "lessons.json"),
    observationsJson: path.join(home, "observations.jsonl"),
    // Item 6 (lesson health): the lesson-application log — one line per
    // (lesson, application), the join key between a lesson and the corrections
    // that followed it in the same session. Append-only JSONL, size-capped.
    lessonApplicationsJson: path.join(home, "lesson-applications.jsonl"),
    evolveJson: path.join(home, "evolve.json"),
    // The staging area for evolve PROPOSALS: one JSON file per proposal. It
    // lives under the data home like every other learning-system artifact; a
    // scheduled evolve only ever writes HERE, never to live lessons/agents.
    evolveStagingDir: path.join(home, "evolve-staging"),
    // Where an ACCEPTED skill proposal is promoted to a live skill file.
    skillsDir: path.join(home, "skills"),
    // Review round 1: which skill files a human accepted, with the sha256 of
    // the content they accepted. Only matching files are injected. Kept
    // OUTSIDE skills/ so the folder listing is only skill files.
    skillsManifestJson: path.join(home, "skills-manifest.json"),
    // Phase 3: every build's record, timeline and git worktree lives under
    // here, so worktree removal is always contained to this directory.
    buildsDir: path.join(home, "builds"),
    backlogJson: path.join(home, "backlog.json"),
    mcpServersJson: path.join(home, "mcp-servers.json"),
    pluginsDir: path.join(home, "plugins"),
    introDir: path.join(home, "intro"),
    // Wave 2: one stored Morning brief per day (0600 files; they hold mail).
    briefsDir: path.join(home, "briefs"),
    // Wave 2: the Home inbox's per-day dismissed ids (no text).
    dismissalsJson: path.join(home, "dismissals.json"),
    // Wave 2: the user's OWN project inventory for Vault Brain (optional).
    brainInventoryJson: path.join(home, "brain", "inventory.json"),
    // Wave 3: capture/events.jsonl, capture/installs.json (salted hashes only)
    // and capture/candidates.json. All 0600; events are pruned to retentionDays.
    captureDir: path.join(home, "capture"),
    // Wave 3: userscripts/registry.json (the user's own list), auto.json and
    // auto/<id>.user.js (copies of the scripts accepted builds added).
    userscriptsDir: path.join(home, "userscripts"),
    // Wave 4: saved commands + preset chips (user-edited, never server-written),
    // and two server-written logs (0600): the runs ledger and the pipeline trace.
    commandsJson: path.join(home, "commands.json"),
    presetsJson: path.join(home, "presets.json"),
    runsJsonl: path.join(home, "runs.jsonl"),
    // S4: CLI panel saves (0600, server-written, sandbox-protected like runs.jsonl).
    artifactsJsonl: path.join(home, "artifacts.jsonl"),
    pipelineTraceJsonl: path.join(home, "pipeline-trace.jsonl"),
    // Wave 5: memory.db (0600, guarded) and the meeting briefs (0600, guarded).
    memoryDb: path.join(home, "memory.db"),
    meetingBriefsJson: path.join(home, "meeting-briefs.json"),
    // Calendar Hub: the per-source event stores, the reminder ledger and the draft index.
    calendarHubDir: path.join(home, "calendar-hub"),
    communicationsSourcesJson: path.join(home, "communications-sources.json"),
    communicationsRulesJson: path.join(home, "communications-rules.json"),
    communicationsPreviewsJson: path.join(home, "communications-previews.json"),
    communicationsDraftsJson: path.join(home, "communications-drafts.json"),
    communicationsOutboxJson: path.join(home, "communications-outbox.json"),
    // Wave 5 review (M2): one line per metered model call (0600, guarded).
    usageLedgerJsonl: path.join(home, "usage-ledger.jsonl"),
    // Wave 5 re-review (M2-bis): the ledger's HMAC'd checkpoint (0600, guarded).
    usageCheckpointJson: path.join(home, "usage-checkpoint.json"),
    // Wave 6: services.json (guarded; S3: written only by the Services editor, through serverWrite).
    servicesJson: path.join(home, "services.json"),
    // S5: paired devices (server/devices.ts): keyed digests of each phone's
    // own token, never the token. 0600, server-written, read-denied to agents.
    devicesJson: path.join(home, "devices.json"),
    // S7: the setup wizard (server/setup.ts). 0600, server-written, agent-protected.
    setupJson: path.join(home, "setup.json"),
  };
}

/**
 * The port to listen on (round S1, B1): the VAULT_STUDIO_PORT environment
 * variable when it is set and non-empty, else config `port` (default 5480).
 * The env value must be a whole number 1-65535; anything else throws so a typo
 * in a service unit fails the start loudly instead of binding somewhere else.
 * The bind HOST is not affected (it stays config.bindHost, 127.0.0.1 by
 * default). The value is resolved at startup and is never written back to
 * config.json.
 */
export function resolvePort(config: Pick<Config, "port">, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.VAULT_STUDIO_PORT?.trim();
  if (raw === undefined || raw === "") return config.port;
  const port = /^[0-9]{1,5}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`VAULT_STUDIO_PORT must be a whole port number from 1 to 65535 (got "${raw}").`);
  }
  return port;
}

/** Default location of the repo's example config (repo root, one level up). */
function defaultExamplePath(): string {
  // server/config.ts -> repo root is one directory up.
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "config.example.json");
}

/** Read + JSON-parse a file, returning {} if it is missing. */
function readJsonIfPresent(file: string): Record<string, unknown> {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch (err) {
    // ENOENT is expected (no example / no user config); rethrow anything else.
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
}

export interface LoadOptions {
  env?: NodeJS.ProcessEnv;
  /** Override the data home (tests pass a temp dir). */
  home?: string;
  /** Override the example-config path (tests may skip it). */
  examplePath?: string;
}

/**
 * Load config: example defaults <- user config.json, then zod-validate. A
 * shallow merge is sufficient because `providers` is replaced wholesale by the
 * user when present (they own the full provider map), and all other keys are
 * scalars/arrays.
 */
export function loadConfig(opts: LoadOptions = {}): Config {
  const env = opts.env ?? process.env;
  const home = opts.home ?? resolveHome(env);
  const examplePath = opts.examplePath ?? defaultExamplePath();

  const example = readJsonIfPresent(examplePath);
  const user = readJsonIfPresent(studioPaths(home).configJson);

  const merged = dropRetiredClis({ ...example, ...user });
  return ConfigSchema.parse(merged);
}

/**
 * A config saved before an agent CLI was retired (the Gemini CLI, replaced by
 * the Antigravity CLI on 2026-12-05) may still name it. Its `type: "cli"`
 * provider entries and its cliTools entry are dropped BEFORE validation, so an
 * old config.json keeps loading instead of failing on an unknown CLI id. When
 * the default provider was one of the dropped entries it moves to the first
 * provider that is left (the Antigravity CLI first, when it is there), and the
 * default model is cleared because it belonged to the old provider. Nothing is
 * written here: the next ordinary save persists the cleaned config. Returns
 * the same object when nothing was retired.
 */
export function dropRetiredClis(raw: Record<string, unknown>): Record<string, unknown> {
  const retired = new Set<string>(RETIRED_CLI_IDS);
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  // Anything that is not a plain object is left for the schema to refuse.
  if (!isObj(raw)) return raw;
  let out = raw;
  if (isObj(raw.providers)) {
    const kept: Record<string, unknown> = {};
    const dropped: string[] = [];
    for (const [name, p] of Object.entries(raw.providers)) {
      if (isObj(p) && p.type === "cli" && typeof p.cli === "string" && retired.has(p.cli)) dropped.push(name);
      else kept[name] = p;
    }
    if (dropped.length > 0) {
      out = { ...out, providers: kept };
      if (typeof raw.defaultProvider === "string" && dropped.includes(raw.defaultProvider)) {
        const names = Object.keys(kept);
        const next = names.find((n) => isObj(kept[n]) && (kept[n] as Record<string, unknown>).cli === "antigravity") ?? names[0];
        // Nothing left to move to: the retired name goes too, so the schema
        // default applies and first-run setup asks for an AI tool.
        const { defaultModel: _oldModel, defaultProvider: _oldDefault, ...rest } = out;
        out = next ? { ...rest, defaultProvider: next } : rest;
      }
    }
  }
  if (isObj(raw.cliTools) && Object.keys(raw.cliTools).some((k) => retired.has(k))) {
    out = { ...out, cliTools: Object.fromEntries(Object.entries(raw.cliTools).filter(([k]) => !retired.has(k))) };
  }
  return out;
}

/**
 * Validate and atomically write a Config to config.json. The value is zod-parsed
 * first (so an invalid config is rejected before anything touches disk), then
 * written to a uniquely-named temp file and renamed over the target — a reader
 * never sees a half-written file, and two concurrent writers cannot collide on
 * the temp name. Returns the parsed/normalised config that was persisted.
 *
 * Secrets (provider apiKeys) are NEVER written here; they live in secrets.json
 * (see server/secrets.ts). Callers strip apiKey from provider entries before
 * calling this.
 */
export function writeConfigAtomic(file: string, config: Config): Config {
  const validated = ConfigSchema.parse(config);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(validated, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return validated;
}
