/**
 * server/calendar-hub/api.ts — the Calendar Hub (design phases 1-4): one
 * local event store fed READ-ONLY by several sources, shown in five layers.
 *
 *   GET    /calendar-hub?from=YYYY-MM-DD&days=N   the agenda view (HubView)
 *   POST   /calendar-hub/sync {sourceId?}         read one source, or every enabled one
 *   POST   /calendar-hub/sources {kind,label,layer,url?|calendar?|file?|patterns?}   add a source (201)
 *   PATCH  /calendar-hub/sources/:id {label?,layer?,enabled?,url?}
 *   DELETE /calendar-hub/sources/:id              also clears its secret ref and store file
 *   PUT    /calendar-hub/layers {hidden}          which layers the page hides
 *   PUT    /calendar-hub/rules {rules}            importance / reminder / draft rules (D9)
 *   GET    /calendar-hub/reminders?since=MS       fired and upcoming reminders
 *   PUT    /calendar-hub/notify {desktop?,browser?,slack?}
 *   POST   /calendar-hub/notify/test              one test notification on the channels that are on
 *   GET    /calendar-hub/drafts                   the drafts Studio wrote (newest event first)
 *   GET    /calendar-hub/drafts/:id               one draft's markdown and its file (relative to vault.root)
 *   POST   /calendar-hub/drafts {eventId,template?}   write (or return) the draft for an event
 *   POST   /calendar-hub/drafts/:id/regenerate    re-render it (refused when the file was edited)
 *   POST   /calendar-hub/drafts/:id/prep-brief    click-only: the Calendar's meeting brief, appended
 *   POST   /calendar-hub/drafts/:id/send {text?}  202: an approval card; nothing is sent yet
 *   GET    /calendar-hub/sends                    the send cards waiting for a human
 *
 * Drafts (D14, server/calendar-hub/drafts.ts): deterministic templates
 * written as marked markdown into <vault.root>/<drafts.folder>. tick()
 * prepares the drafts of events with a rule-chosen template within
 * drafts.aheadDays (not under the kill switch), and the first reminder of
 * such an event prepares it too (the fired reminder carries the draftId).
 * Preparing a draft calls no tool and no model.
 *
 * Sending a draft — security decisions (the Daily brief's POST /brief/send
 * + awaitSend pattern):
 *  - never automatically: POST …/send only registers a pending card and
 *    waits on the shared ApprovalWaiter (POST /api/approvals/:id). The
 *    approval engine is never asked for an auto-approval, so no mode, YOLO
 *    grant or session grant can skip the card;
 *  - deliver() calls the send tool exactly once, and only when that card is
 *    still pending AND the decision is exactly approve / approve-session
 *    AND it came from a human (auto === false); anything else is refused
 *    and logged. The card is consumed by the first decision;
 *  - the tool and channel come from config (brief.slack), never from the
 *    draft or calendar text; an approver's edit may change the text only;
 *    the denylist runs before the card and again on the final arguments;
 *  - under the kill switch no card is created and a waiting card does not
 *    send.
 *
 * Reminders (D6-D8): tick() runs every 60 s while Studio runs (start/stop,
 * the brief keeper's pattern). Under the kill switch it does nothing.
 * Otherwise it re-reads the sources every syncMinutes, then delivers the due
 * reminders: the ledger entry is written FIRST, then the desktop
 * notification, the optional Slack self-DM (only ever brief.digest.channel,
 * through the Daily brief's postToSelfDm), then a nudge on
 * CALENDAR_HUB_STREAM for the browser notifier. POST /sync runs the same
 * delivery after reading (not under the kill switch).
 *
 * Every route sits on the token-gated /api router (same auth as every
 * other route); nothing here opens a listener.
 *
 * Security decisions:
 *  - sync is one-way INTO Studio (D19). An MCP source is read only through
 *    the Calendar's readRange, which re-checks the read allowlist against the
 *    connected tool, the server's enabled/connected state and the denylist
 *    before anything is called; no write tool is ever called from here;
 *  - an ICS address is a credential (D12): it is kept ONLY in secrets.json
 *    as secret://calendar-hub/ics/<id>; config.json holds the ref; the API
 *    shows the host only; logs and errors never contain it (the shared
 *    redactor also scrubs every ref value);
 *  - calendar text is untrusted: the ICS reader and the MCP reply parser
 *    single-line, clean and cap it, keep no attendee names, and keep a join
 *    link only through safeJoinUrl;
 *  - the People roster is read inside vault.root under the vault rules
 *    (vaultRootProblem, realpath checks, no symlink followed); a row without
 *    consent is dropped before its name is read, and only day and month are
 *    kept (people.ts);
 *  - `calendarHub` is changed only here (D13), persisted with
 *    persistConfigPatch; POST /api/config keeps the value in force;
 *  - logging: ids and counts only, never event text or addresses.
 */
import crypto from "node:crypto";
import path from "node:path";
import type { Router } from "express";
import { z } from "zod/v3";
import {
  leadFireAt,
  type FiredReminder,
  type HubChannelResult,
  type HubDraft,
  type HubDraftDetail,
  type HubPendingSend,
  type HubEvent,
  type HubEventView,
  type HubNotifyTestResult,
  type HubPlannedReminder,
  type HubRemindersView,
  type HubSourceStatus,
  type HubSyncResult,
  type HubView,
} from "../../shared/calendar-hub.js";
import {
  CALENDAR_HUB_STREAM,
  CalendarConfigSchema,
  CalendarHubConfigSchema,
  HUB_DRAFT_TEMPLATES,
  HUB_ICS_REF_PREFIX,
  HUB_LAYERS,
  HubLayerSchema,
  HubRhythmPatternSchema,
  HubRuleSchema,
  type ApprovalDecision,
  type CalendarConfig,
  type CalendarEvent,
  type CalendarHubConfig,
  type Config,
  type HubDraftTemplate,
  type HubEventKind,
  type HubLayer,
  type HubRule,
  type HubSource,
  type SseEvent,
  type ToolCall,
} from "../../shared/types.js";
import { isDenied } from "../approval/denylist.js";
import { SEND_TTL_MS } from "../brief/api.js";
import { singleLine } from "../brief/mail.js";
import { slackText } from "../brief/notify.js";
import { stripMarkdownImages } from "../calendar/api.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";
import { DRAFT_MARKER, DraftIndex, draftContent, draftFileName, draftId, isDraftId, mdText, readDraft, renderTemplate, writeDraft, type DraftRecord, type DraftTarget, type RenderContext } from "./drafts.js";
import { calendarConfigProblem } from "../calendar/api.js";
import { isWithin, lstatOrUndefined, readFileNoFollow, realpathOrUndefined, resolveInside } from "../fs-guard.js";
import { isIsoDate, vaultRootProblem } from "../notes.js";
import { redactString, secretList, type SecretSource } from "../redact.js";
import { readSecretRefs, setSecretRefs } from "../secrets.js";
import { addDays, dayStart, localDate, zoneOf } from "../zone.js";
import { checkIcsUrl, fetchIcs } from "./ics-fetch.js";
import { expandIcs, hubId, parseIcs } from "./ics.js";
import { expandPeople, parseRoster, ROSTER_MAX_BYTES } from "./people.js";
import { expandRhythm } from "./rhythm.js";
import { createDesktopNotifier } from "./notify-desktop.js";
import { dueReminders, eventEndOf, ReminderLedger, type DueReminder } from "./reminders.js";
import { applyRules, normLead, RULES_MAX, rulesProblem } from "./rules.js";
import { HUB_SOURCE_ID_RE, HubStore } from "./store.js";
import { tasksEvents, type TrackerViewLike } from "./tasks.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

/** D15: an MCP source is read 7 days per call, from at most 14 days back to at most 28 days ahead (≤ 6 calls). */
const MCP_CHUNK_DAYS = 7;
const MCP_MAX_PAST_DAYS = 14;
const MCP_MAX_AHEAD_DAYS = 28;
const VIEW_MAX_DAYS = 62;
/** The scheduler's tick, and the first tick after start (once MCP servers have had a moment). */
export const HUB_TICK_MS = 60_000;
export const HUB_FIRST_TICK_MS = 15_000;
/** How far ahead the tick looks for events with reminders (the longest lead is 60 days). */
const REMIND_AHEAD_MS = 62 * 86_400_000;
const REMINDERS_LIST_MAX = 100;
/** At most this many drafts are prepared ahead per tick. */
const PREPARE_MAX_PER_TICK = 20;
const DRAFTS_LIST_MAX = 100;
/** A send's text, as the Daily brief's send. */
const SEND_TEXT_MAX = 4000;
const SEND_TIMEOUT_MS = 60_000;
const PREP_BRIEF_HEADING = "## Prep brief (model)";

