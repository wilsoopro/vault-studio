/**
 * server/inbox-setup.ts — the Inbox's Set up tab: makes the notes vault and schedules the Daily
 * brief, one click per step.
 *
 *   GET  /api/inbox-setup           where each step stands (InboxSetupView)
 *   POST /api/inbox-setup/:action   one step's action -> SetupActionResult (bodies: shared/inbox-setup.ts)
 *
 * The steps:
 *  1. vault     a small notes vault in Studio's first workspace folder: Vault/ with Daily/, Digests/,
 *               a README and today's note. Nothing that exists is overwritten.
 *  2. schedule  the Daily brief job runs on the days and at the time you pick, on an API provider.
 *
 * The brief's sources (mail, calendar, chat messages) are not set up here: you add their MCP
 * servers in Settings -> MCP and choose the tools by hand in Settings -> Home.
 *
 * Security decisions:
 *  - Every action is a person's click, audited fail-closed (no audit line, nothing done), and only
 *    from this computer (desktop-apps.ts notFromThisComputer): a paired phone can read the list but
 *    start nothing. One action runs at a time.
 *  - Settings are saved through the same validation as Settings -> Home (deps.saveHome), including
 *    the vault containment rule.
 *  - The brief is scheduled on an API provider (Bedrock first), never a personal CLI sign-in.
 *  - Errors are redacted with the live secret list and capped.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Request, Response, Router } from "express";
import { parseCron } from "../shared/cron.js";
import {
  SETUP_STEP_IDS,
  SetupActionBodies,
  SetupActionSchema,
  type InboxSetupView,
  type SetupAction,
  type SetupActionResult,
  type SetupStep,
} from "../shared/inbox-setup.js";
import { AutomationJobSchema, type AutomationJob, type Config } from "../shared/types.js";
import type { AuditFn } from "./approval/audit.js";
import { AUTOMATION_TEMPLATES } from "./automations/api.js";
import { notFromThisComputer } from "./desktop-apps.js";
import { todayInZone } from "./notes.js";
import { redactString, secretList, type SecretSource } from "./redact.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

export const SUGGESTED_TIME = "06:00";
export const VAULT_FOLDER = "Vault";
const ERROR_MAX = 400;
// The Daily brief sends mail text to the AI, so it runs only on an AI service
// with a key, never on an AI tool's own sign-in.
const BRIEF_NEEDS_KEY = "The Daily brief needs an AI service with a key, such as AWS Bedrock.";

/** A cron line for `time` (HH:MM) on ISO weekdays (1 = Monday ... 7 = Sunday). */
export function cronFor(time: string, isoDays: readonly number[]): string {
  const [h = 0, m = 0] = time.split(":").map(Number);
  const days = [...new Set(isoDays.map((d) => d % 7))].sort((a, b) => a - b);
  const contiguous = days.length > 2 && days.every((d, i) => i === 0 || d === (days[i - 1] ?? -2) + 1);
  const field = days.length === 7 ? "*" : contiguous ? `${days[0]}-${days[days.length - 1]}` : days.join(",");
  return `${m} ${h} * * ${field}`;
}

