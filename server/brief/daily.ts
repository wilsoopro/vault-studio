/**
 * server/brief/daily.ts — the Daily brief's other sources, beside the mail.
 *
 * The Morning brief, the Email drafts digest and the Daily overview each read
 * part of the same morning. The Daily brief is the one run that covers them:
 * the mail (brief/api.ts, unchanged), plus here
 *
 *  - agenda: today's meetings from config.calendar (calendar/api.ts readDay);
 *  - slack:  a no-tools summary of digests.slack (digests.ts slackHighlights);
 *  - tasks:  open tasks carried over in the daily notes (digests.ts openTasks).
 *
 * Each source is optional (absent when not configured) and independent: one
 * that fails becomes a `problem` line in its own section, with a sign-in hint
 * when it failed on an expired sign-in, and the brief still runs.
 *
 * Security decisions (the brief's, unchanged):
 *  - every read is an allowlisted read tool on an enabled, connected server
 *    (calendar/api.ts and digests.ts re-check that at read time);
 *  - the unattended calendar read is decided by the automations' yolo-free
 *    engine under the JOB's mode, like the mail read (`ask` cannot read);
 *  - Slack text reaches only plain API providers, offered no tools;
 *  - every text field here came from other people or a model: single-lined,
 *    capped, and markdown-escaped (`inline`) in the markdown copy. The web
 *    client renders the structured fields as text.
 */
import crypto from "node:crypto";
import type { BriefAgenda, BriefItem, BriefSlack, BriefTasks, CalendarDay, Config, ToolCall, UnattendedApprovalMode } from "../../shared/types.js";
import type { ApprovalEngine } from "../approval/engine.js";
import { singleLine } from "./mail.js";
import { slackToItems, slackTrackQuery } from "./slack-items.js";
import { inline } from "./triage.js";
import { signInFix, withSignInHint } from "./notify.js";

const TITLE_MAX = 200;
const MAX_MEETINGS = 40;
const MAX_ALL_DAY = 15;
const MAX_CARRIED = 20;

export interface DailyRunContext {
  approvalMode: UnattendedApprovalMode;
  provider?: string;
  model?: string;
  runId: string;
}

/** What the brief gathers beside the mail; each part is absent when that source is not configured. */
export interface DailyExtras {
  agenda?: BriefAgenda;
  slack?: BriefSlack;
  tasks?: BriefTasks;
  /** Banners the Slack summary raised (a model tool call, injection-looking text). */
  banners: string[];
  /** DMs, mentions and threads to merge into the tracked list. Absent when Slack was not read. */
  slackItems?: BriefItem[];
}

export interface DailySources {
  gather(date: string, ctx: DailyRunContext): Promise<DailyExtras>;
}

type SlackResult =
  | { ok: true; messages: unknown[]; lines: string[]; banners: string[]; source: { server: string; tool: string } }
  | { ok: false; error: string };

export interface CreateDailySourcesDeps {
  config: Config;
  engine: ApprovalEngine;
  calendar?: { readDay(date: string): Promise<{ ok: true; day: CalendarDay; source: { server: string; tool: string } } | { ok: false; error: string }> };
  digests?: {
    openTasks(date: string): { carried: { first: string; text: string }[]; earlier: unknown[]; fresh: unknown[] } | { error: string };
    slackHighlights(ctx: DailyRunContext, query?: string): Promise<SlackResult>;
  };
  redact: (s: string) => string;
}

const OUTLOOK_CANCELED_RE = /^\s*(canceled|cancelled)\s*:/i;

