/**
 * server/brief/tracker.test.ts — the Daily brief's tracked list, Slack
 * summary text, and keeper decisions. Synthetic data only.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AutomationJob, AutomationRun, BriefHold, BriefItem, BriefTracked } from "../../shared/types.js";
import { BriefProfileSchema } from "../../shared/types.js";
import { isMuted, parseAction, prune, rank, Tracker } from "./tracker.js";
import { digestText, reminderDue, reminderText, slackText, MAX_REMINDERS, REMIND_AGAIN_MS } from "./notify.js";
import { decide, CATCH_UP_GRACE_MS, type KeeperDeps } from "./keeper.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) fs.rmSync(tmp.pop()!, { recursive: true, force: true });
});
const dir = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-tracker-"));
  tmp.push(d);
  return d;
};

function mail(n: number, over: Partial<BriefItem> = {}): BriefItem {
  return { id: `id${n}`, category: "needs-action", from: `Person ${n}`, fromAddress: `p${n}@example.com`, subject: `Subject ${n}`, received: `2026-11-02T0${n}:00:00Z`, note: "", suspicious: false, ...over };
}
function tracked(over: Partial<BriefTracked> = {}): BriefTracked {
  return { id: "t", from: "Sam", fromAddress: "sam@example.com", subject: "Rota", note: "", category: "needs-action", received: "", firstSeen: "2026-11-02", lastSeen: "2026-11-02", status: "open", ...over };
}
const profile = (p: unknown) => BriefProfileSchema.parse(p);

describe("rank (simplified)", () => {
  it("VIP tier 1 is P1 under From VIPs; matched by address only, never display name", () => {
    const p = profile({ vips: [{ email: "sam@example.com" }] });
    expect(rank(tracked(), p, "2026-11-02")).toMatchObject({ section: "vip", priority: 1, vip: true });
    expect(rank(tracked({ fromAddress: "other@example.com", from: "sam@example.com" }), p, "2026-11-02")).toMatchObject({ vip: false, section: "later" });
    expect(rank(tracked({ origin: "slack-dm", fromAddress: "" }), p, "2026-11-02").reason).toContain("Slack DM");
  });

  it("urgent wording on a needs-reply item is P1 Needs you today; a topic places it under Your topics", () => {
    expect(rank(tracked({ subject: "Need this ASAP" }), profile({}), "2026-11-02")).toMatchObject({ section: "today", priority: 1 });
    const p = profile({ topics: [{ name: "inbound", priority: "high" }, { name: "rota" }] });
    const r = rank(tracked({ subject: "Inbound rota for Monday" }), p, "2026-11-02");
    expect(r).toMatchObject({ section: "topics", priority: 2, topic: "inbound" });
    // Whole phrase only: "rotation" is not "rota".
    expect(rank(tracked({ subject: "Rotation plan" }), profile({ topics: [{ name: "rota" }] }), "2026-11-02").topic).toBeUndefined();
  });

  it("FYI is P4; the reason names every signal and the age; Move to wins", () => {
    const r = rank(tracked({ category: "fyi", firstSeen: "2026-10-31" }), profile({}), "2026-11-02");
    expect(r).toMatchObject({ section: "fyi", priority: 4 });
    expect(r.reason).toBe("FYI · day 3");
    const moved = rank(tracked({ sectionOverride: "today" }), profile({ vips: [{ email: "sam@example.com", tier: 2 }] }), "2026-11-02");
    expect(moved.section).toBe("today");
    expect(moved.reason).toContain("You moved it to Needs you today");
    expect(moved.reason).toContain("VIP (tier 2)");
  });

  it("mutes: an address, an @domain, or a subject phrase", () => {
    const p = profile({ mutes: ["@news.example.com", "noreply@example.com", "weekly digest"] });
    expect(isMuted({ fromAddress: "a@news.example.com", subject: "x" }, p)).toBe(true);
    expect(isMuted({ fromAddress: "noreply@example.com", subject: "x" }, p)).toBe(true);
    expect(isMuted({ fromAddress: "b@example.com", subject: "Your Weekly Digest" }, p)).toBe(true);
    expect(isMuted({ fromAddress: "b@example.com", subject: "Weekly" }, p)).toBe(false);
  });
});

describe("Tracker store", () => {
  it("merges by id, keeps your changes across runs, and ranks the view", () => {
    const t = new Tracker(dir());
    expect(t.merge([mail(1), mail(2, { category: "fyi" })], "2026-11-02", 1).added).toBe(2);
    t.act("id1", { action: "move", section: "today" }, "2026-11-02", 2);
    // The next run sees the same mail again: no duplicate, the move stays, the mail fields refresh.
    expect(t.merge([mail(1, { subject: "Subject 1 (updated)" }), mail(3)], "2026-11-03", 3).added).toBe(1);
    const v = t.view("2026-11-03", 4);
    const all = v.sections.flatMap((s) => s.items);
    expect(all).toHaveLength(3);
    expect(v.sections.find((s) => s.id === "today")!.items[0]).toMatchObject({ id: "id1", subject: "Subject 1 (updated)", firstSeen: "2026-11-02", lastSeen: "2026-11-03" });
  });

  it("Got it, snooze (wakes on its day), reopen, and undo in order", () => {
    const t = new Tracker(dir());
    t.merge([mail(1), mail(2)], "2026-11-02", 0);
    const now = Date.UTC(2026, 10, 2, 2);
    t.act("id1", { action: "done" }, "2026-11-02", now);
    t.act("id2", { action: "snooze", until: "2026-11-04" }, "2026-11-02", now);
    let v = t.view("2026-11-02", now);
    expect(v.sections.flatMap((s) => s.items)).toHaveLength(0);
    expect(v.doneToday.map((i) => i.id)).toEqual(["id1"]);
    expect(v.snoozed.map((i) => i.id)).toEqual(["id2"]);
    // On the snooze day it is back on the list.
    expect(t.view("2026-11-04", now + 2 * 86_400_000).sections.flatMap((s) => s.items).map((i) => i.id)).toEqual(["id2"]);
    // Undo the snooze, then the Got it.
    expect(t.undo()?.id).toBe("id2");
    expect(t.undo()?.id).toBe("id1");
    v = t.view("2026-11-02", now);
    expect(v.sections.flatMap((s) => s.items).map((i) => i.id).sort()).toEqual(["id1", "id2"]);
    expect(v.canUndo).toBe(false);
    expect(t.undo()).toBeUndefined();
  });

  it("refuses a snooze to today or the past, and an unknown item", () => {
    const t = new Tracker(dir());
    t.merge([mail(1)], "2026-11-02", 0);
    expect(() => t.act("id1", { action: "snooze", until: "2026-11-02" }, "2026-11-02", 0)).toThrow(/after today/);
    expect(() => t.act("nope", { action: "done" }, "2026-11-02", 0)).toThrow(/no such item/);
  });

  it("a profile save re-ranks; muted mail is counted, not listed", () => {
    const t = new Tracker(dir());
    t.merge([mail(1), mail(2)], "2026-11-02", 0);
    t.setProfile({ vips: [{ email: "P1@Example.com" }], mutes: ["p2@example.com"] });
    const v = t.view("2026-11-02", 0);
    expect(v.sections.find((s) => s.id === "vip")!.items.map((i) => i.id)).toEqual(["id1"]);
    expect(v.muted).toBe(1);
    expect(() => t.setProfile({ vips: [{ email: "not an email" }] })).toThrow();
  });

  it("writes the file 0600 and moves an unreadable file aside instead of starting over on top of it", () => {
    const d = dir();
    const t = new Tracker(d, () => {});
    t.merge([mail(1)], "2026-11-02", 0);
    if (process.platform !== "win32") expect(fs.statSync(path.join(d, "tracker.json")).mode & 0o777).toBe(0o600);
    fs.writeFileSync(path.join(d, "tracker.json"), "{not json");
    expect(t.view("2026-11-02", 0).sections.flatMap((s) => s.items)).toHaveLength(0);
    expect(fs.readdirSync(d).some((n) => n.startsWith("tracker.json.unreadable-"))).toBe(true);
  });

  it("prune drops done items 30 days after closing, and caps the list", () => {
    const now = Date.UTC(2026, 10, 30);
    const items = [tracked({ id: "old", status: "done", closedAt: now - 31 * 86_400_000 }), tracked({ id: "recent", status: "done", closedAt: now - 86_400_000 }), tracked({ id: "open" })];
    expect(prune(items, now).map((i) => i.id)).toEqual(["recent", "open"]);
  });

  it("parseAction accepts only the four actions and the known sections", () => {
    expect(parseAction({ action: "done" })).toEqual({ action: "done" });
    expect(parseAction({ action: "move", section: "" })).toEqual({ action: "move", section: "" });
    expect(parseAction({ action: "move", section: "elsewhere" })).toHaveProperty("error");
    expect(parseAction({ action: "delete" })).toHaveProperty("error");
    expect(parseAction({ action: "snooze" })).toHaveProperty("error");
  });
});

describe("the Slack self-DM summary text", () => {
  it("escapes &, < and > so mail text cannot become a link, mention or channel ping", () => {
    expect(slackText("<!channel> & <https://evil.example|click>")).toBe("&lt;!channel&gt; &amp; &lt;https://evil.example|click&gt;");
    expect(slackText("a\nb")).toBe("a b");
  });

  it("lists every section's items (FYI: the first three), the next meeting and the link", () => {
    const t = new Tracker(dir());
    t.merge([mail(1, { subject: "<@U123> please" }), ...[2, 3, 4, 5].map((n) => mail(n, { category: "fyi" }))], "2026-11-02", 0);
    const list = t.view("2026-11-02", 0);
    const now = Date.UTC(2026, 10, 2, 0, 30);
    const text = digestText({
      date: "2026-11-02",
      list,
      agenda: { source: { server: "s", tool: "t" }, meetings: [{ title: "Stand-up", start: now + 3_600_000, end: now + 4_000_000, location: "", organizer: "", tentative: false }], allDay: [], free: [] },
      tz: "Asia/Singapore",
      now,
      url: "http://127.0.0.1:59552/?view=brief",
    });
    expect(text).toContain("*Daily brief — 2026-11-02*");
    expect(text).toContain("5 open item(s)");
    expect(text).not.toContain("Slack on your list");
    expect(text).toContain("&lt;@U123&gt; please");
    expect(text).not.toContain("<@U123>");
    expect(text).toContain("…and 1 more");
    expect(text).toContain("next 09:30 Stand-up");
    expect(text).toContain("Open in Vault Studio: http://127.0.0.1:59552/?view=brief");
  });

  it("counts open Slack DMs, mentions and threads in the morning DM", () => {
    const t = new Tracker(dir());
    t.merge(
      [
        mail(1, { origin: "slack-dm", fromAddress: "", subject: "DM in DM: cover" }),
        mail(2, { origin: "slack-mention", fromAddress: "", subject: "Mention in #ops: look" }),
        mail(3, { origin: "slack-thread", fromAddress: "", subject: "Thread in #ops: look" }),
      ],
      "2026-11-02",
      0,
    );
    const text = digestText({ date: "2026-11-02", list: t.view("2026-11-02", 0), now: 0 });
    expect(text).toContain("Slack on your list: 1 mention(s) · 1 DM(s) · 1 thread(s)");
  });

  it("reminders: the first at once, one more after two hours, then none", () => {
    const h: BriefHold = { date: "2026-11-02", since: 0, problem: "p", fix: "Sign in to that connector again", attempts: 1, lastAttemptAt: 0, reminders: [] };
    expect(reminderDue(h, 0)).toBe(true);
    h.reminders.push({ at: 0, via: "studio", ok: true });
    expect(reminderDue(h, REMIND_AGAIN_MS - 1)).toBe(false);
    expect(reminderDue(h, REMIND_AGAIN_MS)).toBe(true);
    while (h.reminders.length < MAX_REMINDERS) h.reminders.push({ at: 0, via: "slack", ok: true });
    expect(reminderDue(h, 10 * REMIND_AGAIN_MS)).toBe(false);
    expect(reminderText(h)).toContain("A connector's sign-in expired");
  });
});

describe("keeper decisions", () => {
  const job = (over: Partial<AutomationJob> = {}): AutomationJob =>
    ({ id: "j1", name: "Daily brief", kind: "morning-brief", prompt: "", schedule: { kind: "cron", expr: "30 7 * * 1-5" }, approvalMode: "trust-reads", enabled: true, createdAt: 0, updatedAt: 0, ...over }) as AutomationJob;
  // Monday 2 November 2026, server-local time.
  const at = (h: number, m = 0): number => new Date(2026, 10, 2, h, m).getTime();
  const deps = (over: Partial<KeeperDeps> = {}): KeeperDeps => ({
    listJobs: () => [job()],
    listRuns: () => [],
    runJobNow: () => ({ ok: true }),
    hasBrief: () => false,
    hold: () => undefined,
    today: () => "2026-11-02",
    ...over,
  });
  const run = (startedAt: number, status: AutomationRun["status"] = "error"): AutomationRun => ({ id: "r", ownerKind: "job", ownerId: "j1", trigger: "manual", status, startedAt }) as AutomationRun;

  it("does nothing before the slot, for a disabled job, or once today's brief exists", () => {
    expect(decide(deps(), at(7, 0))).toMatchObject({ run: false, why: "before today's slot" });
    expect(decide(deps(), at(7, 30) + CATCH_UP_GRACE_MS - 1)).toMatchObject({ run: false });
    expect(decide(deps({ listJobs: () => [job({ enabled: false })] }), at(9))).toMatchObject({ run: false, why: "no enabled Daily brief job" });
    expect(decide(deps({ hasBrief: () => true }), at(9))).toMatchObject({ run: false, why: "today's brief exists" });
    // Saturday is not a slot day for 1-5.
    expect(decide(deps(), new Date(2026, 10, 7, 9).getTime())).toMatchObject({ run: false, why: "not scheduled today" });
  });

  it("catches up once when the app opens after the slot and the job has not run today", () => {
    expect(decide(deps(), at(9))).toEqual({ run: true, jobId: "j1", why: "catch-up" });
    expect(decide(deps({ listRuns: () => [run(at(8))] }), at(9))).toMatchObject({ run: false, why: "today's run failed for a reason other than sign-in" });
    expect(decide(deps({ listRuns: () => [run(at(8, 59), "running")] }), at(9))).toMatchObject({ run: false, why: "a run is in progress" });
    // Yesterday's run does not count as today's.
    expect(decide(deps({ listRuns: () => [run(at(8) - 86_400_000, "ok")] }), at(9))).toMatchObject({ run: true, why: "catch-up" });
  });

  it("retries a held summary every 10 minutes, and gives up after the day's cap", () => {
    const hold: BriefHold = { date: "2026-11-02", since: at(7, 30), problem: "p", fix: "Sign in to that connector again", attempts: 1, lastAttemptAt: at(7, 30), reminders: [] };
    const d = deps({ listRuns: () => [run(at(7, 30))], hold: () => hold });
    expect(decide(d, at(7, 39))).toMatchObject({ run: false, why: "waiting before the next try" });
    expect(decide(d, at(7, 40))).toEqual({ run: true, jobId: "j1", why: "held" });
    expect(decide(deps({ listRuns: () => [run(at(7, 30))], hold: () => ({ ...hold, attempts: 60 }) }), at(12))).toMatchObject({ run: false, why: "gave up for today" });
  });
});