/** A "M H * * D" line back to a time and ISO weekdays; undefined for any other shape. */
export function scheduleOfCron(expr: string): { time: string; days: number[] } | undefined {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || f[2] !== "*" || f[3] !== "*" || !/^\d{1,2}$/.test(f[0] ?? "") || !/^\d{1,2}$/.test(f[1] ?? "")) return undefined;
  const m = Number(f[0]);
  const h = Number(f[1]);
  if (m > 59 || h > 23) return undefined;
  const cronDays = new Set<number>();
  if (f[4] === "*") for (let d = 0; d < 7; d++) cronDays.add(d);
  else {
    for (const part of (f[4] ?? "").split(",")) {
      const r = /^(\d)(?:-(\d))?$/.exec(part);
      if (!r) return undefined;
      const a = Number(r[1]);
      const b = r[2] === undefined ? a : Number(r[2]);
      if (a > 7 || b > 7 || b < a) return undefined;
      for (let d = a; d <= b; d++) cronDays.add(d % 7);
    }
  }
  const days = [...cronDays].map((d) => (d === 0 ? 7 : d)).sort((a, b) => a - b);
  return { time: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`, days };
}

/** "weekdays", "every day", or "Mon, Wed, Fri". */
export function daysText(days: readonly number[]): string {
  const set = [...new Set(days)].sort((a, b) => a - b);
  if (set.join(",") === "1,2,3,4,5") return "weekdays";
  if (set.length === 7) return "every day";
  return set.map((d) => ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][d] ?? "").join(", ");
}

/** The provider the brief should run on: Bedrock first, else the default when it is an API account. */
export function briefProvider(config: Pick<Config, "providers" | "defaultProvider">): { id: string | undefined; isApi: boolean } {
  const def = config.providers[config.defaultProvider];
  if (def?.type === "bedrock") return { id: config.defaultProvider, isApi: true };
  const bedrock = Object.entries(config.providers).find(([, p]) => p.type === "bedrock");
  if (bedrock) return { id: bedrock[0], isApi: true };
  if (def && def.type !== "cli" && def.type !== "mock") return { id: config.defaultProvider, isApi: true };
  return { id: def ? config.defaultProvider : undefined, isApi: false };
}

export function isApiProvider(config: Pick<Config, "providers">, id: string | undefined): boolean {
  const t = id ? config.providers[id]?.type : undefined;
  return t !== undefined && t !== "cli" && t !== "mock";
}

/* ---------------------------------- vault ---------------------------------- */

const VAULT_README = `# Vault

Vault Studio keeps your notes here.

- \`Daily/\`: one note per day (\`YYYY-MM-DD.md\`). Home shows today's, and Quick capture adds lines under "Quick Capture".
- \`Digests/\`: the files the digest automations write.

It is an ordinary folder of Markdown files: open it in any editor, or in Obsidian as a vault.
`;

export function dailyNoteText(date: string): string {
  return `# ${date}\n\n## Agenda\n\n## Tasks\n\n## Quick Capture\n\n## Notes\n`;
}

/** Make the vault's folders and starter files. Never overwrites; a link in the way is refused. Returns what it made. */
export function scaffoldVault(root: string, today: string): string[] {
  const made: string[] = [];
  const dir = (rel: string): void => {
    const p = path.join(root, rel);
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(p);
    } catch {
      st = undefined;
    }
    if (st?.isSymbolicLink()) throw new Error(`${p} is a link; the vault must be an ordinary folder`);
    if (st && !st.isDirectory()) throw new Error(`${p} exists and is not a folder`);
    if (!st) {
      fs.mkdirSync(p, { recursive: true });
      made.push(rel === "" ? `${path.basename(root)}/` : `${rel}/`);
    }
  };
  const file = (rel: string, text: string): void => {
    try {
      fs.writeFileSync(path.join(root, rel), text, { encoding: "utf8", flag: "wx" });
      made.push(rel.replace(/\\/g, "/"));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  };
  dir("");
  dir("Daily");
  dir("Digests");
  file("README.md", VAULT_README);
  file(path.join("Daily", `${today}.md`), dailyNoteText(today));
  return made;
}

/* ---------------------------------- module --------------------------------- */

export interface InboxSetupDeps {
  /** The live config (read on every request). */
  config: Config;
  /** Save Home settings through the same validation as Settings -> Home. */
  saveHome(patch: Record<string, unknown>): { ok: true } | { ok: false; error: string };
  automations: { listJobs(): AutomationJob[]; putJob(job: AutomationJob): void; invalidate(id: string): void };
  /** The kill switch: scheduled runs are paused while it is on. */
  paused(): boolean;
  audit: AuditFn;
  secrets: SecretSource;
  log?: (m: string) => void;
  now?: () => Date;
}

export class SetupError extends Error {
  constructor(
    message: string,
    readonly status = 422,
  ) {
    super(message);
  }
}

export function createInboxSetup(deps: InboxSetupDeps) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((m: string) => console.warn(m));
  const cfg = (): Config => deps.config;
  const redact = (s: string): string => redactString(s, { secrets: secretList(deps.secrets) });
  const short = (s: string): string => redact(s.replace(/\s+/g, " ").trim()).slice(0, ERROR_MAX);
  let busy = false;

  /** The Daily brief job: an enabled one, else the most recently changed one. */
  function briefJob(): AutomationJob | undefined {
    const jobs = deps.automations.listJobs().filter((j) => j.kind === "morning-brief");
    return jobs.find((j) => j.enabled) ?? [...jobs].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }

  /* ---------------------------------- steps ---------------------------------- */

  function vaultStep(): SetupStep {
    const base = { id: "vault" as const, title: "Notes vault" };
    const v = cfg().vault;
    const isDir = (p: string): boolean => {
      try {
        return fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    };
    if (v?.root && isDir(v.root)) {
      return { ...base, state: "done", detail: "Daily notes and digests are saved in your vault.", facts: [v.root, `Daily notes: ${v.dailyDir ? `${v.dailyDir}/` : "the vault folder"}`] };
    }
    const root = cfg().workspaceRoots[0];
    if (!root) return { ...base, state: "blocked", detail: `Add a folder in ${SP.folders} first. The vault goes inside it.`, facts: [] };
    const target = path.join(path.resolve(root), VAULT_FOLDER);
    return {
      ...base,
      state: v?.root ? "error" : "todo",
      detail: v?.root ? `Your vault folder ${v.root} is missing. Studio can make a new one at ${target}.` : `Makes a small notes folder at ${target}, with Daily and Digests folders and today's note. Nothing outside it is touched.`,
      facts: [],
      action: { id: "create-vault", label: "Create my vault" },
    };
  }

  function scheduleStep(): SetupStep {
    const base = { id: "schedule" as const, title: "Daily brief schedule" };
    const job = briefJob();
    const prov = job?.provider ?? briefProvider(cfg()).id;
    const api = isApiProvider(cfg(), prov);
    const sched = job?.schedule.kind === "cron" ? scheduleOfCron(job.schedule.expr) : undefined;
    const facts = [job ? `Job: ${job.name}` : "No Daily brief job yet: Studio adds one", prov ? `Provider: ${prov}${api ? "" : " (an AI tool sign-in, no key)"}` : "Provider: none"];
    if (job?.enabled && !api) {
      return { ...base, state: "error", detail: `The brief runs on ${prov ?? "no provider"}, an AI tool sign-in. ${BRIEF_NEEDS_KEY}`, facts, action: { id: "schedule", label: "Save" } };
    }
    if (job?.enabled && deps.paused()) {
      return { ...base, state: "blocked", detail: "The brief is on, but the kill switch is on, so scheduled runs are paused. Turn it off in Work -> Command Centre.", facts, action: { id: "schedule", label: "Save" } };
    }
    if (job?.enabled) {
      const when = sched ? `${daysText(sched.days)} at ${sched.time}` : job.schedule.kind === "every" ? `every ${job.schedule.minutes} minutes` : `on "${job.schedule.kind === "cron" ? job.schedule.expr : ""}"`;
      return { ...base, state: "done", detail: `Runs ${when}. If Studio was closed then, it runs when you next open it.`, facts, action: { id: "schedule", label: "Save" } };
    }
    if (!briefProvider(cfg()).isApi) {
      return { ...base, state: "blocked", detail: `${BRIEF_NEEDS_KEY} Set one in ${SP.ai}.`, facts };
    }
    return { ...base, state: "todo", detail: "Runs the Daily brief on the days and at the time below.", facts, action: { id: "schedule", label: "Turn on" } };
  }

  function view(fromThisComputer: boolean): InboxSetupView {
    const steps = [vaultStep(), scheduleStep()];
    const c = cfg();
    const job = briefJob();
    const sched = job?.schedule.kind === "cron" ? scheduleOfCron(job.schedule.expr) : undefined;
    const prov = job?.provider ?? briefProvider(c).id;
    return {
      steps,
      done: steps.filter((s) => s.state === "done").length,
      total: SETUP_STEP_IDS.length,
      fromThisComputer,
      schedule: {
        time: job?.enabled && sched ? sched.time : SUGGESTED_TIME,
        days: job?.enabled && sched ? sched.days : c.schedule.workDays.length > 0 ? [...c.schedule.workDays] : [1, 2, 3, 4, 5],
        enabled: Boolean(job?.enabled),
        ...(prov ? { provider: prov } : {}),
        providerIsApi: isApiProvider(c, prov),
        paused: deps.paused(),
      },
      ...(c.vault?.root ? { vault: { root: c.vault.root, ...(c.vault.dailyDir ? { dailyDir: c.vault.dailyDir } : {}) } } : {}),
    };
  }

  /* --------------------------------- actions --------------------------------- */

  function save(patch: Record<string, unknown>): void {
    const r = deps.saveHome(patch);
    if (!r.ok) throw new SetupError(`the setting was refused: ${r.error}`, 400);
  }

  function createVault(): string {
    const rootDir = cfg().workspaceRoots[0];
    if (!rootDir) throw new SetupError(`add a folder in ${SP.folders} first`);
    let ws: string;
    try {
      ws = fs.realpathSync(rootDir);
    } catch {
      throw new SetupError(`the workspace folder ${rootDir} does not exist`);
    }
    const vault = path.join(ws, VAULT_FOLDER);
    let made: string[];
    try {
      made = scaffoldVault(vault, todayInZone(now(), cfg().timezone));
    } catch (err) {
      throw new SetupError(short((err as Error).message));
    }
    save({ vault: { root: vault, dailyDir: "Daily" } });
    return made.length > 0 ? `Your vault is at ${vault} (made ${made.join(", ")}).` : `Your vault is at ${vault}; everything was already there.`;
  }

  function schedule(time: string, days: number[]): string {
    const prov = briefProvider(cfg());
    if (!prov.isApi || !prov.id) throw new SetupError(`${BRIEF_NEEDS_KEY} Set one in ${SP.ai}.`);
    const expr = cronFor(time, days);
    try {
      parseCron(expr);
    } catch (err) {
      throw new SetupError(short((err as Error).message), 400);
    }
    const existing = briefJob();
    const t = now().getTime();
    let job: AutomationJob;
    if (existing) {
      job = AutomationJobSchema.parse({ ...existing, schedule: { kind: "cron", expr }, approvalMode: "trust-reads", provider: prov.id, enabled: true, updatedAt: t });
    } else {
      const tpl = AUTOMATION_TEMPLATES.find((x) => x.kind === "morning-brief");
      if (!tpl) throw new SetupError("the Daily brief template is not available on this server", 500);
      job = AutomationJobSchema.parse({ id: crypto.randomUUID(), name: tpl.name, kind: tpl.kind, prompt: "", schedule: { kind: "cron", expr }, approvalMode: "trust-reads", provider: prov.id, enabled: true, createdAt: t, updatedAt: t });
    }
    deps.automations.putJob(job);
    deps.automations.invalidate(job.id);
    return `The Daily brief runs ${daysText(days)} at ${time} on ${prov.id}.`;
  }

  async function perform(action: SetupAction, body: unknown): Promise<string> {
    switch (action) {
      case "create-vault":
        SetupActionBodies["create-vault"].parse(body);
        return createVault();
      case "schedule": {
        const b = SetupActionBodies.schedule.parse(body);
        return schedule(b.time, b.days);
      }
    }
  }

  function registerApiRoutes(api: Router): void {
    api.get("/inbox-setup", (req: Request, res: Response) => {
      res.json(view(notFromThisComputer(req, res.locals["auth"]) === undefined));
    });

    api.post("/inbox-setup/:action", async (req: Request, res: Response) => {
      const a = SetupActionSchema.safeParse(req.params["action"]);
      if (!a.success) {
        res.status(404).json({ error: "unknown setup action" });
        return;
      }
      const why = notFromThisComputer(req, res.locals["auth"]);
      if (why) {
        log(`[inbox-setup] refused ${a.data}: ${why}`);
        res.status(403).json({ notFromThisComputer: true, error: `Inbox set up works only from Studio on the computer that runs it. This request was refused because ${why}.` });
        return;
      }
      const body: unknown = req.body ?? {};
      const parsed = SetupActionBodies[a.data].safeParse(body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues.map((i) => i.message).join("; ") });
        return;
      }
      if (busy) {
        res.status(409).json({ error: "another set up step is still running" });
        return;
      }
      try {
        const args = a.data === "schedule" ? { action: a.data, ...(parsed.data as object) } : { action: a.data };
        deps.audit({ ts: Date.now(), tool: "inbox-setup", args, mode: "human", reason: `human: ${a.data} pressed in Inbox set up` });
      } catch (err) {
        res.status(500).json({ error: `the audit log could not be written, so nothing was done (${(err as Error).message})` });
        return;
      }
      busy = true;
      try {
        const message = await perform(a.data, parsed.data);
        log(`[inbox-setup] ${a.data}: ${message}`);
        const result: SetupActionResult = { ok: true, message, view: view(true) };
        res.json(result);
      } catch (err) {
        const status = err instanceof SetupError ? err.status : 500;
        const message = err instanceof SetupError ? err.message : short((err as Error).message);
        log(`[inbox-setup] ${a.data} failed: ${message}`);
        const result: SetupActionResult = { ok: false, message, view: view(true) };
        res.status(status).json({ error: message, ...result });
      } finally {
        busy = false;
      }
    });
  }

  return { registerApiRoutes, view };
}
