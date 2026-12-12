/**
 * server/command-centre.ts — the Command Centre operating picture (wave 4, #6).
 *
 *   GET /api/command-centre/snapshot  -> CommandCentreSnapshot
 *
 * One read-only picture made of domain cards, each with a tone (error =
 * needs action, warn = attention, ok = healthy, idle = nothing to judge), a
 * one-line status, a few metrics and at most a few actions:
 *
 *   today        the daily note (vault.root) and the Morning brief's freshness
 *   build-loop   kill switch, the review queue, running and failed builds, backlog
 *   connectors   Settings > MCP servers: enabled, connected, last error
 *   automations  scheduled jobs: enabled, next fire, last run failed
 *   sync         `git status` of the repos in config.sync.repos
 *   services     Edition 3: <home>/services.json tiles: online / offline / other-OS
 *   jarvis       Edition 3: only when deps.jarvisSummary is supplied (package B)
 *   <plugin>     cards a data-home plugin contributes (commandCentreDomains)
 *
 * It ports the old dashboard's operating-picture idea; any personal cards
 * belong in private data-home plugins. Edition 3 (package C): the services
 * card that waited for the Services feature (#19, wave 6) is here now.
 *
 * Security decisions:
 *  - Nothing here writes. Every card is built from the app's own stores, the
 *    daily-note reader (vault.root inside workspaceRoots, realpath checked)
 *    and, for sync, a guarded read-only `git status` (server/sync-guard.ts,
 *    review MAJOR 1): a repo whose git dir is outside the roots, whose
 *    config names a program (filters, fsmonitor, hooksPath, sshCommand,
 *    textconv, ext:: …) or whose attributes name a filter driver is REFUSED
 *    and shown as an error; status itself never enters submodules, refreshes
 *    no index, reads no system/global config, uses a scrubbed env and a 5 s
 *    timeout. Repos are read in parallel, each in its own try, with a 10 s
 *    cap for the whole card (review m3).
 *  - Only the repos the USER configured are read, and each must resolve
 *    (realpath) inside a workspace root; that is checked on save and again on
 *    every read, because config.json can be hand-edited. A request can never
 *    name a repo.
 *  - Actions only point at things that already exist (a view of this app,
 *    or a saved command id, whose run route applies its own rules). A plugin
 *    card's text is shown as text; a plugin cannot add an action or reuse a
 *    built-in card's id.
 */
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import {
  BUILD_RUNNING_STATES,
  COMMAND_CENTRE_TONES,
  type AutomationJob,
  type AutomationRun,
  type BacklogItem,
  type Build,
  type CommandCentreDomainCard,
  type CommandCentreSnapshot,
  type CommandCentreTone,
  type Config,
  type McpServerPublic,
  type SavedCommandView,
  type ServiceList,
  type ServiceView,
} from "../shared/types.js";
import type { PluginDomains } from "./plugins/api.js";
import { readDailyNote, todayInZone } from "./notes.js";
import { isWithin } from "./fs-guard.js";
import { guardedGitStatus, RepoRefused, realpathSafe, type GitStatusSummary } from "./sync-guard.js";
import { SETTINGS_PATHS as SP } from "../shared/settings-paths.js";

export { parseGitStatus, type GitStatusSummary } from "./sync-guard.js";

/** The built-in card ids; a plugin card may not take one. Edition 3 adds services and jarvis; then the recorder. */
export const BUILT_IN_DOMAINS = ["today", "build-loop", "connectors", "automations", "sync", "services", "jarvis", "recorder"] as const;

/** What the recorder card reads (capture.pipelineView() plus when the sensor last reported). */
export interface RecorderCardSummary {
  enabled: boolean;
  events: number;
  /** Sensors installed (a userscript download or the desktop sensor). */
  sensors: number;
  /** Newest stored event (ms), or null. */
  newestTs: number | null;
  /**
   * When a sensor last delivered events (ms), or null when none ever has.
   * Imported events do not count, so a recorder living on an old import reads
   * as quiet. Absent (older callers) = judge by `newestTs`, as before.
   */
  lastReceivedAt?: number | null;
  candidates: { title: string; minutesPerDay: number; status: string }[];
}

const RECORDER_QUIET_MS = 24 * 60 * 60_000;

