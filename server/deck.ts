/**
 * server/deck.ts — the Command Deck gaps (wave 4, #7): preset chips, the runs
 * ledger, the per-session artifacts panel and session export to the vault.
 *
 *   GET  /api/presets?agent=                 chips from <home>/presets.json (global + that agent's)
 *   GET  /api/runs?session=&limit=           the runs ledger, newest first
 *   POST /api/runs/prune                     {keep?, olderThanDays?} -> {removed, kept}
 *   GET  /api/sessions/:id/artifacts         files this session's tools wrote
 *   GET  /api/sessions/:id/artifacts/file?path=   one of them (text, 1 MiB cap)
 *   POST /api/sessions/:id/export            {path?, overwrite?} -> markdown inside vault.root
 *
 * Security decisions:
 *  - presets.json is user-edited and in DATA_HOME_FILES (agent file tools may
 *    never write it; a build that changes it is stopped). A chip only fills
 *    the composer: the user still presses Send, and the turn goes through the
 *    normal approval rules.
 *  - The ledger stores a 200-character, redacted prompt preview (never the
 *    whole message) and the paths the run's file tools reported writing. It
 *    is 0600, size-capped, and not writable by agent tools (sandbox
 *    protected). Prune never removes a run that is still going.
 *  - The artifacts panel opens ONLY a path this session's ledger recorded,
 *    and only when its realpath is still inside a workspace root and outside
 *    the data home, a regular file, at most 1 MiB. A request cannot name an
 *    arbitrary file.
 *  - Export writes markdown ONLY inside vault.root (which itself must sit
 *    inside workspaceRoots). The target must end in .md; the nearest existing
 *    folder's realpath must be inside the realpath of vault.root (a symlink
 *    out is refused); the data home is refused even when it is inside the
 *    vault; an existing file is never replaced without `overwrite: true`
 *    (exclusive create), and an overwrite renames a temp file over the target
 *    (it replaces a symlink rather than writing through it). The transcript
 *    is redacted with the live secret list before it is written.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import { DeckPresetSchema, type Config, type DeckPreset, type RunRecord, type SessionArtifact, type SessionRecord } from "../shared/types.js";
import { isWithin, realpathOrUndefined } from "./fs-guard.js";
import { todayInZone, vaultRootProblem } from "./notes.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

const MAX_PRESETS_BYTES = 128 * 1024;
const MAX_PRESETS = 50;
const PROMPT_PREVIEW = 200;
/** The ledger is compacted to this many runs (newest kept) once it grows past twice that many lines. */
const LEDGER_MAX_RUNS = 2000;
const MAX_ARTIFACT_BYTES = 1024 * 1024;
const EXPORT_DIR = "Sessions";
const MAX_TOOL_RESULT_IN_EXPORT = 4000;

/* ------------------------------- presets -------------------------------- */

/** Read presets.json. Bad entries are dropped and described in `problems`. Never throws. */
export function readPresets(file: string): { presets: DeckPreset[]; problems: string[] } {
  let raw: string;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile()) return { presets: [], problems: ["presets.json is not a regular file"] };
    if (st.size > MAX_PRESETS_BYTES) return { presets: [], problems: ["presets.json is larger than 128 KB"] };
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { presets: [], problems: [] };
    return { presets: [], problems: [`presets.json could not be read: ${(err as Error).message}`] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { presets: [], problems: [`presets.json is not valid JSON: ${(err as Error).message}`] };
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { presets?: unknown })?.presets) ? (parsed as { presets: unknown[] }).presets : null;
  if (!list) return { presets: [], problems: ["presets.json must be an array of presets"] };
  const presets: DeckPreset[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  list.slice(0, MAX_PRESETS).forEach((item, i) => {
    const p = DeckPresetSchema.safeParse(item);
    if (!p.success) {
      problems.push(`entry ${i + 1}: ${p.error.issues.map((x) => `${x.path.join(".") || "entry"} ${x.message}`).join("; ")}`);
      return;
    }
    if (seen.has(p.data.id)) {
      problems.push(`entry ${i + 1}: duplicate id "${p.data.id}"`);
      return;
    }
    seen.add(p.data.id);
    presets.push(p.data);
  });
  return { presets, problems };
}

