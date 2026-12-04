/**
 * server/brief/notify.ts — the Daily brief's Slack self-DM summary, and the
 * hold when a sign-in has expired.
 *
 * The summary: once per day, after the first successful brief, a plain-text
 * Slack message to YOUR OWN DM (brief.digest.channel, a `D…` id you enter).
 * It is the one post that does not wait for an approval card, so it never
 * goes anywhere else, it is off until you turn it on, and the denylist still
 * applies. Every piece of text from mail, the calendar or a model is escaped
 * for Slack (`&`, `<`, `>`), so it cannot become a link, a mention or a
 * channel ping.
 *
 * The hold: when the mail read fails on an expired sign-in, today's summary
 * is held instead of being posted empty. Studio shows it on Home and the
 * Brief page; a reminder goes to your DM (at most MAX_REMINDERS, REMIND_AGAIN
 * apart: a Slack connector may share the expired sign-in, so the reminder can
 * fail too; that is recorded and the reminder waits for Studio). The keeper (keeper.ts) re-tries the brief every
 * PROBE_EVERY until it works, then the summary is posted and the hold cleared.
 * A hold from an earlier day is dropped: each day starts over.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BriefAgenda, BriefHold, BriefListView, BriefTasks } from "../../shared/types.js";
import { serverWrite } from "../builds/server-writes.js";

export const PROBE_EVERY_MS = 10 * 60_000;
export const REMIND_AGAIN_MS = 2 * 3_600_000;
export const MAX_REMINDERS = 2;
const DIGEST_MAX = 3500;
const LINE_MAX = 180;

/** What to do when a read failed on an expired sign-in. */
export const SIGN_IN_FIX = "Sign in to that connector again";

/** An expired or missing sign-in, in the wording MCP servers commonly use. */
const SIGNED_OUT_RE = /\b401\b|unauthenticated|unauthori[sz]ed|authentication failed|AUTH_ERROR|session (has )?expired|token (has )?expired|sign[- ]?in (is )?(required|expired)|\bSAML\b|cookie jar/i;
/** A rate-limited token refresh: it clears by itself, so it is not a sign-in to fix. */
const RATE_LIMITED_RE = /AUTH_ERROR[\s\S]*\b429\b/i;

/** SIGN_IN_FIX when `error` is an expired sign-in, otherwise undefined. */
export function signInFix(error: string | undefined): string | undefined {
  if (!error) return undefined;
  if (RATE_LIMITED_RE.test(error)) return undefined;
  return SIGNED_OUT_RE.test(error) ? SIGN_IN_FIX : undefined;
}

/** `error` with the sign-in instruction appended when it is an expired sign-in. */
export function withSignInHint(error: string): string {
  return signInFix(error) ? `${error} — this looks like an expired sign-in: sign in to that connector again, then run the brief again.` : error;
}

export class HoldStore {
  private readonly file: string;
  constructor(private readonly dir: string) {
    this.file = path.join(dir, "hold.json");
  }

  /** Today's hold, or undefined; a hold from another day is dropped. */
  get(today: string): BriefHold | undefined {
    let h: BriefHold;
    try {
      h = JSON.parse(fs.readFileSync(this.file, "utf8")) as BriefHold;
    } catch {
      return undefined;
    }
    if (typeof h?.date !== "string" || h.date !== today) {
      this.clear();
      return undefined;
    }
    return h;
  }

  put(h: BriefHold): void {
    serverWrite(this.dir, () => {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(h, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.file);
    });
  }

  clear(): void {
    if (!fs.existsSync(this.file)) return;
    serverWrite(this.dir, () => fs.rmSync(this.file, { force: true }));
  }
}

export function reminderDue(h: BriefHold, now: number): boolean {
  if (h.reminders.length === 0) return true;
  if (h.reminders.length >= MAX_REMINDERS) return false;
  return now - h.reminders[h.reminders.length - 1]!.at >= REMIND_AGAIN_MS;
}