/** The Calendar's read pieces the hub uses (server/calendar/api.ts). */
export interface HubCalendarReader {
  readRange(cfg: CalendarConfig, fromDate: string, toDateExclusive: string): Promise<{ ok: true; events: CalendarEvent[]; truncated: boolean } | { ok: false; status: number; error: string }>;
  draftBriefForEvent(ev: CalendarEvent): Promise<unknown>;
}

/** Shows one desktop notification; never throws (used from phase 3). */
export type HubDesktopNotifier = (n: { title: string; body: string }) => Promise<{ ok: boolean; detail: string }>;

export interface CreateCalendarHubDeps {
  config: Config;
  paths: { calendarHubDir: string };
  calendar: HubCalendarReader;
  secretsFile: string;
  secrets: SecretSource;
  /** Write `calendarHub` to config.json (persistConfigPatch). */
  persist: (hub: CalendarHubConfig) => void;
  broadcast: (stream: string, ev: SseEvent) => void;
  /** The connected tool's readOnlyHint, for the save-time allowlist check of an MCP source's own calendar. */
  readHint?: (server: string, tool: string) => boolean | undefined;
  log?: (msg: string) => void;
  now?: () => Date;
  /** Tests and the e2e server only: allow http://127.0.0.1 feeds. */
  icsAllowLoopbackHttp?: boolean;
  fetchImpl?: typeof fetch;
  desktopNotifier?: HubDesktopNotifier;
  /** The Daily brief's tracked list for local date `today` (brief.tracker.view). Unset = no Tasks layer. */
  tasks?: (today: string, now: number) => TrackerViewLike;
  /** The Daily brief's self-DM post (server/brief/api.ts), for the optional Slack reminder. Unset = no Slack channel. */
  brief?: {
    postToSelfDm: (text: string) => Promise<{ at: number; ok: boolean; detail: string }>;
    digestTarget: () => { ok: true } | { ok: false; problem: string };
  };
  /** The Vault Studio data home: drafts are never written into it. Default: the parent of calendarHubDir. */
  dataHome?: string;
  /** The shared human-approval waiter behind POST /api/approvals/:id. Unset = drafts cannot be sent. */
  approvals?: { wait: (id: string) => Promise<ApprovalDecision>; resolve: (id: string, d: ApprovalDecision) => boolean };
  /** Where the approved send runs: brief.slack's tool, after an enabled + connected check. Unset = drafts cannot be sent. */
  sendTools?: {
    registry: Pick<ToolRegistry, "get" | "has">;
    serverState: (id: string) => { managed: boolean; enabled: boolean; connected: boolean };
    toolCtx: ToolContext;
  };
}

/** A send card, with what deliver() needs to run it. */
interface SendCard {
  p: HubPendingSend;
  textArg: string;
  channel: string;
}

const CreateDraftBody = z.object({ eventId: z.string().regex(/^[a-f0-9]{16}$/, "eventId must be a hub event id"), template: z.enum(HUB_DRAFT_TEMPLATES).optional() }).strict();
const SendDraftBody = z.object({ text: z.string().max(SEND_TEXT_MAX).optional() }).strict();

/** The meeting brief's reply (server/calendar/api.ts draftBriefForEvent), checked at run time. */
function briefReply(r: unknown): { ok: true; markdown: string; banners: string[]; provider: string; model: string } | { ok: false; status: number; body: Record<string, unknown> } {
  const o = r as { ok?: unknown; brief?: { markdown?: unknown; banners?: unknown; provider?: unknown; model?: unknown }; status?: unknown; body?: unknown } | undefined;
  if (o?.ok === true && o.brief && typeof o.brief.markdown === "string") {
    return {
      ok: true,
      markdown: o.brief.markdown,
      banners: Array.isArray(o.brief.banners) ? o.brief.banners.filter((b): b is string => typeof b === "string") : [],
      provider: typeof o.brief.provider === "string" ? o.brief.provider : "",
      model: typeof o.brief.model === "string" ? o.brief.model : "",
    };
  }
  if (o?.ok === false && typeof o.status === "number" && o.body && typeof o.body === "object") return { ok: false, status: o.status, body: o.body as Record<string, unknown> };
  return { ok: false, status: 502, body: { error: "the meeting brief is not available in this server" } };
}

/** A rule in PUT /rules: the id is optional (the server names missing ones); leads are checked by rulesProblem. */
const RuleBody = HubRuleSchema.innerType()
  .extend({ id: z.string().max(64).optional(), reminders: z.array(z.string().max(40)).max(20).default([]) })
  .strict();
const RulesBody = z.object({ rules: z.array(RuleBody).max(RULES_MAX + 10) }).strict();
const NotifyBody = z.object({ desktop: z.boolean().optional(), browser: z.boolean().optional(), slack: z.boolean().optional() }).strict();

/** A rhythm pattern in POST /sources: the id is optional (the server numbers missing ones). */
const AddPatternBody = HubRhythmPatternSchema.partial({ id: true });
const AddSourceBody = z
  .object({
    kind: z.enum(["mcp", "ics", "roster", "tasks", "rhythm"]),
    label: z.string().trim().min(1).max(60),
    layer: HubLayerSchema,
    url: z.string().max(4096).optional(),
    calendar: CalendarConfigSchema.optional(),
    file: z.string().max(400).optional(),
    patterns: z.array(AddPatternBody).max(20).optional(),
  })
  .strict();
const PatchSourceBody = z
  .object({
    label: z.string().trim().min(1).max(60).optional(),
    layer: HubLayerSchema.optional(),
    enabled: z.boolean().optional(),
    url: z.string().max(4096).optional(),
  })
  .strict();
const LayersBody = z.object({ hidden: z.array(HubLayerSchema).max(HUB_LAYERS.length) }).strict();
const SyncBody = z.object({ sourceId: z.string().max(64).optional() }).strict();

/** A new source id from its label: a slug plus a short random suffix. */
function newSourceId(label: string, kind: string, taken: Set<string>): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-+$/, "");
  for (;;) {
    const id = `${slug || kind}-${crypto.randomBytes(2).toString("hex")}`;
    if (!taken.has(id)) return id;
  }
}

/** A rule id from its name: a slug, numbered when taken. */
function newRuleId(name: string, taken: Set<string>): string {
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24)
      .replace(/-+$/, "") || "rule";
  if (!taken.has(slug)) return slug;
  for (let n = 2; ; n++) if (!taken.has(`${slug}-${n}`)) return `${slug}-${n}`;
}

function firstIssue(err: z.ZodError): string {
  const i = err.issues[0];
  return i ? `${i.path.join(".") || "body"}: ${i.message}` : "invalid request";
}