/* ------------------------------ runs ledger ----------------------------- */

/**
 * The runs ledger: <home>/runs.jsonl, one full RunRecord per line; a later
 * line for the same id replaces the earlier one (start, then finish). Kept
 * small by compaction. Writes are synchronous and 0600.
 */
export class RunLedger {
  /** Lines in the file (-1 = not counted yet). */
  private lines = -1;
  // Explicit fields (not TS parameter properties) so the file loads under a strip-only type loader.
  private readonly file: string;
  private readonly secrets: SecretSource;
  private readonly now: () => number;

  constructor(file: string, secrets: SecretSource, now: () => number = () => Date.now()) {
    this.file = file;
    this.secrets = secrets;
    this.now = now;
  }

  private readAll(): RunRecord[] {
    let raw = "";
    try {
      raw = fs.readFileSync(this.file, "utf8");
    } catch {
      this.lines = 0;
      return [];
    }
    const byId = new Map<string, RunRecord>();
    let count = 0;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      count++;
      try {
        const r = JSON.parse(line) as RunRecord;
        if (typeof r.id !== "string" || typeof r.session !== "string") continue;
        // A Map keeps first-insertion order, so a finish line keeps the run at its START position.
        const prev = byId.get(r.id);
        byId.set(r.id, prev ? { ...prev, ...r } : r);
      } catch {
        /* a torn line from a crash: skipped */
      }
    }
    this.lines = count;
    return [...byId.values()];
  }

  private append(r: RunRecord): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (this.lines < 0) this.readAll();
    fs.appendFileSync(this.file, JSON.stringify(r) + "\n", { encoding: "utf8", mode: 0o600 });
    this.lines++;
    // Compact once the file holds twice the cap: one line per run, newest LEDGER_MAX_RUNS kept.
    if (this.lines > LEDGER_MAX_RUNS * 2) this.rewrite(this.readAll().slice(-LEDGER_MAX_RUNS));
  }

  private rewrite(runs: RunRecord[]): void {
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, runs.map((r) => JSON.stringify(r)).join("\n") + (runs.length ? "\n" : ""), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
    this.lines = runs.length;
  }

  start(input: { session: string; agent: string; provider: string; model: string; prompt: string }): RunRecord {
    const rec: RunRecord = {
      id: crypto.randomUUID(),
      session: input.session,
      agent: input.agent,
      provider: input.provider,
      model: input.model,
      prompt: redactString(input.prompt.slice(0, PROMPT_PREVIEW), { secrets: secretList(this.secrets) }),
      status: "running",
      startedAt: this.now(),
      artifacts: [],
    };
    this.append(rec);
    return rec;
  }

  finish(rec: RunRecord, outcome: { status: Exclude<RunRecord["status"], "running">; error?: string; artifacts: string[] }): void {
    this.append({
      ...rec,
      status: outcome.status,
      finishedAt: this.now(),
      artifacts: [...new Set(outcome.artifacts)],
      ...(outcome.error ? { error: redactString(outcome.error, { secrets: secretList(this.secrets) }).slice(0, 500) } : {}),
    });
  }

  /** Newest first. */
  list(filter: { session?: string; limit?: number } = {}): RunRecord[] {
    const all = this.readAll().reverse();
    const rows = filter.session ? all.filter((r) => r.session === filter.session) : all;
    return rows.slice(0, filter.limit ?? 200);
  }

  /** Remove FINISHED runs beyond the newest `keep`, and/or older than `olderThanDays`. Running runs stay. */
  prune(opts: { keep?: number; olderThanDays?: number }): { removed: number; kept: number } {
    const all = this.readAll();
    const finishedNewestFirst = all.filter((r) => r.status !== "running").reverse();
    const drop = new Set<string>();
    if (opts.keep !== undefined) for (const r of finishedNewestFirst.slice(opts.keep)) drop.add(r.id);
    if (opts.olderThanDays !== undefined) {
      const cutoff = this.now() - opts.olderThanDays * 86_400_000;
      for (const r of finishedNewestFirst) if (r.startedAt <= cutoff) drop.add(r.id);
    }
    const kept = all.filter((r) => !drop.has(r.id));
    if (drop.size > 0) this.rewrite(kept);
    return { removed: drop.size, kept: kept.length };
  }
}

