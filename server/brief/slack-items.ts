/**
 * server/brief/slack-items.ts — turn a Slack read into tracked list items.
 *
 * The brief already summarises Slack. This keeps the messages that need a
 * person: a direct message, a mention of them, or a thread that mentions
 * them. Channel chatter is left out. Each kept message gets a stable id, so
 * the next brief updates it instead of adding a duplicate.
 *
 * Text came from other people. It is single-lined and capped, and it is never
 * given a draft.
 */
import crypto from "node:crypto";
import type { BriefItem } from "../../shared/types.js";
import type { SlackMessage } from "../digests.js";
import { looksLikeInjection, singleLine } from "./mail.js";

export type SlackOrigin = "slack-dm" | "slack-mention" | "slack-thread";

const USER_ID_RE = /^[UW](?=[A-Z0-9]*\d)[A-Z0-9]{6,20}$/;

/** The day before `YYYY-MM-DD`, in UTC. A bad date comes back unchanged. */
export function dayBefore(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(dt.getTime())) return date;
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

/**
 * The search the brief runs: yesterday onward, your DMs, and (when Slack named
 * your user id) messages that mention you. A saved query that already has a
 * date is left as you wrote it.
 */
export function slackTrackQuery(o: { today: string; userId?: string | undefined; saved?: string | undefined }): string {
  const saved = o.saved?.trim() ?? "";
  if (saved && /\b(after|before|during|on):/i.test(saved)) return saved;
  const userId = o.userId && USER_ID_RE.test(o.userId) ? o.userId : undefined;
  const who = saved || (userId ? `(is:dm OR <@${userId}>)` : "is:dm");
  return `after:${dayBefore(o.today)} ${who}`;
}

function asMessage(v: unknown): SlackMessage | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const m = v as Partial<SlackMessage>;
  if (typeof m.text !== "string" || typeof m.user !== "string") return undefined;
  return m as SlackMessage;
}

function mentions(text: string, userId: string | undefined): boolean {
  if (!userId || !USER_ID_RE.test(userId)) return false;
  return text.includes(`<@${userId}>`) || text.includes(`<@${userId}|`);
}

/** DM, a mention, or a thread that mentions you. Anything else is not tracked. */
export function slackOrigin(m: Pick<SlackMessage, "channel" | "text" | "ts" | "threadTs">, userId: string | undefined): SlackOrigin | undefined {
  if (m.channel === "DM") return "slack-dm";
  const mentioned = mentions(m.text, userId);
  const thread = Boolean(m.threadTs && m.ts && m.threadTs !== m.ts);
  if (mentioned && thread) return "slack-thread";
  if (mentioned) return "slack-mention";
  return undefined;
}

const ORIGIN_LABEL: Record<SlackOrigin, string> = {
  "slack-dm": "DM",
  "slack-mention": "Mention",
  "slack-thread": "Thread",
};

function itemId(channelKey: string, ts: string): string {
  return crypto.createHash("sha256").update(`slack\u0000${channelKey}\u0000${ts}`).digest("hex").slice(0, 16);
}

/** One tracked item per DM, mention or thread. Messages with no timestamp are skipped. */
export function slackToItems(messages: readonly unknown[], userId: string | undefined): BriefItem[] {
  const out: BriefItem[] = [];
  const seen = new Set<string>();
  for (const raw of messages) {
    const m = asMessage(raw);
    if (!m || !m.ts) continue;
    const origin = slackOrigin(m, userId);
    if (!origin) continue;
    const channelKey = m.channelId || m.channel || "slack";
    const id = itemId(channelKey, m.ts);
    if (seen.has(id)) continue;
    seen.add(id);
    const text = singleLine(m.text, 400);
    const where = m.channel && m.channel !== "DM" ? `#${m.channel}` : "Slack";
    const preview = singleLine(text, 80);
    const suspicious = looksLikeInjection(text);
    const subject = origin === "slack-dm" ? `DM: ${preview}` : `${ORIGIN_LABEL[origin]} in ${where}: ${preview}`;
    out.push({
      id,
      category: "needs-action",
      from: m.user || "(unknown)",
      fromAddress: "",
      subject,
      received: m.ts,
      note: text,
      suspicious,
      origin,
    });
  }
  return out;
}