export function createCalendarHub(deps: CreateCalendarHubDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => new Date());
  const store = new HubStore(deps.paths.calendarHubDir, log);
  const drafts = new DraftIndex(path.join(deps.paths.calendarHubDir, "drafts.json"), log);
  const dataHome = deps.dataHome ?? path.dirname(path.resolve(deps.paths.calendarHubDir));
  const redact = (s: string): string => redactString(s, { secrets: secretList(deps.secrets) });
  const hub = (): CalendarHubConfig => deps.config.calendarHub;
  const tzOf = (): string => zoneOf(deps.config.timezone);
  const nudge = (what: "updated" | "reminder" | "send"): void => {
    try {
      deps.broadcast(CALENDAR_HUB_STREAM, { type: "calendar-hub", what });
    } catch {
      /* a nudge is cosmetic */
    }
  };

  // One sync at a time, so two clicks never interleave writes to one store file.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  /** Apply and persist a new calendarHub value (D13). */
  function commit(next: CalendarHubConfig): void {
    deps.persist(next);
    deps.config.calendarHub = next;
    nudge("updated");
  }

  function hostOf(src: HubSource, refs: Record<string, string>): string | undefined {
    if (src.kind !== "ics") return undefined;
    const url = refs[src.urlRef];
    if (!url) return undefined;
    const c = checkIcsUrl(url, { allowLoopbackHttp: deps.icsAllowLoopbackHttp === true });
    return "error" in c ? undefined : c.host;
  }

  function statusOf(src: HubSource, refs: Record<string, string>): HubSourceStatus {
    const doc = store.readSource(src.id);
    const s = doc?.sync;
    const host = hostOf(src, refs);
    const cal = src.kind === "mcp" ? (src.calendar ?? deps.config.calendar) : undefined;
    return {
      id: src.id,
      kind: src.kind,
      label: src.label,
      layer: src.layer,
      enabled: src.enabled,
      ...(host ? { host } : {}),
      ...(cal ? { calendar: { server: cal.server, tool: cal.tool } } : {}),
      ...(src.kind === "roster" ? { file: src.file } : {}),
      ...(src.kind === "rhythm" ? { patterns: src.patterns.length } : {}),
      ...(s ? { lastAttemptAt: s.lastAttemptAt, mode: s.mode } : {}),
      ...(s?.lastSuccessAt !== undefined ? { lastSuccessAt: s.lastSuccessAt } : {}),
      added: s?.added ?? 0,
      changed: s?.changed ?? 0,
      removed: s?.removed ?? 0,
      total: doc?.events.length ?? 0,
      ...(s?.error ? { error: s.error } : {}),
      warnings: s?.warnings ?? [],
    };
  }

  /** A Calendar event (MCP reply, already cleaned by events.ts) as a hub event. */
  function fromCalendarEvent(ev: CalendarEvent, src: HubSource, tz: string): HubEvent {
    const id = hubId(src.id, ev.sourceId || ev.id, String(ev.start));
    const base: HubEvent = {
      id,
      sourceId: src.id,
      layer: src.layer,
      kind: src.layer === "site" ? "site" : "event",
      title: ev.title,
      start: ev.start,
      end: ev.end,
      allDay: ev.allDay,
      location: ev.location,
      organizer: ev.organizer,
      attendees: ev.attendees,
      body: ev.body,
      ...(ev.joinUrl ? { joinUrl: ev.joinUrl } : {}),
      ...(ev.canceled ? { canceled: true } : {}),
    };
    if (!ev.allDay) return base;
    const date = localDate(ev.start, tz);
    const endLocal = localDate(ev.end, tz);
    return { ...base, date, endDate: endLocal > date ? endLocal : addDays(date, 1) };
  }

  async function syncMcp(src: Extract<HubSource, { kind: "mcp" }>, at: number): Promise<HubSyncResult> {
    const cfg = src.calendar ?? deps.config.calendar;
    if (!cfg) return fail(src, at, `no calendar MCP is set: pick one in ${SP.calendar}, or give this source its own server and tool`);
    const tz = tzOf();
    const today = localDate(at, tz);
    const w = hub().window;
    let a = addDays(today, -Math.min(w.pastDays, MCP_MAX_PAST_DAYS));
    const end = addDays(today, Math.min(w.futureDays, MCP_MAX_AHEAD_DAYS));
    const read: CalendarEvent[] = [];
    let truncated = false;
    while (a < end) {
      const b = addDays(a, MCP_CHUNK_DAYS) < end ? addDays(a, MCP_CHUNK_DAYS) : end;
      const r = await deps.calendar.readRange(cfg, a, b);
      if (!r.ok) return fail(src, at, r.error);
      read.push(...r.events);
      truncated ||= r.truncated;
      a = b;
    }
    const events = read.map((e) => fromCalendarEvent(e, src, tz));
    const warnings = truncated ? ["a week read returned more events than the calendar keeps per read (calendar.maxEvents); some were dropped"] : [];
    const counts = store.replaceEvents(src.id, "mcp", events, { at, mode: "window", warnings });
    return ok(src, counts);
  }

  async function syncIcs(src: Extract<HubSource, { kind: "ics" }>, at: number): Promise<HubSyncResult> {
    const url = readSecretRefs(deps.secretsFile)[src.urlRef];
    if (!url) return fail(src, at, "the feed address is missing from the secret store: remove this source and add it again");
    const tz = tzOf();
    const today = localDate(at, tz);
    const w = hub().window;
    const prev = store.readSource(src.id);
    const hasCopy = Array.isArray(prev?.components);
    const got = await fetchIcs(url, {
      ...(hasCopy && prev?.sync.etag ? { etag: prev.sync.etag } : {}),
      ...(hasCopy && prev?.sync.lastModified ? { lastModified: prev.sync.lastModified } : {}),
      allowLoopbackHttp: deps.icsAllowLoopbackHttp === true,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    if ("error" in got) return fail(src, at, got.error);
    let components;
    let warnings: string[];
    let etag: string | undefined;
    let lastModified: string | undefined;
    if (got.status === 304) {
      if (!prev?.components) return fail(src, at, "the calendar host answered 304 Not Modified but there is no stored copy; sync again");
      components = prev.components;
      warnings = prev.sync.warnings.filter((x) => !x.startsWith("a repeating event has more than"));
      etag = prev.sync.etag;
      lastModified = prev.sync.lastModified;
    } else {
      const parsed = parseIcs(got.text, { tz });
      if ("error" in parsed) return fail(src, at, parsed.error);
      components = parsed.components;
      warnings = parsed.warnings;
      etag = got.etag;
      lastModified = got.lastModified;
    }
    const from = dayStart(addDays(today, -w.pastDays), tz);
    const to = dayStart(addDays(today, w.futureDays), tz);
    const exp = expandIcs(components, { sourceId: src.id, layer: src.layer, from, to, tz });
    const counts = store.replaceEvents(src.id, "ics", exp.events, {
      at,
      mode: hasCopy ? "conditional" : "full",
      ...(etag ? { etag } : {}),
      ...(lastModified ? { lastModified } : {}),
      warnings: [...new Set([...warnings, ...exp.warnings])],
      components,
      pruneBefore: from,
    });
    return ok(src, counts);
  }

  /** The sync window [from, to) as instants, around today in `tz`. */
  function windowOf(at: number, tz: string): { today: string; from: number; to: number } {
    const today = localDate(at, tz);
    const w = hub().window;
    return { today, from: dayStart(addDays(today, -w.pastDays), tz), to: dayStart(addDays(today, w.futureDays), tz) };
  }

  /**
   * Read the roster file inside vault.root under the vault rules: the root
   * must sit inside workspaceRoots, every folder on the way is resolved
   * through symlinks and must stay inside the real root, the file itself
   * must be a regular file (not a link) and is opened without following one.
   */
  function readRosterFile(rel: string): { text: string } | { error: string } {
    const vault = deps.config.vault;
    if (!vault) return { error: `no vault is set: set vault.root in ${SP.notes}, then put the roster file inside it` };
    const problem = vaultRootProblem(vault, deps.config.workspaceRoots);
    if (problem) return { error: problem };
    const realRoot = realpathOrUndefined(path.resolve(vault.root));
    if (!realRoot) return { error: "the vault folder (vault.root) does not exist" };
    const target = path.resolve(realRoot, rel);
    if (!isWithin(target, realRoot) || target === realRoot) return { error: "the roster file must be inside the vault" };
    const dir = resolveInside(path.dirname(target), realRoot);
    if (dir === "outside") return { error: "the roster file resolves outside the vault" };
    const shown = rel.replace(/\\/g, "/");
    if (dir === "missing") return { error: `no roster file at ${shown} in the vault` };
    const file = path.join(dir, path.basename(target));
    const st = lstatOrUndefined(file);
    if (!st) return { error: `no roster file at ${shown} in the vault` };
    if (st.isSymbolicLink() || !st.isFile()) return { error: `${shown} is not a regular file (links are not followed)` };
    if (st.size > ROSTER_MAX_BYTES) return { error: "the roster file is larger than 1 MiB" };
    const text = readFileNoFollow(file);
    if (text === undefined) return { error: `no roster file at ${shown} in the vault` };
    return { text };
  }

  function syncRoster(src: Extract<HubSource, { kind: "roster" }>, at: number): HubSyncResult {
    const read = readRosterFile(src.file);
    if ("error" in read) return fail(src, at, read.error);
    const parsed = parseRoster(read.text);
    if ("error" in parsed) return fail(src, at, parsed.error);
    const tz = tzOf();
    const w = windowOf(at, tz);
    const events = expandPeople(parsed.people, { sourceId: src.id, layer: src.layer, from: w.from, to: w.to, tz });
    const counts = store.replaceEvents(src.id, "roster", events, { at, mode: "full", warnings: parsed.warnings, pruneBefore: w.from });
    return ok(src, counts);
  }

  function syncTasks(src: Extract<HubSource, { kind: "tasks" }>, at: number): HubSyncResult {
    if (!deps.tasks) return fail(src, at, "the Daily brief's tracked list is not available in this server");
    const tz = tzOf();
    const w = windowOf(at, tz);
    const events = tasksEvents(deps.tasks(w.today, at), w.today, { sourceId: src.id, layer: src.layer, tz }).filter((e) => e.start < w.to);
    const counts = store.replaceEvents(src.id, "tasks", events, { at, mode: "full", pruneBefore: w.from });
    return ok(src, counts);
  }

  function syncRhythm(src: Extract<HubSource, { kind: "rhythm" }>, at: number): HubSyncResult {
    const tz = tzOf();
    const w = windowOf(at, tz);
    const exp = expandRhythm(src.patterns, { sourceId: src.id, layer: src.layer, from: w.from, to: w.to, tz });
    const counts = store.replaceEvents(src.id, "rhythm", exp.events, { at, mode: "full", warnings: exp.warnings, pruneBefore: w.from });
    return ok(src, counts);
  }

  function ok(src: HubSource, c: { added: number; changed: number; removed: number; total: number }): HubSyncResult {
    log(`[calendar-hub] synced ${src.id} (${src.kind}): +${c.added} ~${c.changed} -${c.removed}, ${c.total} stored`);
    return { sourceId: src.id, ok: true, ...c };
  }

  function fail(src: HubSource, at: number, message: string): HubSyncResult {
    const error = redact(message).slice(0, 400);
    try {
      store.recordError(src.id, src.kind, at, error);
    } catch (err) {
      log(`[calendar-hub] could not record the sync error for ${src.id}: ${redact((err as Error).message).slice(0, 200)}`);
    }
    log(`[calendar-hub] sync of ${src.id} (${src.kind}) failed: ${error}`);
    return { sourceId: src.id, ok: false, added: 0, changed: 0, removed: 0, total: store.readSource(src.id)?.events.length ?? 0, error };
  }

  /** Read one source into the store. Never throws. */
  function syncSource(id: string): Promise<HubSyncResult> {
    return serial(async () => {
      const src = hub().sources.find((s) => s.id === id);
      const at = now().getTime();
      if (!src) return { sourceId: id, ok: false, added: 0, changed: 0, removed: 0, total: 0, error: "no such source" };
      if (!src.enabled) return { sourceId: id, ok: false, added: 0, changed: 0, removed: 0, total: store.readSource(id)?.events.length ?? 0, error: "the source is turned off" };
      try {
        if (src.kind === "mcp") return await syncMcp(src, at);
        if (src.kind === "ics") return await syncIcs(src, at);
        if (src.kind === "roster") return syncRoster(src, at);
        if (src.kind === "tasks") return syncTasks(src, at);
        return syncRhythm(src, at);
      } catch (err) {
        return fail(src, at, `the sync failed: ${(err as Error).message}`);
      }
    });
  }

  /** Read every enabled source, one after another. */
  async function syncAll(): Promise<HubSyncResult[]> {
    const out: HubSyncResult[] = [];
    for (const s of hub().sources) if (s.enabled) out.push(await syncSource(s.id));
    return out;
  }

  function quietHoursText(): string {
    const s = deps.config.schedule;
    return `Quiet hours: before ${s.start} and from ${s.end} (${tzOf()}), every day. A reminder due in quiet hours waits until ${s.start}.`;
  }

  /**
   * Every stored event of the enabled sources overlapping [from, to), with
   * the source's CURRENT layer (a layer change applies without a re-sync)
   * and what the rules say: importance, planned reminders, draft template.
   */
  function eventsBetween(from: number, to: number, tz: string): HubEventView[] {
    const h = hub();
    const enabled = h.sources.filter((s) => s.enabled);
    const byId = new Map(enabled.map((s) => [s.id, s]));
    const out: HubEventView[] = [];
    for (const e of store.allEvents(from, to, tz, enabled.map((s) => s.id))) {
      const src = byId.get(e.sourceId);
      if (!src) continue;
      const layer = src.layer;
      const kind: HubEventKind = e.kind === "event" || e.kind === "site" ? (layer === "site" ? "site" : "event") : e.kind;
      const ev = { ...e, layer, kind };
      const rule = applyRules(ev, h.rules);
      const reminders: HubPlannedReminder[] = [];
      for (const lead of rule.leads) {
        const fireAt = leadFireAt(lead, ev, tz);
        if (fireAt !== undefined) reminders.push({ lead, fireAt });
      }
      reminders.sort((a, b) => a.fireAt - b.fireAt);
      const dId = rule.draft ? draftId(ev.id, rule.draft) : undefined;
      out.push({ ...ev, importance: rule.importance, reminders, ...(rule.draft ? { draftTemplate: rule.draft } : {}), ...(dId && drafts.get(dId) ? { draftId: dId } : {}) });
    }
    return out;
  }

  /* -------------------------------- drafts -------------------------------- */

  const draftTarget = (): DraftTarget => ({ vault: deps.config.vault, workspaceRoots: deps.config.workspaceRoots, folder: hub().drafts.folder, dataHome });

  /** The stored event with this id inside the sync window, with its rule outcome. */
  function findEvent(id: string): HubEventView | undefined {
    const at = now().getTime();
    const tz = tzOf();
    const w = windowOf(at, tz);
    return eventsBetween(w.from, w.to, tz).find((e) => e.id === id);
  }

  function renderContext(at: number, tz: string): RenderContext {
    if (!deps.tasks) return { tz, now: at };
    try {
      return { tz, now: at, tasks: deps.tasks(localDate(at, tz), at) };
    } catch (err) {
      log(`[calendar-hub] the tracked list could not be read for a draft: ${redact((err as Error).message).slice(0, 200)}`);
      return { tz, now: at };
    }
  }

  type DraftResult = { ok: true; record: DraftRecord; created: boolean } | { ok: false; status: number; error: string; edited?: boolean };

  /** Render and write one draft. `prev` is the record being regenerated (its file name and sha are kept). */
  function writeFor(ev: HubEventView, template: HubDraftTemplate, prev: DraftRecord | undefined, at: number): DraftResult {
    const tz = tzOf();
    const id = draftId(ev.id, template);
    const name = prev ? path.posix.basename(prev.file) : draftFileName(ev, id, tz);
    const w = writeDraft(draftTarget(), name, draftContent(renderTemplate(template, ev, renderContext(at, tz))), prev?.sha256);
    if (!w.ok) return w;
    const rec: DraftRecord = { id, eventId: ev.id, template, file: w.file, sha256: w.sha256, title: ev.title, eventStart: ev.start, createdAt: prev?.createdAt ?? at, updatedAt: at, ...(prev?.sent ? { sent: prev.sent } : {}) };
    try {
      drafts.put(rec);
    } catch (err) {
      log(`[calendar-hub] draft ${id} was written but could not be recorded: ${redact((err as Error).message).slice(0, 200)}`);
      return { ok: false, status: 500, error: "the draft was written but could not be recorded" };
    }
    log(`[calendar-hub] ${prev ? "regenerated" : "wrote"} draft ${id} (${template})`);
    return { ok: true, record: rec, created: !prev };
  }

  /** The draft for an event and template: the existing one, or a new file. Calls no tool and no model. */
  function ensureDraft(ev: HubEventView, template: HubDraftTemplate, at: number): DraftResult {
    const existing = drafts.get(draftId(ev.id, template));
    if (existing) return { ok: true, record: existing, created: false };
    return writeFor(ev, template, undefined, at);
  }

  const prepareFailed = new Set<string>();
  /**
   * Prepare ahead (D14): every event with a rule-chosen template that has
   * not ended and starts within drafts.aheadDays gets its draft, once (a
   * draft the user deleted is not written again). aheadDays 0 turns this
   * off. Nothing under the kill switch, or without a vault. Never throws.
   */
  function prepareAhead(events: HubEventView[], at: number): number {
    const ahead = hub().drafts.aheadDays * 86_400_000;
    if (killed() || ahead === 0 || !deps.config.vault) return 0;
    let made = 0;
    for (const ev of events) {
      if (made >= PREPARE_MAX_PER_TICK) break;
      if (!ev.draftTemplate || ev.canceled || ev.end <= at || ev.start >= at + ahead) continue;
      try {
        const r = ensureDraft(ev, ev.draftTemplate, at);
        if (r.ok) {
          if (r.created) made++;
        } else {
          const k = `${ev.id}:${r.error}`;
          if (!prepareFailed.has(k)) {
            prepareFailed.add(k);
            log(`[calendar-hub] could not prepare the ${ev.draftTemplate} draft for ${ev.id}: ${redact(r.error).slice(0, 200)}`);
          }
        }
      } catch (err) {
        log(`[calendar-hub] preparing a draft failed: ${redact((err as Error).message).slice(0, 200)}`);
      }
    }
    if (made) {
      log(`[calendar-hub] prepared ${made} draft(s) ahead`);
      nudge("updated");
    }
    return made;
  }

  /** A record as the page shows it: edited / missing checked against the file now. */
  function draftView(rec: DraftRecord): HubDraft {
    const r = readDraft(draftTarget(), rec.file);
    const base: HubDraft = { id: rec.id, eventId: rec.eventId, template: rec.template, file: rec.file, title: rec.title, eventStart: rec.eventStart, createdAt: rec.createdAt, updatedAt: rec.updatedAt, ...(rec.sent ? { sent: rec.sent } : {}) };
    if (!r.ok) return r.missing ? { ...base, missing: true } : base;
    return sha(r.text) !== rec.sha256 ? { ...base, edited: true } : base;
  }
  const sha = (t: string): string => crypto.createHash("sha256").update(t, "utf8").digest("hex");

  /** The file's markdown without the marker line. */
  const withoutMarker = (text: string): string => (text.split("\n")[0] === DRAFT_MARKER ? text.slice(text.indexOf("\n") + 1) : text);

  function draftDetail(rec: DraftRecord): { ok: true; detail: HubDraftDetail; text: string } | { ok: false; status: number; error: string } {
    const r = readDraft(draftTarget(), rec.file);
    if (!r.ok) return r;
    return { ok: true, text: r.text, detail: { draft: sha(r.text) !== rec.sha256 ? { ...draftView(rec), edited: true } : draftView(rec), markdown: withoutMarker(r.text) } };
  }

  /** The hub event as a Calendar event, for the meeting brief. */
  function asCalendarEvent(ev: HubEventView): CalendarEvent {
    return { id: ev.id, title: ev.title, start: ev.start, end: ev.end, allDay: ev.allDay, location: ev.location, organizer: ev.organizer, attendees: ev.attendees, body: ev.body, ...(ev.joinUrl ? { joinUrl: ev.joinUrl } : {}), ...(ev.canceled ? { canceled: true } : {}) };
  }

  /**
   * Click-only: the Calendar's no-tools meeting brief (budget-gated there),
   * appended under PREP_BRIEF_HEADING. A second click replaces that section.
   * An edited draft is not changed.
   */
  async function prepBrief(rec: DraftRecord): Promise<{ ok: true; detail: HubDraftDetail } | { ok: false; status: number; body: Record<string, unknown> }> {
    const ev = findEvent(rec.eventId);
    if (!ev) return { ok: false, status: 404, body: { error: "the event is no longer in the Calendar Hub's window" } };
    if (ev.allDay) return { ok: false, status: 400, body: { error: "a prep brief is for a timed meeting, not an all-day event" } };
    const cur = readDraft(draftTarget(), rec.file);
    if (!cur.ok) return { ok: false, status: cur.status, body: { error: cur.error } };
    if (sha(cur.text) !== rec.sha256) return { ok: false, status: 409, body: { error: "this draft was edited after Studio wrote it; Studio does not change edited drafts" } };
    const r = briefReply(await deps.calendar.draftBriefForEvent(asCalendarEvent(ev)));
    if (!r.ok) return r;
    const cut = cur.text.indexOf(`\n${PREP_BRIEF_HEADING}\n`);
    const head = (cut >= 0 ? cur.text.slice(0, cut) : cur.text).trimEnd();
    const by = [r.provider, r.model].filter(Boolean).join(" / ");
    const section = [
      PREP_BRIEF_HEADING,
      "",
      `_Drafted by a model${by ? ` (${mdText(by, 120)})` : ""} with no tools. Check it against the invitation._`,
      ...r.banners.map((b) => `> ${mdText(b, 300)}`),
      "",
      stripMarkdownImages(r.markdown).trim(),
    ].join("\n");
    const content = `${head}\n\n${section}\n`;
    const w = writeDraft(draftTarget(), path.posix.basename(rec.file), content, rec.sha256);
    if (!w.ok) return { ok: false, status: w.status, body: { error: w.error } };
    const next: DraftRecord = { ...rec, file: w.file, sha256: w.sha256, updatedAt: now().getTime() };
    try {
      drafts.put(next);
    } catch (err) {
      log(`[calendar-hub] the prep brief of draft ${rec.id} was written but not recorded: ${redact((err as Error).message).slice(0, 200)}`);
      return { ok: false, status: 500, body: { error: "the prep brief was written but could not be recorded" } };
    }
    log(`[calendar-hub] appended a prep brief to draft ${rec.id}`);
    nudge("updated");
    return { ok: true, detail: { draft: draftView(next), markdown: withoutMarker(content) } };
  }

  /* ---------------------- approval-gated send (D14) ---------------------- */

  const cards = new Map<string, SendCard>();
  const pendingSends = (): HubPendingSend[] => [...cards.values()].map((c) => c.p);

  /** The registry name of brief.slack's tool, after checking its server is enabled + connected. */
  function liveSendTool(server: string, tool: string): { name: string } | { error: string } {
    const t = deps.sendTools;
    if (!t) return { error: "sending is not available in this server" };
    const st = t.serverState(server);
    if (st.managed && !st.enabled) return { error: `the MCP server "${server}" is not enabled (${SP.apps})` };
    const name = `mcp__${server}__${tool}`;
    if (!st.connected || !t.registry.has(name)) return { error: `the MCP server "${server}" is not connected or has no tool "${tool}"` };
    return { name };
  }

  /**
   * Ask to send a draft: registers a pending approval card and waits for the
   * human on it. Sends nothing by itself.
   */
  function requestSend(id: string, text: string | undefined): { ok: true; pending: HubPendingSend } | { ok: false; status: number; error: string } {
    const slack = deps.config.brief?.slack;
    if (!slack) return { ok: false, status: 400, error: `no Slack send tool is set (${SP.dailyBrief} > Slack server, send tool and channel)` };
    if (!deps.approvals || !deps.sendTools) return { ok: false, status: 503, error: "sending is not available in this server" };
    if (killed()) return { ok: false, status: 409, error: "the kill switch is on: sending is paused" };
    const rec = drafts.get(id);
    if (!rec) return { ok: false, status: 404, error: "no such draft" };
    if (rec.sent?.ok) return { ok: false, status: 409, error: "this draft was already sent" };
    if (pendingSends().some((p) => p.draftId === id)) return { ok: false, status: 409, error: "a send for this draft is already waiting for approval" };
    let message = (text ?? "").trim();
    if (!message) {
      const r = readDraft(draftTarget(), rec.file);
      if (!r.ok) return { ok: false, status: r.status, error: r.error };
      message = withoutMarker(r.text).trim();
    }
    if (!message) return { ok: false, status: 400, error: "nothing to send: the draft is empty" };
    if (message.length > SEND_TEXT_MAX) return { ok: false, status: 400, error: `the draft is longer than ${SEND_TEXT_MAX} characters: send the part you need as text` };
    const live = liveSendTool(slack.server, slack.tool);
    if ("error" in live) return { ok: false, status: 503, error: live.error };
    const approvalId = crypto.randomUUID();
    const toolCall: ToolCall = { id: approvalId, name: live.name, args: { [slack.channelArg]: slack.channel, [slack.textArg]: message } };
    // The denylist still applies (it would block before a human is asked).
    const denied = isDenied(toolCall);
    if (denied.denied) return { ok: false, status: 403, error: `blocked: ${denied.reason ?? "denylisted"}` };
    const createdAt = now().getTime();
    const p: HubPendingSend = { approvalId, draftId: id, title: rec.title, toolCall, createdAt, expiresAt: createdAt + SEND_TTL_MS };
    cards.set(approvalId, { p, textArg: slack.textArg, channel: slack.channel });
    log(`[calendar-hub] send ${approvalId} of draft ${id} is waiting for a human approval (${live.name})`);
    void awaitSend(approvalId);
    nudge("send");
    return { ok: true, pending: p };
  }

  async function awaitSend(approvalId: string): Promise<void> {
    const approvals = deps.approvals;
    if (!approvals) return;
    const timer = setTimeout(() => {
      approvals.resolve(approvalId, { id: approvalId, decision: "deny", auto: true, reason: "the send card expired unanswered" });
    }, SEND_TTL_MS);
    timer.unref?.();
    let decision: ApprovalDecision;
    try {
      decision = await approvals.wait(approvalId);
    } catch (err) {
      decision = { id: approvalId, decision: "deny", auto: true, reason: `the wait failed: ${(err as Error).message.slice(0, 100)}` };
    } finally {
      clearTimeout(timer);
    }
    await deliver(approvalId, decision);
  }

  /**
   * Run the send of one card: the tool is called exactly once, and only
   * when that card is still pending AND the decision is an exact
   * approve / approve-session made by a human (auto === false). The card is
   * consumed by the first decision either way. Never throws.
   */
  async function deliver(approvalId: string, decision: ApprovalDecision): Promise<{ sent: boolean; ok?: boolean; reason: string }> {
    const card = cards.get(approvalId);
    if (!card) {
      log(`[calendar-hub] send refused: no pending approval card ${singleLine(String(approvalId), 40)}`);
      return { sent: false, reason: "no pending approval card" };
    }
    cards.delete(approvalId);
    try {
      const human = decision.auto === false && decision.id === approvalId;
      if (!human || (decision.decision !== "approve" && decision.decision !== "approve-session")) {
        const why = !human ? `not a human decision${decision.reason ? ` (${singleLine(decision.reason, 80)})` : ""}` : "denied by the user";
        log(`[calendar-hub] send ${approvalId} refused: ${why}`);
        return { sent: false, reason: why };
      }
      if (killed()) {
        log(`[calendar-hub] send ${approvalId} refused: the kill switch is on`);
        return { sent: false, reason: "the kill switch is on" };
      }
      // The approver may edit the TEXT only; the tool and channel stay as on the card.
      const edited = decision.editedArgs?.[card.textArg];
      const args = { ...card.p.toolCall.args, ...(typeof edited === "string" && edited.trim() !== "" ? { [card.textArg]: edited.slice(0, SEND_TEXT_MAX) } : {}) };
      const final: ToolCall = { ...card.p.toolCall, args };
      const denied = isDenied(final);
      if (denied.denied) {
        log(`[calendar-hub] send ${approvalId} refused after approval: ${denied.reason ?? "denylisted"}`);
        return { sent: false, reason: `blocked: ${denied.reason ?? "denylisted"}` };
      }
      const tool = deps.sendTools?.registry.get(final.name);
      let ok = false;
      let detail = "";
      if (!tool || !deps.sendTools) {
        detail = "the send tool is no longer connected";
      } else {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const out = await Promise.race([
            tool.run(args, deps.sendTools.toolCtx),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error(`the send timed out after ${SEND_TIMEOUT_MS / 1000} s`)), SEND_TIMEOUT_MS);
              timer.unref?.();
            }),
          ]);
          ok = !out.isError;
          detail = redact(out.result).slice(0, 500);
        } catch (err) {
          detail = redact((err as Error).message).slice(0, 500);
        } finally {
          if (timer) clearTimeout(timer);
        }
      }
      const rec = drafts.get(card.p.draftId);
      if (rec) {
        try {
          drafts.put({ ...rec, sent: { at: now().getTime(), ok, channel: card.channel, detail } });
        } catch (err) {
          log(`[calendar-hub] the send result of draft ${rec.id} could not be recorded: ${redact((err as Error).message).slice(0, 200)}`);
        }
      }
      log(`[calendar-hub] send ${approvalId} approved by the user: ${ok ? "sent" : "failed"}`);
      return { sent: true, ok, reason: ok ? "sent" : detail };
    } finally {
      nudge("send");
    }
  }

  /* ------------------------------ reminders ------------------------------ */

  const ledger = new ReminderLedger(path.join(deps.paths.calendarHubDir, "reminders.json"), log);
  const desktop: HubDesktopNotifier = deps.desktopNotifier ?? createDesktopNotifier();

  function whenText(ev: Pick<HubEventView, "start" | "allDay" | "date">, tz: string): string {
    const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: ev.allDay ? "UTC" : tz }).format(ev.allDay && ev.date ? Date.parse(`${ev.date}T00:00:00Z`) : ev.start);
    if (ev.allDay) return `All day ${day}`;
    const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).format(ev.start);
    return `${clock} ${day}`;
  }

  function slackProblem(): string | undefined {
    if (!deps.brief) return "the Daily brief's Slack post is not available in this server";
    const t = deps.brief.digestTarget();
    return t.ok ? undefined : t.problem;
  }

  async function postSlack(text: string): Promise<HubChannelResult> {
    const problem = slackProblem();
    if (problem || !deps.brief) return { ok: false, detail: problem ?? "not available" };
    const r = await deps.brief.postToSelfDm(text);
    return { ok: r.ok, detail: r.ok ? "posted to your Slack DM" : r.detail };
  }

  /** One reminder out on every channel that is on. The ledger entry is written first. */
  async function deliverOne(d: DueReminder<HubEventView>, at: number, tz: string): Promise<FiredReminder | undefined> {
    const ev = d.event;
    // D14: the first reminder of an event with a rule-chosen template prepares its draft (no tool, no model).
    let dId: string | undefined;
    if (ev.draftTemplate && !ev.canceled && deps.config.vault) {
      try {
        const r = ensureDraft(ev, ev.draftTemplate, at);
        if (r.ok) dId = r.record.id;
        else log(`[calendar-hub] reminder ${d.key.slice(0, 12)}: the draft could not be prepared: ${redact(r.error).slice(0, 200)}`);
      } catch (err) {
        log(`[calendar-hub] reminder ${d.key.slice(0, 12)}: preparing the draft failed: ${redact((err as Error).message).slice(0, 200)}`);
      }
    }
    const entry: FiredReminder = {
      key: d.key,
      eventId: ev.id,
      title: ev.title,
      lead: d.lead,
      eventStart: ev.start,
      eventEnd: eventEndOf(ev),
      fireAt: d.fireAt,
      firedAt: at,
      ...(d.late ? { late: true } : {}),
      channels: {},
      ...(dId ? { draftId: dId } : {}),
    };
    try {
      ledger.record(entry, at);
    } catch (err) {
      // At most once: no ledger entry, no notification.
      log(`[calendar-hub] could not record reminder ${d.key.slice(0, 12)}; not delivered: ${redact((err as Error).message).slice(0, 200)}`);
      return undefined;
    }
    const n = hub().notify;
    const when = whenText(ev, tz);
    const channels: FiredReminder["channels"] = {};
    if (n.desktop) channels.desktop = await desktop({ title: `Reminder: ${ev.title}`, body: `${when}${d.late ? " (late: Studio was closed or it was quiet hours)" : ""}${dId ? " · draft ready in the Calendar Hub" : ""}` });
    if (n.slack) channels.slack = await postSlack(`⏰ *Reminder:* ${slackText(ev.title, 120)} — ${slackText(when, 40)}${d.late ? " _(late)_" : ""}\n_From the Vault Studio Calendar Hub. Nothing was sent or changed anywhere else._`);
    const fired = { ...entry, channels };
    try {
      ledger.update(d.key, { channels });
    } catch (err) {
      log(`[calendar-hub] could not record the channel results of reminder ${d.key.slice(0, 12)}: ${redact((err as Error).message).slice(0, 200)}`);
    }
    const said = (c: HubChannelResult | undefined): string => (c ? (c.ok ? "ok" : "failed") : "off");
    log(`[calendar-hub] reminder ${d.key.slice(0, 12)} fired (${d.lead}${d.late ? ", late" : ""}): desktop ${said(channels.desktop)}, slack ${said(channels.slack)}`);
    return fired;
  }

  const killed = (): boolean => deps.config.killSwitch === true;
  let delivering = false;
  /** Deliver the reminders due now (none under the kill switch or in quiet hours). Never throws. */
  async function deliverDue(): Promise<FiredReminder[]> {
    if (deps.config.killSwitch === true || delivering) return [];
    delivering = true;
    const out: FiredReminder[] = [];
    try {
      const at = now().getTime();
      const tz = tzOf();
      const { due } = dueReminders(eventsBetween(at, at + REMIND_AHEAD_MS, tz), at, tz, deps.config.schedule, ledger);
      for (const d of due) {
        if (killed()) break;
        const f = await deliverOne(d, at, tz);
        if (!f) break;
        out.push(f);
      }
    } catch (err) {
      log(`[calendar-hub] reminder delivery failed: ${redact((err as Error).message).slice(0, 200)}`);
    } finally {
      delivering = false;
    }
    if (out.length) nudge("reminder");
    return out;
  }

  let lastScheduledSync = 0;
  let ticking = false;
  /**
   * One unattended tick (D8): nothing at all under the kill switch;
   * otherwise a scheduled sync when syncMinutes have passed, then the due
   * reminders. Never throws.
   */
  async function tick(): Promise<{ ran: boolean; synced: boolean; fired: FiredReminder[] }> {
    if (deps.config.killSwitch === true || ticking) return { ran: false, synced: false, fired: [] };
    ticking = true;
    try {
      const at = now().getTime();
      let synced = false;
      if (hub().sources.some((s) => s.enabled) && at - lastScheduledSync >= hub().syncMinutes * 60_000) {
        lastScheduledSync = at;
        await syncAll();
        synced = true;
        nudge("updated");
      }
      // The kill switch may have been turned on during the sync.
      if (!killed() && hub().drafts.aheadDays > 0) {
        const tz = tzOf();
        prepareAhead(eventsBetween(at, at + hub().drafts.aheadDays * 86_400_000, tz), at);
      }
      const fired = killed() ? [] : await deliverDue();
      return { ran: true, synced, fired };
    } catch (err) {
      log(`[calendar-hub] tick failed: ${redact((err as Error).message).slice(0, 200)}`);
      return { ran: true, synced: false, fired: [] };
    } finally {
      ticking = false;
    }
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  let firstTimer: ReturnType<typeof setTimeout> | undefined;
  function start(): void {
    if (timer) return;
    timer = setInterval(() => void tick(), HUB_TICK_MS);
    timer.unref?.();
    firstTimer = setTimeout(() => void tick(), HUB_FIRST_TICK_MS);
    firstTimer.unref?.();
  }
  function stop(): void {
    if (timer) clearInterval(timer);
    if (firstTimer) clearTimeout(firstTimer);
    timer = undefined;
    firstTimer = undefined;
  }

  function remindersView(since: number | undefined): HubRemindersView {
    const at = now().getTime();
    const tz = tzOf();
    const { upcoming, waiting } = dueReminders(eventsBetween(at, at + REMIND_AHEAD_MS, tz), at, tz, deps.config.schedule, ledger);
    const problem = slackProblem();
    return {
      fired: ledger.list(since).slice(0, REMINDERS_LIST_MAX),
      upcoming: upcoming.map((u) => ({ key: u.key, eventId: u.event.id, title: u.event.title, lead: u.lead, eventStart: u.event.start, fireAt: u.fireAt })),
      waiting,
      notify: hub().notify,
      quietHours: quietHoursText(),
      killSwitch: deps.config.killSwitch === true,
      ...(problem ? { slackProblem: problem } : {}),
    };
  }

  /** The agenda: `days` local days from `fromDate`. */
  function view(fromDate: string, days: number): HubView {
    const tz = tzOf();
    const h = hub();
    const from = dayStart(fromDate, tz);
    const to = dayStart(addDays(fromDate, days), tz);
    const layerCounts = Object.fromEntries(HUB_LAYERS.map((l) => [l, 0])) as Record<HubLayer, number>;
    const events = eventsBetween(from, to, tz);
    for (const e of events) layerCounts[e.layer]++;
    const refs = readSecretRefs(deps.secretsFile);
    return {
      from: fromDate,
      days,
      timezone: tz,
      events,
      layerCounts,
      hiddenLayers: h.hiddenLayers,
      sources: h.sources.map((s) => statusOf(s, refs)),
      rules: h.rules,
      notify: h.notify,
      quietHours: quietHoursText(),
      killSwitch: deps.config.killSwitch === true,
      syncMinutes: h.syncMinutes,
    };
  }

  function registerApiRoutes(api: Router): void {
    api.get("/calendar-hub", (req, res) => {
      const tz = tzOf();
      const qFrom = req.query["from"];
      const qDays = req.query["days"];
      if (qFrom !== undefined && (typeof qFrom !== "string" || !isIsoDate(qFrom))) return void res.status(400).json({ error: "from must be YYYY-MM-DD" });
      const days = qDays === undefined ? 14 : Number(qDays);
      if (!Number.isInteger(days) || days < 1 || days > VIEW_MAX_DAYS) return void res.status(400).json({ error: `days must be a whole number from 1 to ${VIEW_MAX_DAYS}` });
      res.json(view(typeof qFrom === "string" ? qFrom : localDate(now().getTime(), tz), days));
    });

    api.post("/calendar-hub/sync", async (req, res) => {
      const parsed = SyncBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const id = parsed.data.sourceId;
      if (id !== undefined && !hub().sources.some((s) => s.id === id)) return void res.status(404).json({ error: "no such source" });
      if (id === undefined) lastScheduledSync = now().getTime();
      const results = id !== undefined ? [await syncSource(id)] : await syncAll();
      nudge("updated");
      // D8: a manual sync still reads the sources under the kill switch; reminders stay paused.
      const paused = deps.config.killSwitch === true;
      if (!paused && hub().drafts.aheadDays > 0) {
        const at = now().getTime();
        prepareAhead(eventsBetween(at, at + hub().drafts.aheadDays * 86_400_000, tzOf()), at);
      }
      const fired = paused ? [] : await deliverDue();
      res.json({ results, remindersPaused: paused, fired: fired.length });
    });

    api.put("/calendar-hub/rules", (req, res) => {
      const parsed = RulesBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const input = parsed.data.rules.map((r) => ({ ...r, reminders: r.reminders.map(normLead) }));
      const problem = rulesProblem(input);
      if (problem) return void res.status(400).json({ error: problem });
      const taken = new Set<string>();
      for (const r of input) if (r.id && HUB_SOURCE_ID_RE.test(r.id) && !taken.has(r.id)) taken.add(r.id);
      const seen = new Set<string>();
      const rules = input.map((r) => {
        let id = r.id && HUB_SOURCE_ID_RE.test(r.id) && !seen.has(r.id) ? r.id : undefined;
        if (!id) {
          id = newRuleId(r.name, taken);
          taken.add(id);
        }
        seen.add(id);
        return { ...r, id };
      });
      const next = CalendarHubConfigSchema.safeParse({ ...hub(), rules });
      if (!next.success) return void res.status(400).json({ error: firstIssue(next.error) });
      try {
        commit(next.data);
      } catch (err) {
        log(`[calendar-hub] could not save the rules: ${redact((err as Error).message).slice(0, 200)}`);
        return void res.status(500).json({ error: "the rules could not be saved" });
      }
      log(`[calendar-hub] saved ${next.data.rules.length} rule(s)`);
      res.json({ rules: next.data.rules satisfies HubRule[] });
    });

    api.get("/calendar-hub/reminders", (req, res) => {
      const q = req.query["since"];
      let since: number | undefined;
      if (q !== undefined) {
        since = typeof q === "string" && /^\d{1,15}$/.test(q) ? Number(q) : NaN;
        if (!Number.isSafeInteger(since)) return void res.status(400).json({ error: "since must be a time in milliseconds" });
      }
      res.json(remindersView(since));
    });

    api.put("/calendar-hub/notify", (req, res) => {
      const parsed = NotifyBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const cur = hub().notify;
      const notify = { ...cur, ...parsed.data };
      if (notify.slack && !cur.slack) {
        const problem = slackProblem();
        if (problem) return void res.status(400).json({ error: `Slack reminders go to the Daily brief's self-DM, which is not ready: ${problem}` });
      }
      try {
        commit(CalendarHubConfigSchema.parse({ ...hub(), notify }));
      } catch (err) {
        log(`[calendar-hub] could not save the notification settings: ${redact((err as Error).message).slice(0, 200)}`);
        return void res.status(500).json({ error: "the notification settings could not be saved" });
      }
      res.json({ notify: hub().notify });
    });

    api.post("/calendar-hub/notify/test", async (_req, res) => {
      // The kill switch pauses every notification, a test one too.
      if (deps.config.killSwitch === true) return void res.status(409).json({ error: "the kill switch is on: notifications are paused" });
      const n = hub().notify;
      const out: HubNotifyTestResult = { browser: n.browser };
      if (n.desktop) out.desktop = await desktop({ title: "Vault Studio test notification", body: "Calendar Hub reminders will look like this." });
      if (n.slack) out.slack = await postSlack("✅ *Vault Studio test notification.* Calendar Hub reminders will arrive here.");
      log(`[calendar-hub] test notification: desktop ${out.desktop ? (out.desktop.ok ? "ok" : "failed") : "off"}, slack ${out.slack ? (out.slack.ok ? "ok" : "failed") : "off"}`);
      res.json(out);
    });

    /* ------------------------------- drafts ------------------------------- */

    const draftOf = (raw: unknown): DraftRecord | undefined => (isDraftId(raw) ? drafts.get(raw) : undefined);

    api.get("/calendar-hub/drafts", (_req, res) => {
      const slack = deps.config.brief?.slack;
      res.json({ drafts: drafts.list().slice(0, DRAFTS_LIST_MAX).map(draftView), send: slack ? { enabled: true, channel: slack.channel } : { enabled: false } });
    });

    api.get("/calendar-hub/sends", (_req, res) => res.json({ pending: pendingSends() }));

    api.get("/calendar-hub/drafts/:id", (req, res) => {
      const rec = draftOf(req.params["id"]);
      if (!rec) return void res.status(404).json({ error: "no such draft" });
      const d = draftDetail(rec);
      if (!d.ok) return void res.status(d.status).json({ error: d.error, draft: draftView(rec) });
      res.json(d.detail);
    });

    api.post("/calendar-hub/drafts", (req, res) => {
      const parsed = CreateDraftBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const ev = findEvent(parsed.data.eventId);
      if (!ev) return void res.status(404).json({ error: "no such event in the Calendar Hub's window" });
      const template = parsed.data.template ?? ev.draftTemplate;
      if (!template) return void res.status(400).json({ error: "no rule picks a draft template for this event: choose one" });
      const r = ensureDraft(ev, template, now().getTime());
      if (!r.ok) return void res.status(r.status).json({ error: r.error, ...(r.edited ? { edited: true } : {}) });
      if (r.created) nudge("updated");
      const d = draftDetail(r.record);
      res.status(r.created ? 201 : 200).json(d.ok ? d.detail : { draft: draftView(r.record), markdown: "" });
    });

    api.post("/calendar-hub/drafts/:id/regenerate", (req, res) => {
      const rec = draftOf(req.params["id"]);
      if (!rec) return void res.status(404).json({ error: "no such draft" });
      const ev = findEvent(rec.eventId);
      if (!ev) return void res.status(404).json({ error: "the event is no longer in the Calendar Hub's window" });
      const r = writeFor(ev, rec.template, rec, now().getTime());
      if (!r.ok) return void res.status(r.status).json({ error: r.error, ...(r.edited ? { edited: true } : {}) });
      nudge("updated");
      const d = draftDetail(r.record);
      res.json(d.ok ? d.detail : { draft: draftView(r.record), markdown: "" });
    });

    api.post("/calendar-hub/drafts/:id/prep-brief", async (req, res) => {
      const rec = draftOf(req.params["id"]);
      if (!rec) return void res.status(404).json({ error: "no such draft" });
      const r = await prepBrief(rec);
      if (!r.ok) return void res.status(r.status).json(r.body);
      res.json(r.detail);
    });

    api.post("/calendar-hub/drafts/:id/send", (req, res) => {
      const parsed = SendDraftBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const id = req.params["id"];
      if (!isDraftId(id)) return void res.status(404).json({ error: "no such draft" });
      const r = requestSend(id, parsed.data.text);
      if (!r.ok) return void res.status(r.status).json({ error: r.error });
      res.status(202).json({ pending: true, approvalId: r.pending.approvalId, toolCall: r.pending.toolCall, expiresAt: r.pending.expiresAt });
    });

    api.post("/calendar-hub/sources", (req, res) => {
      const parsed = AddSourceBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const b = parsed.data;
      const h = hub();
      const id = newSourceId(b.label, b.kind, new Set(h.sources.map((s) => s.id)));
      let src: HubSource;
      let secret: { ref: string; url: string } | undefined;
      const extras = (["url", "calendar", "file", "patterns"] as const).filter((k) => b[k] !== undefined);
      const allowed: Record<typeof b.kind, readonly string[]> = { ics: ["url"], mcp: ["calendar"], roster: ["file"], tasks: [], rhythm: ["patterns"] };
      const stray = extras.find((k) => !allowed[b.kind].includes(k));
      if (stray) return void res.status(400).json({ error: `a ${b.kind} source does not take ${stray}` });
      if (b.kind === "roster") {
        src = { kind: "roster", id, label: b.label, layer: b.layer, enabled: true, file: b.file ?? "People/roster.csv" };
      } else if (b.kind === "tasks") {
        src = { kind: "tasks", id, label: b.label, layer: b.layer, enabled: true };
      } else if (b.kind === "rhythm") {
        const pats = b.patterns ?? [];
        if (pats.length === 0) return void res.status(400).json({ error: "a site rhythm source needs at least one pattern" });
        const taken = new Set(pats.map((p) => p.id).filter((x): x is string => typeof x === "string"));
        let n = 0;
        const patterns = pats.map((p) => {
          if (p.id) return { ...p, id: p.id };
          let pid: string;
          do pid = `p${++n}`;
          while (taken.has(pid));
          taken.add(pid);
          return { ...p, id: pid };
        });
        if (new Set(patterns.map((p) => p.id)).size !== patterns.length) return void res.status(400).json({ error: "pattern ids must be unique" });
        const noAnchor = patterns.find((p) => p.repeat.type === "weekly" && p.repeat.everyWeeks > 1 && !p.repeat.anchor);
        if (noAnchor) return void res.status(400).json({ error: `"${noAnchor.title}" repeats every ${noAnchor.repeat.type === "weekly" ? noAnchor.repeat.everyWeeks : 1} weeks: give a date in a week it runs (anchor)` });
        src = { kind: "rhythm", id, label: b.label, layer: b.layer, enabled: true, patterns };
      } else if (b.kind === "ics") {
        if (b.calendar) return void res.status(400).json({ error: "an ICS source takes a url, not a calendar" });
        const checked = checkIcsUrl(b.url ?? "", { allowLoopbackHttp: deps.icsAllowLoopbackHttp === true });
        if ("error" in checked) return void res.status(400).json({ error: checked.error });
        secret = { ref: `${HUB_ICS_REF_PREFIX}${id}`, url: checked.url };
        src = { kind: "ics", id, label: b.label, layer: b.layer, enabled: true, urlRef: secret.ref };
      } else {
        if (b.url !== undefined) return void res.status(400).json({ error: "an MCP source takes a calendar server and tool, not a url" });
        if (b.calendar) {
          const problem = calendarConfigProblem({ calendar: b.calendar }, deps.readHint);
          if (problem) return void res.status(400).json({ error: problem });
        } else if (!deps.config.calendar) {
          return void res.status(400).json({ error: `no calendar MCP is set: pick one in ${SP.calendar} first, or give this source its own server and tool` });
        }
        src = { kind: "mcp", id, label: b.label, layer: b.layer, enabled: true, ...(b.calendar ? { calendar: b.calendar } : {}) };
      }
      const next = CalendarHubConfigSchema.safeParse({ ...h, sources: [...h.sources, src] });
      if (!next.success) return void res.status(400).json({ error: firstIssue(next.error) });
      try {
        if (secret) setSecretRefs(deps.secretsFile, { [secret.ref]: secret.url });
        commit(next.data);
      } catch (err) {
        if (secret) {
          try {
            setSecretRefs(deps.secretsFile, { [secret.ref]: undefined });
          } catch {
            /* best effort */
          }
        }
        log(`[calendar-hub] could not add source ${id}: ${redact((err as Error).message).slice(0, 200)}`);
        return void res.status(500).json({ error: "the source could not be saved" });
      }
      log(`[calendar-hub] added source ${id} (${src.kind}, ${src.layer})`);
      res.status(201).json({ source: statusOf(src, readSecretRefs(deps.secretsFile)) });
    });

    api.patch("/calendar-hub/sources/:id", (req, res) => {
      const h = hub();
      const cur = h.sources.find((s) => s.id === req.params["id"]);
      if (!cur) return void res.status(404).json({ error: "no such source" });
      const parsed = PatchSourceBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const b = parsed.data;
      let newUrl: string | undefined;
      if (b.url !== undefined) {
        if (cur.kind !== "ics") return void res.status(400).json({ error: "only an ICS source has a url" });
        const checked = checkIcsUrl(b.url, { allowLoopbackHttp: deps.icsAllowLoopbackHttp === true });
        if ("error" in checked) return void res.status(400).json({ error: checked.error });
        newUrl = checked.url;
      }
      const updated = { ...cur, ...(b.label !== undefined ? { label: b.label } : {}), ...(b.layer !== undefined ? { layer: b.layer } : {}), ...(b.enabled !== undefined ? { enabled: b.enabled } : {}) } as HubSource;
      const next = CalendarHubConfigSchema.safeParse({ ...h, sources: h.sources.map((s) => (s.id === cur.id ? updated : s)) });
      if (!next.success) return void res.status(400).json({ error: firstIssue(next.error) });
      try {
        if (newUrl !== undefined && updated.kind === "ics") {
          setSecretRefs(deps.secretsFile, { [updated.urlRef]: newUrl });
          // A new address: drop the old feed's copy so the next sync is a full read.
          store.deleteSource(cur.id);
        }
        commit(next.data);
      } catch (err) {
        log(`[calendar-hub] could not change source ${cur.id}: ${redact((err as Error).message).slice(0, 200)}`);
        return void res.status(500).json({ error: "the source could not be saved" });
      }
      res.json({ source: statusOf(updated, readSecretRefs(deps.secretsFile)) });
    });

    api.delete("/calendar-hub/sources/:id", (req, res) => {
      const h = hub();
      const cur = h.sources.find((s) => s.id === req.params["id"]);
      if (!cur) return void res.status(404).json({ error: "no such source" });
      const next = CalendarHubConfigSchema.parse({ ...h, sources: h.sources.filter((s) => s.id !== cur.id) });
      try {
        commit(next);
        if (cur.kind === "ics") setSecretRefs(deps.secretsFile, { [cur.urlRef]: undefined });
        store.deleteSource(cur.id);
      } catch (err) {
        log(`[calendar-hub] could not remove source ${cur.id}: ${redact((err as Error).message).slice(0, 200)}`);
        return void res.status(500).json({ error: "the source could not be removed" });
      }
      log(`[calendar-hub] removed source ${cur.id}`);
      res.json({ ok: true });
    });

    api.put("/calendar-hub/layers", (req, res) => {
      const parsed = LayersBody.safeParse(req.body ?? {});
      if (!parsed.success) return void res.status(400).json({ error: firstIssue(parsed.error) });
      const hidden = HUB_LAYERS.filter((l) => parsed.data.hidden.includes(l));
      try {
        commit(CalendarHubConfigSchema.parse({ ...hub(), hiddenLayers: hidden }));
      } catch (err) {
        log(`[calendar-hub] could not save the layers: ${redact((err as Error).message).slice(0, 200)}`);
        return void res.status(500).json({ error: "the layers could not be saved" });
      }
      res.json({ hiddenLayers: hidden });
    });
  }

  return {
    store,
    ledger,
    drafts,
    syncSource,
    syncAll,
    view,
    eventsBetween,
    deliverDue,
    tick,
    start,
    stop,
    remindersView,
    ensureDraft,
    prepareAhead,
    requestSend,
    deliver,
    pendingSends,
    registerApiRoutes,
  };
}

export type CalendarHub = ReturnType<typeof createCalendarHub>;