/** Text for Slack: `&`, `<`, `>` escaped (no links, mentions or pings), one line, capped. */
export function slackText(s: string, max = LINE_MAX): string {
  const one = s.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  const capped = one.length > max ? `${one.slice(0, max - 1)}…` : one;
  return capped.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function clock(ts: number, tz: string | undefined): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(tz ? { timeZone: tz } : {}) }).format(ts);
}

/** The morning summary, built from the ranked list (never from raw model text). */
export function digestText(r: {
  date: string;
  list: Pick<BriefListView, "sections" | "muted">;
  agenda?: BriefAgenda;
  tasks?: BriefTasks;
  tz?: string;
  now: number;
  url?: string;
  /** "held": a summary that waited on a sign-in. */
  note?: string;
}): string {
  const lines: string[] = [`*Daily brief — ${r.date}*`];
  if (r.note) lines.push(`_${slackText(r.note)}_`);
  const open = r.list.sections.reduce((n, s) => n + s.items.length, 0);
  lines.push(`${open} open item(s)${r.list.muted ? ` · ${r.list.muted} muted` : ""}`);
  const slack = { mentions: 0, dms: 0, threads: 0 };
  for (const s of r.list.sections) {
    for (const i of s.items) {
      if (i.origin === "slack-mention") slack.mentions++;
      else if (i.origin === "slack-dm") slack.dms++;
      else if (i.origin === "slack-thread") slack.threads++;
    }
  }
  const slackBits = [slack.mentions ? `${slack.mentions} mention(s)` : "", slack.dms ? `${slack.dms} DM(s)` : "", slack.threads ? `${slack.threads} thread(s)` : ""].filter(Boolean);
  if (slackBits.length) lines.push(`Slack on your list: ${slackBits.join(" · ")}`);
  for (const s of r.list.sections) {
    if (s.items.length === 0) continue;
    // FYI shows a count and the first three; every other section lists all its items.
    const shown = s.id === "fyi" ? s.items.slice(0, 3) : s.items;
    lines.push("", `*${slackText(s.label)}* (${s.items.length})`);
    for (const i of shown) lines.push(`• ${slackText(i.from, 60)} — ${slackText(i.subject, 120)}  _${slackText(i.reason, 80)}_`);
    if (shown.length < s.items.length) lines.push(`…and ${s.items.length - shown.length} more`);
  }
  if (r.agenda) {
    const next = r.agenda.meetings.find((m) => m.end > r.now);
    lines.push("", `*Meetings today* (${r.agenda.meetings.length})${next ? ` · next ${clock(next.start, r.tz)} ${slackText(next.title, 80)}` : ""}`);
    if (r.agenda.problem) lines.push(`_Calendar: ${slackText(r.agenda.problem, 160)}_`);
  }
  if (r.tasks && r.tasks.carried.length) lines.push("", `*Carried-over tasks:* ${r.tasks.carried.length} of ${r.tasks.open} open`);
  if (r.url) lines.push("", `Open in Vault Studio: ${slackText(r.url, 200)}`);
  lines.push("_Nothing was sent or changed anywhere else. Drafts wait in Vault Studio._");
  let text = lines.join("\n");
  if (text.length > DIGEST_MAX) text = `${text.slice(0, DIGEST_MAX - 40)}\n…(cut; open Vault Studio for the rest)`;
  return text;
}

export function reminderText(h: BriefHold, url?: string): string {
  return [
    `⏸️ *Your Daily brief for ${h.date} is waiting on a sign-in.*`,
    `A connector's sign-in expired. ${slackText(h.fix, 80)}, outside Vault Studio.`,
    `Vault Studio tries again every ${PROBE_EVERY_MS / 60_000} minutes and posts the summary here once it works.`,
    ...(url ? [`Open in Vault Studio: ${slackText(url, 200)}`] : []),
  ].join("\n");
}