export function createDailySources(deps: CreateDailySourcesDeps): DailySources {
  const text = (s: string, max = TITLE_MAX): string => deps.redact(singleLine(s, max));

  async function agenda(date: string, ctx: DailyRunContext): Promise<BriefAgenda | undefined> {
    const cfg = deps.config.calendar;
    if (!cfg || !deps.calendar) return undefined;
    const source = { server: cfg.server, tool: cfg.tool };
    const empty = (problem: string): BriefAgenda => ({ source, meetings: [], allDay: [], free: [], problem });
    // Unattended: the read is decided like the mail read, under the job's mode.
    const call: ToolCall = { id: crypto.randomUUID(), name: `mcp__${cfg.server}__${cfg.tool}`, args: { ...cfg.args } };
    const decision = deps.engine.decide(call, ctx.approvalMode, { readOnly: true });
    if (decision.disposition === "denied") return empty(`the calendar read was blocked: ${decision.reason}`);
    if (decision.disposition === "needs-approval") return empty(`reading the calendar needs approval in "${ctx.approvalMode}" mode and nobody is here to approve it (use trust-reads)`);
    const r = await deps.calendar.readDay(date);
    if (!r.ok) return empty(withSignInHint(r.error));
    const live = r.day.events.filter((e) => !e.canceled && !OUTLOOK_CANCELED_RE.test(e.title));
    const meetings = live
      .filter((e) => !e.allDay)
      .slice(0, MAX_MEETINGS)
      .map((e) => ({
        title: text(e.title),
        start: e.start,
        end: e.end,
        location: text(e.location),
        organizer: text(e.organizer, 120),
        ...(e.joinUrl ? { joinUrl: e.joinUrl } : {}),
        tentative: e.showAs === "tentative",
      }));
    const allDay = live.filter((e) => e.allDay).slice(0, MAX_ALL_DAY).map((e) => text(e.title));
    return { source: r.source, meetings, allDay, free: r.day.free };
  }

  function tasks(date: string): BriefTasks | undefined {
    if (!deps.config.vault || !deps.digests) return undefined;
    const r = deps.digests.openTasks(date);
    if ("error" in r) return { carried: [], open: 0, problem: r.error };
    const carried = [...r.carried].sort((a, b) => a.first.localeCompare(b.first)).slice(0, MAX_CARRIED).map((t) => ({ text: text(t.text, 300), since: t.first }));
    return { carried, open: r.carried.length + r.earlier.length + r.fresh.length };
  }

  async function slack(date: string, ctx: DailyRunContext): Promise<{ section: BriefSlack; banners: string[]; items: BriefItem[] } | undefined> {
    const cfg = deps.config.digests.slack;
    if (!cfg || !deps.digests) return undefined;
    const source = { server: cfg.server, tool: cfg.tool };
    const saved = typeof cfg.args["query"] === "string" ? cfg.args["query"] : undefined;
    const userId = deps.config.brief?.digest?.userId;
    const query = slackTrackQuery({ today: date, ...(userId ? { userId } : {}), ...(saved ? { saved } : {}) });
    const r = await deps.digests.slackHighlights(ctx, query);
    if (!r.ok) return { section: { source, messageCount: 0, lines: [], problem: withSignInHint(r.error) }, banners: [], items: [] };
    return { section: { source: r.source, messageCount: r.messages.length, lines: r.lines.map((l) => text(l, 400)) }, banners: r.banners, items: slackToItems(r.messages, userId) };
  }

  async function settle<T>(p: () => Promise<T> | T, fallback: (msg: string) => T): Promise<T> {
    try {
      return await p();
    } catch (err) {
      return fallback(deps.redact((err as Error).message).slice(0, 300));
    }
  }

  return {
    async gather(date, ctx) {
      const cal = deps.config.calendar;
      const sl = deps.config.digests.slack;
      // The three reads run at the same time; none waits for another.
      const [a, s, t] = await Promise.all([
        settle(() => agenda(date, ctx), (m) => (cal ? { source: { server: cal.server, tool: cal.tool }, meetings: [], allDay: [], free: [], problem: m } : undefined)),
        settle(() => slack(date, ctx), (m) => (sl ? { section: { source: { server: sl.server, tool: sl.tool }, messageCount: 0, lines: [], problem: m }, banners: [], items: [] } : undefined)),
        settle(() => tasks(date), (m) => ({ carried: [], open: 0, problem: m })),
      ]);
      return { ...(a ? { agenda: a } : {}), ...(s ? { slack: s.section } : {}), ...(s && s.items.length > 0 ? { slackItems: s.items } : {}), ...(t ? { tasks: t } : {}), banners: s?.banners ?? [] };
    },
  };
}

/** What to do when any source failed on an expired sign-in. */
export function extrasSignIn(x: DailyExtras): string | undefined {
  return signInFix(x.agenda?.problem) ?? signInFix(x.slack?.problem);
}

/** Local HH:MM for an instant. */
function clock(ts: number, tz: string | undefined): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(tz ? { timeZone: tz } : {}) }).format(ts);
}

/** The extras as markdown, appended to the mail brief. Every untrusted field is escaped. */
export function renderDailyExtras(x: DailyExtras, tz: string | undefined): string {
  const lines: string[] = [];
  if (x.agenda) {
    const a = x.agenda;
    lines.push(`## Today's meetings (${a.meetings.length})`, "");
    if (a.problem) lines.push(`> [!warning] ${inline(singleLine(a.problem, 400))}`, "");
    if (a.allDay.length) lines.push(`All day: ${a.allDay.map(inline).join(" · ")}`, "");
    if (a.meetings.length === 0 && !a.problem) lines.push("No meetings today.");
    for (const m of a.meetings) lines.push(`- ${clock(m.start, tz)}–${clock(m.end, tz)} ${inline(m.title)}${m.tentative ? " _(tentative)_" : ""}${m.location ? ` · ${inline(m.location)}` : ""}`);
    if (a.free.length) lines.push("", `Free: ${a.free.map((f) => `${clock(f.start, tz)}–${clock(f.end, tz)}`).join(", ")}`);
    lines.push("");
  }
  if (x.slack) {
    const s = x.slack;
    lines.push(`## Slack (${s.messageCount} message(s))`, "");
    if (s.problem) lines.push(`> [!warning] ${inline(singleLine(s.problem, 400))}`, "");
    if (s.lines.length === 0 && !s.problem) lines.push("No summary.");
    for (const l of s.lines) lines.push(`- ${inline(l)}`);
    lines.push("");
  }
  if (x.tasks) {
    const t = x.tasks;
    lines.push(`## Carried-over tasks (${t.carried.length} of ${t.open} open)`, "");
    if (t.problem) lines.push(`> [!warning] ${inline(singleLine(t.problem, 400))}`, "");
    if (t.carried.length === 0 && !t.problem) lines.push("Nothing carried over.");
    // Plain bullets, never `- [ ]`: the brief's copy must not count as more tasks.
    for (const c of t.carried) lines.push(`- ${inline(c.text)} — since ${c.since}`);
    lines.push("");
  }
  return lines.join("\n");
}