/* -------------------------------- export -------------------------------- */

/** A filename-safe slug of a session title. */
function slug(title: string): string {
  const s = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || "session";
}

/** Render a session as markdown (system turns skipped, long tool output trimmed). */
export function sessionMarkdown(rec: SessionRecord, exportedAt: Date): string {
  const m = rec.meta;
  const out: string[] = [`# ${m.title.replace(/\n/g, " ")}`, ""];
  const facts = [`Exported from Vault Studio on ${exportedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`, `session ${m.id}`];
  if (m.agent) facts.push(`agent ${m.agent}`);
  if (m.provider) facts.push(`${m.provider}${m.model ? ` / ${m.model}` : ""}`);
  out.push(`_${facts.join(" · ")}_`, "");
  for (const t of rec.turns) {
    const msg = t.message;
    const when = new Date(t.ts).toISOString().slice(11, 16);
    if (msg.role === "user") out.push(`## You · ${when}`, "", msg.content, "");
    else if (msg.role === "assistant") {
      if (msg.content.trim()) out.push(`## Assistant · ${when}`, "", msg.content, "");
      for (const c of msg.toolCalls ?? []) out.push(`- tool call: \`${c.name}\``);
      if ((msg.toolCalls ?? []).length > 0) out.push("");
    } else if (msg.role === "tool") {
      const body = msg.content.length > MAX_TOOL_RESULT_IN_EXPORT ? `${msg.content.slice(0, MAX_TOOL_RESULT_IN_EXPORT)}\n[… trimmed]` : msg.content;
      // A fence longer than any backtick run in the output, so tool text cannot close it early.
      const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((s) => s.length));
      const fence = "`".repeat(Math.max(3, longest + 1));
      out.push(`### Tool result${msg.toolName ? `: ${msg.toolName}` : ""}${msg.isError ? " (error)" : ""}`, "", `${fence}text`, body, fence, "");
    } else if (msg.role === "error") out.push(`> **Error:** ${msg.content.replace(/\n/g, " ")}`, "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

export type ExportTarget = { ok: true; abs: string; rel: string } | { ok: false; status: 400; error: string };

/**
 * Where an export may go. `wanted` is absolute or relative to vault.root
 * (default `Sessions/<date>-<slug>-<id8>.md`). See the header for the rules.
 */
export function resolveExportTarget(opts: { config: Config; dataHome: string; wanted?: string; defaultName: string }): ExportTarget {
  const { config } = opts;
  if (!config.vault) return { ok: false, status: 400, error: `vault.root is not set (${SP.notes}), so there is nowhere to export to` };
  const problem = vaultRootProblem(config.vault, config.workspaceRoots);
  if (problem) return { ok: false, status: 400, error: problem };
  const root = path.resolve(config.vault.root);
  const realRoot = realpathOrUndefined(root);
  if (!realRoot) return { ok: false, status: 400, error: "vault.root does not exist" };
  const wanted = opts.wanted ?? path.join(EXPORT_DIR, opts.defaultName);
  if (wanted.includes("\0")) return { ok: false, status: 400, error: "the path must not contain a NUL byte" };
  if (!/\.md$/i.test(wanted)) return { ok: false, status: 400, error: "an export must be a .md file" };
  const abs = path.resolve(root, wanted);
  // Lexical containment first (catches ../ and absolute paths elsewhere) ...
  if (!isWithin(abs, root) || abs === root) return { ok: false, status: 400, error: "the export path must be inside vault.root" };
  // ... then the realpath of the nearest folder that exists (catches a symlinked folder that leads out).
  let probe = path.dirname(abs);
  while (!realpathOrUndefined(probe) && probe !== root && isWithin(probe, root)) probe = path.dirname(probe);
  const realProbe = realpathOrUndefined(probe);
  if (!realProbe || !isWithin(realProbe, realRoot)) return { ok: false, status: 400, error: "the export path resolves outside vault.root" };
  const inRoots = config.workspaceRoots.some((w) => {
    const ws = path.resolve(w);
    return isWithin(realProbe, realpathOrUndefined(ws) ?? ws);
  });
  if (!inRoots) return { ok: false, status: 400, error: "the export path must be inside one of workspaceRoots" };
  const home = realpathOrUndefined(opts.dataHome) ?? path.resolve(opts.dataHome);
  if (isWithin(realProbe, home) || isWithin(abs, path.resolve(opts.dataHome))) return { ok: false, status: 400, error: "an export may not be written into the Vault Studio data home" };
  return { ok: true, abs, rel: path.relative(root, abs).split(path.sep).join("/") };
}

/* -------------------------------- routes -------------------------------- */

export interface CreateDeckDeps {
  config: Config;
  presetsFile: string;
  runsFile: string;
  dataHome: string;
  sessions: { load: (id: string) => SessionRecord };
  secrets: SecretSource;
  log?: (msg: string) => void;
}

export function createDeck(deps: CreateDeckDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const ledger = new RunLedger(deps.runsFile, deps.secrets);

  const sessionExists = (id: string): SessionRecord | undefined => {
    try {
      return deps.sessions.load(id);
    } catch {
      return undefined;
    }
  };

  /** The artifacts this session's runs recorded, newest write first, one row per path. */
  function artifactsOf(session: string): SessionArtifact[] {
    const seen = new Map<string, SessionArtifact>();
    for (const r of ledger.list({ session, limit: 10_000 })) {
      for (const p of r.artifacts) {
        if (seen.has(p)) continue;
        let exists = false;
        let bytes = 0;
        try {
          const st = fs.lstatSync(p);
          exists = st.isFile();
          bytes = exists ? st.size : 0;
        } catch {
          /* removed since */
        }
        seen.set(p, { path: p, exists, bytes, runId: r.id, at: r.finishedAt ?? r.startedAt });
      }
    }
    return [...seen.values()];
  }

  function registerApiRoutes(api: Router): void {
    api.get("/presets", (req, res) => {
      const agent = typeof req.query["agent"] === "string" ? req.query["agent"] : undefined;
      const { presets, problems } = readPresets(deps.presetsFile);
      res.json({ presets: agent === undefined ? presets : presets.filter((p) => !p.agent || p.agent === agent), problems });
    });

    api.get("/runs", (req, res) => {
      const session = typeof req.query["session"] === "string" ? req.query["session"] : undefined;
      const limit = Math.max(1, Math.min(1000, Number(req.query["limit"]) || 200));
      res.json({ runs: ledger.list({ ...(session ? { session } : {}), limit }) });
    });

    api.post("/runs/prune", (req, res) => {
      const b = (req.body ?? {}) as { keep?: unknown; olderThanDays?: unknown };
      const keep = b.keep === undefined ? undefined : Number(b.keep);
      const days = b.olderThanDays === undefined ? undefined : Number(b.olderThanDays);
      if (keep === undefined && days === undefined) {
        res.status(400).json({ error: "give keep (runs to keep) and/or olderThanDays" });
        return;
      }
      if ((keep !== undefined && (!Number.isInteger(keep) || keep < 0)) || (days !== undefined && (!Number.isFinite(days) || days < 0))) {
        res.status(400).json({ error: "keep must be a whole number >= 0 and olderThanDays a number >= 0" });
        return;
      }
      const r = ledger.prune({ ...(keep !== undefined ? { keep } : {}), ...(days !== undefined ? { olderThanDays: days } : {}) });
      log(`[deck] runs ledger pruned: ${r.removed} removed, ${r.kept} kept.`);
      res.json(r);
    });

    api.get("/sessions/:id/artifacts", (req, res) => {
      if (!sessionExists(req.params.id)) {
        res.status(404).json({ error: "unknown session" });
        return;
      }
      res.json({ artifacts: artifactsOf(req.params.id) });
    });

    api.get("/sessions/:id/artifacts/file", (req, res) => {
      const wanted = typeof req.query["path"] === "string" ? req.query["path"] : "";
      if (!sessionExists(req.params.id) || !wanted) {
        res.status(404).json({ error: "not found" });
        return;
      }
      // Only a path this session's ledger recorded; then the same containment as a file tool.
      const art = artifactsOf(req.params.id).find((a) => a.path === wanted);
      const real = art ? realpathOrUndefined(art.path) : undefined;
      const roots = deps.config.workspaceRoots.map((w) => realpathOrUndefined(path.resolve(w)) ?? path.resolve(w));
      const home = realpathOrUndefined(deps.dataHome) ?? path.resolve(deps.dataHome);
      if (!real || !roots.some((r) => isWithin(real, r)) || isWithin(real, home)) {
        res.status(404).json({ error: "not an artifact of this session" });
        return;
      }
      const st = fs.statSync(real);
      if (!st.isFile()) {
        res.status(404).json({ error: "not a file" });
        return;
      }
      const fd = fs.openSync(real, "r");
      try {
        const n = Math.min(st.size, MAX_ARTIFACT_BYTES);
        const buf = Buffer.alloc(n);
        fs.readSync(fd, buf, 0, n, 0);
        res.json({ path: art!.path, bytes: st.size, truncated: st.size > MAX_ARTIFACT_BYTES, content: buf.toString("utf8") });
      } finally {
        fs.closeSync(fd);
      }
    });

    api.post("/sessions/:id/export", (req, res) => {
      const rec = sessionExists(req.params.id);
      if (!rec) {
        res.status(404).json({ error: "unknown session" });
        return;
      }
      const b = (req.body ?? {}) as { path?: unknown; overwrite?: unknown };
      if (b.path !== undefined && (typeof b.path !== "string" || b.path.length === 0 || b.path.length > 1024)) {
        res.status(400).json({ error: "path must be a non-empty string" });
        return;
      }
      const date = todayInZone(new Date(rec.meta.createdAt), deps.config.timezone);
      const target = resolveExportTarget({
        config: deps.config,
        dataHome: deps.dataHome,
        ...(typeof b.path === "string" ? { wanted: b.path } : {}),
        defaultName: `${date}-${slug(rec.meta.title)}-${rec.meta.id.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}.md`,
      });
      if (!target.ok) {
        res.status(target.status).json({ error: target.error });
        return;
      }
      const markdown = redactString(sessionMarkdown(rec, new Date()), { secrets: secretList(deps.secrets) });
      const overwrite = b.overwrite === true;
      try {
        fs.mkdirSync(path.dirname(target.abs), { recursive: true });
        // Re-check after creating folders: nothing on the way may lead out of the vault.
        const again = resolveExportTarget({ config: deps.config, dataHome: deps.dataHome, wanted: target.abs, defaultName: "" });
        if (!again.ok) {
          res.status(again.status).json({ error: again.error });
          return;
        }
        const existing = (() => {
          try {
            return fs.lstatSync(target.abs);
          } catch {
            return undefined;
          }
        })();
        if (existing && !overwrite) {
          res.status(409).json({ exists: true, file: target.rel, error: `${target.rel} already exists; export again with overwrite to replace it` });
          return;
        }
        if (existing?.isDirectory()) {
          res.status(400).json({ error: `${target.rel} is a folder` });
          return;
        }
        if (overwrite) {
          const tmp = path.join(path.dirname(target.abs), `.${path.basename(target.abs)}.${crypto.randomBytes(6).toString("hex")}.tmp`);
          fs.writeFileSync(tmp, markdown, { encoding: "utf8", flag: "wx" });
          fs.renameSync(tmp, target.abs);
        } else {
          // Exclusive create: never replaces a file (or a symlink) that appeared since the check.
          fs.writeFileSync(target.abs, markdown, { encoding: "utf8", flag: "wx" });
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EEXIST") {
          res.status(409).json({ exists: true, file: target.rel, error: `${target.rel} already exists` });
          return;
        }
        log(`[deck] export of session ${rec.meta.id} failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the export could not be written" });
        return;
      }
      log(`[deck] exported session ${rec.meta.id} to vault ${target.rel}`);
      res.json({ ok: true, file: target.rel, path: target.abs, bytes: Buffer.byteLength(markdown) });
    });
  }

  return { ledger, registerApiRoutes };
}