/** "4 Dec 2026": a day as people read it, for the card's text. */
function dayLabel(ts: number): string {
  return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/**
 * The workflow recorder card: off, waiting for a sensor, quiet, collecting,
 * or "N patterns found" with the biggest one named. It always offers the way
 * in (the recorder view), so the feature is reachable from the hub.
 */
export function recorderCard(r: RecorderCardSummary, now: number): CommandCentreDomainCard {
  const fresh = r.candidates.filter((c) => c.status === "new").sort((a, b) => b.minutesPerDay - a.minutesPerDay);
  const queued = r.candidates.filter((c) => c.status === "queued").length;
  const live = r.candidates.filter((c) => c.status === "live").length;
  const card: CommandCentreDomainCard = {
    id: "recorder",
    label: "Workflow recorder",
    tone: "idle",
    status: "Off",
    detail: "Turn it on to see which clicks and page hops you repeat every day. It keeps route patterns and timings on this machine, never page content or what you type.",
    source: "Workflow capture + CI Engine",
    metrics: [],
    actions: [{ kind: "view", target: "ci-engine", label: r.enabled ? "Open recorder" : "Set up recorder" }],
  };
  if (!r.enabled) return card;
  card.metrics = [
    { label: "events kept", value: r.events },
    { label: "new patterns", value: fresh.length },
    { label: "in backlog", value: queued },
    { label: "live", value: live },
  ];
  if (r.sensors === 0 && r.events === 0) {
    card.tone = "warn";
    card.status = "On, but no sensor is installed";
    card.detail = "Install the browser sensor (one click in Userscripts) so the recorder has something to read.";
    card.actions.push({ kind: "view", target: "userscripts", label: "Install sensor" });
    return card;
  }
  if (r.events === 0) {
    card.tone = "warn";
    card.status = "On, no events received yet";
    card.detail = "The sensor is installed but nothing has arrived. Browse a site it is allowed on, then look again.";
    return card;
  }
  const quiet = r.newestTs !== null && now - r.newestTs > RECORDER_QUIET_MS;
  // A feed that stopped is said first, even with patterns waiting: those
  // patterns then come from old or imported data and will age out.
  if (r.lastReceivedAt !== undefined && (r.lastReceivedAt === null || now - r.lastReceivedAt > RECORDER_QUIET_MS)) {
    card.tone = "warn";
    card.status = r.lastReceivedAt === null ? "No sensor has sent anything yet" : `Nothing received since ${dayLabel(r.lastReceivedAt)}`;
    const waiting = fresh.length > 0 ? ` The ${plural(fresh.length, "pattern")} waiting come from older or imported events.` : "";
    card.detail = `Install the sensor in the browser you work in (CI Engine, Install in your browser), then choose Turn on on any site.${waiting}`;
    return card;
  }
  if (fresh.length > 0) {
    const top = fresh[0]!;
    card.tone = "warn";
    card.status = `${plural(fresh.length, "pattern")} to review`;
    card.detail = `Biggest: ${top.title.slice(0, 160)} (about ${top.minutesPerDay} min a day). Add it to the backlog to have it built, or dismiss it.`;
  } else if (quiet) {
    card.tone = "warn";
    card.status = "Nothing received in the last day";
    card.detail = "The sensor has gone quiet. Check it is still enabled in your userscript manager.";
  } else {
    card.tone = "ok";
    card.status = "Recording";
    card.detail = "Nothing repeats often enough to suggest yet. Patterns show up after a few days of normal use.";
  }
  return card;
}

/** Edition 3: how many tiles the services card names. */
const SERVICES_CARD_TOP = 5;

/**
 * Edition 3: what the optional jarvis slot accepts (package B's
 * cardSummary()). Every field is optional and read defensively, so a
 * summary of a slightly different shape still renders as text.
 */
export interface JarvisCardSummary {
  tone?: string;
  status?: string;
  summary?: string;
  detail?: string;
  metrics?: { label: string; value: string | number }[];
}

/** Edition 3: the services card from a listing (pure; exported for the unit test). */
export function servicesCard(services: readonly ServiceView[], hostPlatform: string, error?: string): CommandCentreDomainCard {
  const valid = services.filter((s) => !s.problem);
  const online = valid.filter((s) => s.online);
  const otherOs = valid.filter((s) => !s.online && s.platformBlocked);
  const offline = valid.filter((s) => !s.online && !s.platformBlocked);
  const invalid = services.length - valid.length;
  const card: CommandCentreDomainCard = {
    id: "services",
    label: "Services",
    tone: "ok",
    status: "",
    detail: "",
    source: "services.json",
    metrics: [
      { label: "online", value: online.length },
      { label: "offline", value: offline.length },
      { label: hostPlatform === "win32" ? "other OS" : "Windows only", value: otherOs.length },
    ],
    actions: [{ kind: "view", target: "services", label: "Open Services" }],
  };
  // Online first, then the ones that can start here, then the other-OS ones.
  const line = (s: ServiceView, state: string) => `${s.label}${s.port ? ` :${s.port}` : ""} ${state}`;
  const top = [...online.map((s) => line(s, "online")), ...offline.map((s) => line(s, "offline")), ...otherOs.map((s) => line(s, hostPlatform === "win32" ? "other OS" : "Windows only"))].slice(0, SERVICES_CARD_TOP);
  card.detail = top.join("; ");
  if (error || invalid > 0) {
    card.tone = "warn";
    card.status = error ? "services.json could not be read" : `${plural(invalid, "entry is", "entries are")} invalid`;
    card.detail = (error ?? card.detail).slice(0, 400);
  } else if (services.length === 0) {
    card.tone = "idle";
    card.status = "No services listed";
    card.detail = "List local apps in Services (saved in services.json) to see them here.";
  } else {
    card.status = `${online.length} of ${services.length} online`;
    // ok only when every service that can run here is online; warn when one
    // of those is down; idle (neutral) when nothing listed can run on this OS.
    card.tone = offline.length > 0 ? "warn" : online.length > 0 ? "ok" : "idle";
  }
  return card;
}

/** Edition 3: the jarvis card from package B's summary, or an error card when it throws. */
function jarvisCard(summary: JarvisCardSummary | undefined, failure?: string): CommandCentreDomainCard {
  const tone = summary?.tone === "info" ? "idle" : (COMMAND_CENTRE_TONES as readonly string[]).includes(summary?.tone ?? "") ? (summary!.tone as CommandCentreTone) : "idle";
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const metrics = Array.isArray(summary?.metrics)
    ? summary!.metrics.filter((m) => m && typeof m.label === "string" && (typeof m.value === "string" || typeof m.value === "number")).slice(0, 4).map((m) => ({ label: m.label.slice(0, 40), value: m.value }))
    : [];
  return {
    id: "jarvis",
    label: "Voice commands",
    tone: failure ? "error" : tone,
    status: failure ? "The Voice commands summary failed" : text(summary?.status ?? summary?.summary, 200) || "No status",
    detail: failure ? failure.slice(0, 300) : text(summary?.detail, 400),
    source: "Voice commands",
    metrics: failure ? [] : metrics,
    actions: [{ kind: "view", target: "jarvis", label: "Open Voice commands" }],
  };
}

/** Review m3: the whole Sync card gets at most this long; slower repos show as timed out. */
const SYNC_TOTAL_MS = 10_000;

/** Count cards by tone (the four summary tiles plus idle). */
export function summariseDomains(domains: readonly { tone: CommandCentreTone }[]): CommandCentreSnapshot["summary"] {
  const n = (t: CommandCentreTone) => domains.filter((d) => d.tone === t).length;
  return { errors: n("error"), attention: n("warn"), healthy: n("ok"), idle: n("idle"), domains: domains.length };
}

/**
 * Why `repos` is not acceptable for these workspace roots, or null. Uses
 * realpath when the folder exists (a symlink cannot smuggle a repo out); a
 * not-yet-created folder is checked lexically and shows as an error card.
 */
export function syncReposProblem(repos: readonly string[], workspaceRoots: readonly string[]): string | null {
  for (const r of repos) {
    const abs = path.resolve(r);
    // Review m3: an unreadable path (EACCES) is judged lexically, never a throw (a 500).
    const real = realpathSafe(abs) ?? abs;
    const inside = workspaceRoots.some((w) => {
      const ws = path.resolve(w);
      return isWithin(real, realpathSafe(ws) ?? ws);
    });
    if (!inside) return `sync.repos: ${r} must be inside one of workspaceRoots (${workspaceRoots.join(", ")})`;
  }
  return null;
}

/** One repo's line on the Sync card. Never throws. */
type RepoResult = { name: string; error: string } | { name: string; status: GitStatusSummary };

async function readRepo(r: string, workspaceRoots: readonly string[]): Promise<RepoResult> {
  const name = path.basename(path.resolve(r));
  try {
    // Re-checked on every read: config.json may have been hand-edited since the save.
    if (syncReposProblem([r], workspaceRoots)) return { name, error: "outside the workspace roots" };
    const real = realpathSafe(path.resolve(r));
    if (!real || !fs.statSync(real).isDirectory()) return { name, error: "folder not found or not readable" };
    const roots = workspaceRoots.map((w) => realpathSafe(path.resolve(w)) ?? path.resolve(w));
    return { name, status: await guardedGitStatus(real, roots) };
  } catch (err) {
    const msg = (err as Error).message.slice(0, 200);
    return { name, error: err instanceof RepoRefused ? `refused: ${msg}` : msg };
  }
}

export interface CommandCentreDeps {
  config: Config;
  builds: { list: () => Build[]; pendingReviewCap: () => number };
  backlog: { list: () => BacklogItem[] };
  mcp: { list: () => McpServerPublic[] };
  automations: { jobs: () => AutomationJob[]; lastRun: (jobId: string) => AutomationRun | undefined; nextRun: (jobId: string) => number | undefined };
  briefs: { dates: () => string[] };
  commands: { list: () => SavedCommandView[] };
  plugins: () => Promise<PluginDomains[]>;
  /** Edition 3: the Services listing (probed); omitted = no services card. */
  services?: { list: () => Promise<ServiceList> };
  /** Edition 3: package B's jarvis.cardSummary(); omitted (the default) = no jarvis card. */
  jarvisSummary?: () => JarvisCardSummary | Promise<JarvisCardSummary>;
  /** The workflow recorder's numbers; omitted (the default) = no recorder card. */
  recorderSummary?: () => RecorderCardSummary;
  log?: (msg: string) => void;
  now?: () => number;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function createCommandCentre(deps: CommandCentreDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => Date.now());

  /** A saved-command action, only when an entry with that id exists and can run here. */
  function commandAction(id: string, label: string): CommandCentreDomainCard["actions"] {
    const c = deps.commands.list().find((x) => x.id === id);
    return c && !c.problem && !c.platformBlocked ? [{ kind: "command", target: id, label }] : [];
  }

  function today(): CommandCentreDomainCard {
    const cfg = deps.config;
    const date = todayInZone(new Date(now()), cfg.timezone);
    const briefConfigured = Boolean(cfg.brief?.mail || cfg.brief?.file);
    const briefToday = deps.briefs.dates().includes(date);
    const card: CommandCentreDomainCard = {
      id: "today",
      label: "Today",
      tone: "idle",
      status: "",
      detail: "",
      source: "Daily note + Morning brief",
      metrics: [],
      actions: [{ kind: "view", target: "home", label: "Open Home" }],
    };
    let noteSections = 0;
    let noteState: "unset" | "missing" | "ok" | "problem" = "unset";
    let problem = "";
    if (cfg.vault) {
      const r = readDailyNote({ vault: cfg.vault, workspaceRoots: cfg.workspaceRoots, date });
      if (r.ok) {
        noteState = "ok";
        noteSections = r.sections.filter((s) => s.level > 0).length;
      } else if (r.reason === "no-note") noteState = "missing";
      else {
        noteState = "problem";
        problem = r.error;
      }
    }
    card.metrics = [
      { label: "agenda sections", value: noteSections },
      { label: "brief today", value: briefToday ? "yes" : "no" },
    ];
    if (briefConfigured || briefToday) card.actions.push({ kind: "view", target: "brief", label: "Open brief" });
    if (noteState === "problem") {
      card.tone = "error";
      card.status = "Notes vault unreadable";
      card.detail = problem;
    } else if (noteState === "unset" && !briefConfigured) {
      card.status = "Not set up";
      card.detail = `Set a notes vault (${SP.notes}) to see today's note here, and add the Morning brief automation for a mail catch-up.`;
    } else if (noteState === "missing" || (briefConfigured && !briefToday)) {
      card.tone = "warn";
      card.status = noteState === "missing" ? "No note for today yet" : "Brief missing";
      card.detail = [noteState === "missing" ? `No daily note for ${date}.` : "", briefConfigured && !briefToday ? "The Morning brief has not run today." : ""].filter(Boolean).join(" ");
    } else {
      card.tone = "ok";
      card.status = briefConfigured ? "Note and brief ready" : "Today's note is ready";
      card.detail = `${plural(noteSections, "section")} in today's note.`;
    }
    return card;
  }

  function buildLoop(): CommandCentreDomainCard {
    const builds = deps.builds.list();
    const ready = builds.filter((b) => b.status === "ready").length;
    const running = builds.filter((b) => BUILD_RUNNING_STATES.includes(b.status)).length;
    const queued = builds.filter((b) => b.status === "queued").length;
    const dayAgo = now() - 86_400_000;
    const failedToday = builds.filter((b) => b.status === "failed" && Date.parse(b.updatedAt) >= dayAgo).length;
    const backlogQueued = deps.backlog.list().filter((i) => i.status === "queued").length;
    const cap = deps.builds.pendingReviewCap();
    const pending = ready + running + queued;
    const card: CommandCentreDomainCard = {
      id: "build-loop",
      label: "Build Loop",
      tone: "ok",
      status: "",
      detail: "",
      source: "Builds + backlog",
      metrics: [
        { label: "review", value: `${pending}/${cap}` },
        { label: "ready", value: ready },
        { label: "running", value: running },
        { label: "backlog", value: backlogQueued },
      ],
      actions: [
        { kind: "view", target: "pipeline", label: "Open pipeline" },
        { kind: "view", target: "builds", label: "Open builds" },
      ],
    };
    if (deps.config.killSwitch) {
      card.tone = "error";
      card.status = "Paused by the kill switch";
      card.detail = "No automation, self-build or new build runs until you resume (below).";
    } else if (pending >= cap) {
      card.tone = "error";
      card.status = `Review queue full: ${pending} of ${cap}`;
      card.detail = "Nothing new is built while this many builds wait. Accept or reject the ready ones.";
    } else if (ready > 0 || failedToday > 0) {
      card.tone = "warn";
      card.status = ready > 0 ? `${plural(ready, "build")} waiting for review` : `${plural(failedToday, "build")} failed today`;
      card.detail = [ready > 0 ? "A build stops at ready until you accept or reject it." : "", failedToday > 0 ? `${plural(failedToday, "build")} failed in the last 24 hours.` : ""].filter(Boolean).join(" ");
    } else if (running > 0) {
      card.status = `${plural(running, "build")} running`;
      card.detail = "A build is in progress.";
    } else if (builds.length === 0 && backlogQueued === 0) {
      card.tone = "idle";
      card.status = "Nothing queued";
      card.detail = "Queue a build below, or add backlog items for the self-build job.";
    } else {
      card.status = "Nothing waiting on you";
      card.detail = `${plural(backlogQueued, "backlog item")} queued.`;
    }
    return card;
  }

  function connectors(): CommandCentreDomainCard {
    const servers = deps.mcp.list();
    const enabled = servers.filter((s) => s.enabled);
    const connected = enabled.filter((s) => s.status.connected);
    const broken = enabled.filter((s) => !s.status.connected);
    const tools = connected.reduce((a, s) => a + s.status.tools.length, 0);
    const card: CommandCentreDomainCard = {
      id: "connectors",
      label: "Data Connectors",
      tone: "ok",
      status: "",
      detail: "",
      source: "Settings › MCP",
      metrics: [
        { label: "servers", value: servers.length },
        { label: "connected", value: `${connected.length}/${enabled.length}` },
        { label: "tools", value: tools },
      ],
      actions: [{ kind: "view", target: "settings", label: "Open settings" }],
    };
    if (enabled.length === 0) {
      card.tone = "idle";
      card.status = servers.length === 0 ? "No connectors" : "All connectors off";
      card.detail = "Add an MCP server (mail, calendar, chat) in Settings › MCP to feed the brief and agents.";
    } else if (broken.length > 0) {
      card.tone = connected.length === 0 ? "error" : "warn";
      card.status = `${plural(broken.length, "connector")} not connected`;
      card.detail = broken.map((s) => `${s.name}: ${s.status.error ?? "not connected"}`).join("; ").slice(0, 400);
    } else {
      card.status = `${plural(connected.length, "connector")} connected`;
      card.detail = `${plural(tools, "tool")} available to agents that allow them.`;
    }
    return card;
  }

  function automations(): CommandCentreDomainCard {
    const jobs = deps.automations.jobs();
    const enabled = jobs.filter((j) => j.enabled);
    const failed = enabled.filter((j) => {
      const r = deps.automations.lastRun(j.id);
      return r?.status === "error" || r?.status === "denied-tools";
    });
    const nexts = enabled.map((j) => deps.automations.nextRun(j.id)).filter((n): n is number => typeof n === "number");
    const next = nexts.length > 0 ? Math.min(...nexts) : undefined;
    const card: CommandCentreDomainCard = {
      id: "automations",
      label: "Automations",
      tone: "ok",
      status: "",
      detail: "",
      source: "Scheduler",
      metrics: [
        { label: "jobs", value: jobs.length },
        { label: "enabled", value: enabled.length },
        { label: "last run failed", value: failed.length },
      ],
      actions: [],
    };
    if (deps.config.killSwitch && enabled.length > 0) {
      card.tone = "warn";
      card.status = "Paused by the kill switch";
      card.detail = `${plural(enabled.length, "enabled job")} will not fire until you resume.`;
    } else if (enabled.length === 0) {
      card.tone = "idle";
      card.status = jobs.length === 0 ? "No scheduled jobs" : "Every job is disabled";
      card.detail = "Jobs are created disabled; enable one in Automations when it is ready.";
    } else if (failed.length > 0) {
      card.tone = "warn";
      card.status = `${plural(failed.length, "job")} failed last time`;
      card.detail = failed.map((j) => j.name).join(", ").slice(0, 400);
    } else {
      card.status = `${plural(enabled.length, "job")} scheduled`;
      card.detail = next ? `Next fire ${new Date(next).toISOString().replace("T", " ").slice(0, 16)} UTC.` : "No future fire is scheduled.";
    }
    return card;
  }

  async function sync(): Promise<CommandCentreDomainCard> {
    const repos = deps.config.sync.repos;
    const card: CommandCentreDomainCard = {
      id: "sync",
      label: "Sync",
      tone: "ok",
      status: "",
      detail: "",
      source: "git status",
      metrics: [],
      actions: [...commandAction("sync", "Run sync")],
    };
    if (repos.length === 0) {
      card.tone = "idle";
      card.status = "No repos configured";
      card.detail = "List git checkouts in config sync.repos to see whether they have unsaved or unpushed work.";
      card.metrics = [
        { label: "repos", value: 0 },
        { label: "dirty", value: 0 },
      ];
      return card;
    }
    let dirty = 0;
    let ahead = 0;
    let behind = 0;
    const errors: string[] = [];
    const notes: string[] = [];
    // Review m3: every repo in parallel, each in its own try (readRepo never
    // throws), and the whole card capped: a repo still running at the cap is
    // reported as timed out rather than holding the snapshot.
    const results: (RepoResult | undefined)[] = repos.map(() => undefined);
    let cap: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(repos.map(async (r, i) => {
        results[i] = await readRepo(r, deps.config.workspaceRoots);
      })),
      new Promise<void>((resolve) => {
        cap = setTimeout(resolve, SYNC_TOTAL_MS);
        cap.unref?.();
      }),
    ]);
    if (cap) clearTimeout(cap);
    results.forEach((res, i) => {
      if (!res) {
        errors.push(`${path.basename(path.resolve(repos[i]!))}: timed out`);
        return;
      }
      if ("error" in res) {
        errors.push(`${res.name}: ${res.error}`);
        return;
      }
      const s = res.status;
      dirty += s.dirty;
      ahead += s.ahead;
      behind += s.behind;
      const parts = [s.dirty > 0 ? `${s.dirty} changed` : "", s.ahead > 0 ? `${s.ahead} to push` : "", s.behind > 0 ? `${s.behind} to pull` : ""].filter(Boolean);
      notes.push(`${res.name} (${s.branch}): ${parts.length > 0 ? parts.join(", ") : "clean"}`);
    });
    card.metrics = [
      { label: "repos", value: repos.length },
      { label: "dirty", value: dirty },
      { label: "ahead", value: ahead },
      { label: "behind", value: behind },
    ];
    card.detail = [...errors, ...notes].join("; ").slice(0, 500);
    if (errors.length > 0) {
      card.tone = "error";
      card.status = `${plural(errors.length, "repo")} could not be read`;
    } else if (dirty > 0 || ahead > 0 || behind > 0) {
      card.tone = "warn";
      card.status = [dirty > 0 ? `${dirty} unsaved` : "", ahead > 0 ? `${ahead} unpushed` : "", behind > 0 ? `${behind} behind` : ""].filter(Boolean).join(", ");
    } else {
      card.status = `${plural(repos.length, "repo")} in sync`;
    }
    return card;
  }

  /** Plugin cards: built-in ids and repeats are dropped (and logged); `info` shows as idle. */
  async function pluginCards(): Promise<CommandCentreDomainCard[]> {
    const taken = new Set<string>(BUILT_IN_DOMAINS);
    const out: CommandCentreDomainCard[] = [];
    for (const p of await deps.plugins()) {
      if (p.error) {
        const id = `plugin-${p.pluginId}`.slice(0, 64);
        if (taken.has(id)) continue;
        taken.add(id);
        out.push({ id, label: p.pluginId, tone: "error", status: "The plugin's cards failed", detail: p.error.slice(0, 300), source: `plugin ${p.pluginId}`, metrics: [], actions: [{ kind: "view", target: "panels", label: "Open panels" }] });
        continue;
      }
      for (const d of p.domains) {
        if (taken.has(d.id)) {
          log(`[vault-studio] plugin ${p.pluginId}: command centre card "${d.id}" reuses a built-in or earlier card id; dropped`);
          continue;
        }
        taken.add(d.id);
        out.push({
          id: d.id,
          label: d.title,
          tone: d.tone === "info" ? "idle" : d.tone,
          status: d.summary,
          detail: "",
          source: `plugin ${p.pluginId}`,
          metrics: [],
          actions: [],
        });
      }
    }
    return out;
  }

  /**
   * Edition 3: the services card (never throws: a failed listing is a warn
   * card). Left out while services.json is empty and readable, so a fresh
   * install's Command Centre stays inside package F's card budget.
   */
  async function services(): Promise<CommandCentreDomainCard[]> {
    if (!deps.services) return [];
    try {
      const r = await deps.services.list();
      if (r.services.length === 0 && !r.error) return [];
      return [servicesCard(r.services, r.hostPlatform, r.error)];
    } catch (err) {
      return [servicesCard([], process.platform, (err as Error).message)];
    }
  }

  /** Edition 3: the jarvis slot, only when package B's summary is wired. */
  async function jarvis(): Promise<CommandCentreDomainCard[]> {
    if (!deps.jarvisSummary) return [];
    try {
      return [jarvisCard(await deps.jarvisSummary())];
    } catch (err) {
      log(`[command-centre] jarvis summary failed: ${(err as Error).message}`);
      return [jarvisCard(undefined, (err as Error).message)];
    }
  }

  /** The recorder slot (never throws: a failed read is a warn card that still opens the view). */
  function recorder(): CommandCentreDomainCard[] {
    if (!deps.recorderSummary) return [];
    try {
      return [recorderCard(deps.recorderSummary(), now())];
    } catch (err) {
      log(`[command-centre] recorder summary failed: ${(err as Error).message}`);
      return [{ id: "recorder", label: "Workflow recorder", tone: "warn", status: "The recorder could not be read", detail: (err as Error).message.slice(0, 300), source: "Workflow capture + CI Engine", metrics: [], actions: [{ kind: "view", target: "ci-engine", label: "Open recorder" }] }];
    }
  }

  async function snapshot(): Promise<CommandCentreSnapshot> {
    // Edition 3: the slow reads (git status, the 127.0.0.1 probes) run side by side.
    const [syncCard, serviceCards, jarvisCards, plugins] = await Promise.all([sync(), services(), jarvis(), pluginCards()]);
    const domains: CommandCentreDomainCard[] = [today(), buildLoop(), connectors(), automations(), syncCard, ...serviceCards, ...jarvisCards, ...recorder(), ...plugins];
    return { generatedAt: now(), summary: summariseDomains(domains), domains };
  }

  function registerApiRoutes(api: Router): void {
    api.get("/command-centre/snapshot", async (_req, res) => {
      try {
        res.json(await snapshot());
      } catch (err) {
        log(`[command-centre] snapshot failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the operating picture could not be built" });
      }
    });
  }

  return { snapshot, registerApiRoutes };
}
