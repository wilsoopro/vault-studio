/**
 * server/calendar-hub/reminders.test.ts — quiet hours (D6), exactly-once
 * delivery (D7) and the kill switch (D8), under a fake clock with a fake
 * desktop notifier. The hub is built directly (createCalendarHub) on a temp
 * folder, fed by a Site rhythm source (synthetic patterns, neutral zones).
 *
 *  - each reminder fires exactly once over 3 ticks, and again not at all
 *    from a fresh hub instance on the same files;
 *  - nothing fires at 07:30 Europe/London with a 09:00-17:00 schedule; it
 *    fires at 09:00 (marked late) while the event has not ended;
 *  - nothing fires under the kill switch and the ledger stays empty; it
 *    fires once after the switch is released;
 *  - an event that already ended is never notified;
 *  - a moved event (new start) is reminded again;
 *  - the Slack channel goes only through the Daily brief's self-DM post.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { leadFireAt, type FiredReminder } from "../../shared/calendar-hub.js";
import { ConfigSchema, type HubRhythmPattern, type HubRule, type SseEvent } from "../../shared/types.js";
import { createCalendarHub, type CreateCalendarHubDeps } from "./api.js";
import { dueReminders, eventEndOf, LEDGER_MAX, quietAt, reminderKey, ReminderLedger, type RemindableEvent } from "./reminders.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-rem-"));
  dirs.push(d);
  return d;
}

const ALL_DAY = { workDays: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "23:59" };
const daily = (title: string, start: string, end: string): HubRhythmPattern => ({ id: "p1", title, kind: "review", start, end, repeat: { type: "weekly", days: [1, 2, 3, 4, 5, 6, 7], everyWeeks: 1 } });
const remind30: HubRule = { id: "site-30m", name: "Site 30m", enabled: true, when: { layers: ["site"] }, importance: "high", reminders: ["30m"] };

interface Harness {
  dir: string;
  clock: { t: number };
  config: CreateCalendarHubDeps["config"];
  shown: { title: string; body: string }[];
  nudges: SseEvent[];
  make: () => ReturnType<typeof createCalendarHub>;
}

function harness(o: { tz: string; schedule?: typeof ALL_DAY | { workDays: number[]; start: string; end: string }; pattern: HubRhythmPattern; rules?: HubRule[]; killSwitch?: boolean; at: string; brief?: CreateCalendarHubDeps["brief"]; slack?: boolean }): Harness {
  const dir = tmp();
  const clock = { t: Date.parse(o.at) };
  const config = ConfigSchema.parse({
    workspaceRoots: [dir],
    timezone: o.tz,
    schedule: o.schedule ?? ALL_DAY,
    killSwitch: o.killSwitch ?? false,
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    calendarHub: {
      sources: [{ kind: "rhythm", id: "site-1", label: "Site", layer: "site", enabled: true, patterns: [o.pattern] }],
      rules: o.rules ?? [remind30],
      notify: { desktop: true, browser: true, slack: o.slack ?? false },
    },
  });
  const shown: { title: string; body: string }[] = [];
  const nudges: SseEvent[] = [];
  const make = () =>
    createCalendarHub({
      config,
      paths: { calendarHubDir: path.join(dir, "calendar-hub") },
      calendar: { readRange: async () => ({ ok: false, status: 400, error: "no calendar in this test" }), draftBriefForEvent: async () => undefined },
      secretsFile: path.join(dir, "secrets.json"),
      secrets: [],
      persist: () => undefined,
      broadcast: (_s, ev) => void nudges.push(ev),
      log: () => undefined,
      now: () => new Date(clock.t),
      desktopNotifier: async (n) => {
        shown.push(n);
        return { ok: true, detail: "" };
      },
      ...(o.brief ? { brief: o.brief } : {}),
    });
  return { dir, clock, config, shown, nudges, make };
}

function ledgerOf(h: Harness): FiredReminder[] {
  const f = path.join(h.dir, "calendar-hub", "reminders.json");
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")) as { fired: FiredReminder[] }).fired : [];
}

describe("quietAt (D6)", () => {
  const s = { start: "09:00", end: "17:00" };
  it("is quiet outside [start, end) local time, every day of the week", () => {
    // 14 June 2027 is a Monday; London is on BST (UTC+1).
    expect(quietAt(Date.parse("2027-06-14T06:30:00Z"), s, "Europe/London")).toBe(true); // 07:30
    expect(quietAt(Date.parse("2027-06-14T08:00:00Z"), s, "Europe/London")).toBe(false); // 09:00
    expect(quietAt(Date.parse("2027-06-14T15:59:00Z"), s, "Europe/London")).toBe(false); // 16:59
    expect(quietAt(Date.parse("2027-06-14T16:00:00Z"), s, "Europe/London")).toBe(true); // 17:00
    expect(quietAt(Date.parse("2027-06-13T10:00:00Z"), s, "Europe/London")).toBe(false); // Sunday 11:00: workDays do not apply
  });
});

describe("dueReminders (D7)", () => {
  const ev = (i: number, over: Partial<RemindableEvent> = {}): RemindableEvent => ({
    id: `e${String(i).padStart(15, "0")}`,
    title: `Event ${i}`,
    start: Date.parse("2027-06-14T10:00:00Z") + i * 60_000,
    end: Date.parse("2027-06-14T11:00:00Z") + i * 60_000,
    allDay: false,
    reminders: [{ lead: "30m", fireAt: Date.parse("2027-06-14T09:30:00Z") + i * 60_000 }],
    ...over,
  });
  const none = { has: () => false };
  it("delivers at most 10 per tick, oldest first; the rest wait", () => {
    const events = Array.from({ length: 12 }, (_, i) => ev(i));
    const r = dueReminders(events, Date.parse("2027-06-14T09:45:00Z"), "UTC", { start: "00:00", end: "23:59" }, none);
    expect(r.due).toHaveLength(10);
    expect(r.due[0]!.event.id).toBe(events[0]!.id);
    expect(r.waiting).toBe(2);
    expect(r.due[0]!.key).toBe(reminderKey(events[0]!.id, "30m", events[0]!.start));
  });
  it("skips cancelled, ended and already-fired ones; marks late ones", () => {
    const now = Date.parse("2027-06-14T10:30:00Z");
    const fired = new Set([reminderKey(ev(2).id, "30m", ev(2).start)]);
    const r = dueReminders([ev(0), ev(1, { canceled: true }), ev(2), ev(3, { end: Date.parse("2027-06-14T10:30:00Z") })], now, "UTC", { start: "00:00", end: "23:59" }, fired);
    expect(r.due.map((d) => d.event.id)).toEqual([ev(0).id]);
    expect(r.due[0]!.late).toBe(true);
  });
});

describe("ReminderLedger", () => {
  it("keeps the newest 1000 and drops entries older than 60 days; an unreadable file is moved aside", () => {
    const dir = tmp();
    const file = path.join(dir, "reminders.json");
    const l = new ReminderLedger(file, () => undefined);
    const now = Date.parse("2027-06-14T00:00:00Z");
    const entry = (i: number, firedAt: number): FiredReminder => ({ key: `k${i}`, eventId: "e", title: "t", lead: "30m", eventStart: 0, fireAt: 0, firedAt, channels: {} });
    // A full ledger on disk (plus one entry past 60 days), then one more reminder.
    const seeded = [entry(-1, now - 61 * 86_400_000), ...Array.from({ length: LEDGER_MAX }, (_, i) => entry(i, now + i))];
    fs.writeFileSync(file, JSON.stringify({ version: 1, fired: seeded }));
    l.record(entry(LEDGER_MAX, now + LEDGER_MAX), now + LEDGER_MAX);
    const fresh = new ReminderLedger(file, () => undefined);
    expect(fresh.list()).toHaveLength(LEDGER_MAX);
    expect(fresh.has("k-1")).toBe(false);
    expect(fresh.has("k0")).toBe(false);
    expect(fresh.has(`k${LEDGER_MAX}`)).toBe(true);
    fs.writeFileSync(file, "{not json");
    expect(new ReminderLedger(file, () => undefined).list()).toEqual([]);
    expect(fs.readdirSync(dir).some((f) => f.startsWith("reminders.json.unreadable-"))).toBe(true);
  });

  it("keeps an entry until its event ends: an 8w lead on a 5-day all-day leave fires exactly once", () => {
    const l = new ReminderLedger(path.join(tmp(), "reminders.json"), () => undefined);
    const day = 86_400_000;
    const schedule = { start: "09:00", end: "17:00" };
    const S = Date.parse("2027-03-01T00:00:00Z"); // all-day leave, Mon 1 to Fri 5 March
    const leave: RemindableEvent = { id: "a".repeat(16), title: "Annual leave", start: S, end: S + 5 * day, allDay: true, date: "2027-03-01", reminders: [] };
    leave.reminders = [{ lead: "8w", fireAt: leadFireAt("8w", leave, "UTC")! }];
    const other = (t: number): RemindableEvent => ({ id: "b".repeat(16), title: "Other", start: t + 10 * 60_000, end: t + 40 * 60_000, allDay: false, reminders: [{ lead: "30m", fireAt: t - 20 * 60_000 }] });
    let leaveFires = 0;
    const tickAt = (t: number, events: RemindableEvent[]) => {
      for (const d of dueReminders(events, t, "UTC", schedule, l).due) {
        l.record({ key: d.key, eventId: d.event.id, title: d.event.title, lead: d.lead, eventStart: d.event.start, eventEnd: eventEndOf(d.event), fireAt: d.fireAt, firedAt: t, channels: {} }, t);
        if (d.event.id === leave.id) leaveFires++;
      }
    };
    tickAt(S - 56 * day + 9 * 3_600_000, [leave]); // 8 weeks before, 09:00
    const day5 = S + 4 * day + 10 * 3_600_000; // Fri 5 March 10:00: the leave is still running, 60+ days after it fired
    tickAt(day5, [leave, other(day5)]); // another reminder is recorded, so the ledger prunes
    tickAt(day5 + 60_000, [leave]);
    expect(leaveFires).toBe(1);
    expect(l.has(reminderKey(leave.id, "8w", leave.start))).toBe(true);
    // Once the leave has ended, the next prune drops it (it is past 60 days).
    const after = S + 5 * day + 10 * 3_600_000;
    tickAt(after, [other(after)]);
    expect(l.has(reminderKey(leave.id, "8w", leave.start))).toBe(false);
  });
});

describe("the hub's reminder tick under a fake clock", () => {
  it("fires each reminder exactly once over 3 ticks, and not again from a fresh instance on the same files", async () => {
    const h = harness({ tz: "UTC", pattern: daily("Weekly review", "10:00", "11:00"), at: "2027-06-14T09:29:00Z" });
    const hub = h.make();
    expect((await hub.tick()).fired).toEqual([]);
    expect(h.shown).toEqual([]);

    h.clock.t = Date.parse("2027-06-14T09:30:00Z");
    const first = await hub.tick();
    expect(first.fired).toHaveLength(1);
    expect(first.fired[0]).toMatchObject({ title: "Weekly review", lead: "30m", eventStart: Date.parse("2027-06-14T10:00:00Z"), eventEnd: Date.parse("2027-06-14T11:00:00Z"), channels: { desktop: { ok: true } } });
    expect(first.fired[0]!.late).toBeUndefined();
    h.clock.t = Date.parse("2027-06-14T09:31:00Z");
    expect((await hub.tick()).fired).toEqual([]);
    h.clock.t = Date.parse("2027-06-14T09:45:00Z");
    expect((await hub.tick()).fired).toEqual([]);
    expect(h.shown).toEqual([{ title: "Reminder: Weekly review", body: "10:00 Mon 14 Jun" }]);
    expect(h.nudges.filter((n) => n.type === "calendar-hub" && n.what === "reminder")).toHaveLength(1);

    // Studio restarts: a new instance reads the same ledger.
    h.clock.t = Date.parse("2027-06-14T09:50:00Z");
    const again = h.make();
    expect((await again.tick()).fired).toEqual([]);
    expect(h.shown).toHaveLength(1);
    expect(ledgerOf(h)).toHaveLength(1);
    expect(ledgerOf(h)[0]!.channels.desktop).toEqual({ ok: true, detail: "" });
  });

  it("fires nothing at 07:30 Europe/London with a 09:00-17:00 schedule, then fires at 09:00 (late)", async () => {
    const h = harness({ tz: "Europe/London", schedule: { workDays: [1, 2, 3, 4, 5], start: "09:00", end: "17:00" }, pattern: daily("Early briefing", "08:00", "10:00"), at: "2027-06-14T06:30:00Z" });
    const hub = h.make();
    expect((await hub.tick()).fired).toEqual([]);
    expect(hub.remindersView(undefined).waiting).toBe(1);
    h.clock.t = Date.parse("2027-06-14T07:59:00Z"); // 08:59 BST
    expect((await hub.tick()).fired).toEqual([]);
    h.clock.t = Date.parse("2027-06-14T08:00:00Z"); // 09:00 BST
    const fired = (await hub.tick()).fired;
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ title: "Early briefing", late: true });
    h.clock.t = Date.parse("2027-06-14T08:01:00Z");
    expect((await hub.tick()).fired).toEqual([]);
    expect(h.shown).toHaveLength(1);
  });

  it("does nothing under the kill switch (the ledger stays empty) and fires once after it is released", async () => {
    const h = harness({ tz: "UTC", pattern: daily("Safety walk", "10:00", "11:00"), at: "2027-06-14T09:40:00Z", killSwitch: true });
    const hub = h.make();
    // A manual sync still reads the sources (D8).
    await hub.syncAll();
    expect(hub.eventsBetween(Date.parse("2027-06-14T00:00:00Z"), Date.parse("2027-06-15T00:00:00Z"), "UTC")).toHaveLength(1);
    expect(await hub.tick()).toEqual({ ran: false, synced: false, fired: [] });
    expect(await hub.deliverDue()).toEqual([]);
    expect(h.shown).toEqual([]);
    expect(fs.existsSync(path.join(h.dir, "calendar-hub", "reminders.json"))).toBe(false);

    h.config.killSwitch = false;
    h.clock.t = Date.parse("2027-06-14T09:41:00Z");
    expect((await hub.tick()).fired).toHaveLength(1);
    h.clock.t = Date.parse("2027-06-14T09:42:00Z");
    expect((await hub.tick()).fired).toEqual([]);
    expect(h.shown).toHaveLength(1);
    expect(ledgerOf(h)).toHaveLength(1);
  });

  it("never notifies an event that already ended; one still running is notified late", async () => {
    const ended = harness({ tz: "UTC", pattern: daily("Early huddle", "08:00", "08:30"), at: "2027-06-14T09:00:00Z" });
    expect((await ended.make().tick()).fired).toEqual([]);
    expect(ended.shown).toEqual([]);
    expect(ledgerOf(ended)).toEqual([]);

    const running = harness({ tz: "UTC", pattern: daily("Long review", "08:00", "10:00"), at: "2027-06-14T09:00:00Z" });
    const fired = (await running.make().tick()).fired;
    expect(fired).toHaveLength(1);
    expect(fired[0]!.late).toBe(true);
  });

  it("reminds a moved event again (a new start is a new key)", async () => {
    const h = harness({ tz: "UTC", pattern: daily("Ops review", "10:00", "11:00"), at: "2027-06-14T09:30:00Z" });
    const hub = h.make();
    expect((await hub.tick()).fired).toHaveLength(1);
    const src = h.config.calendarHub.sources[0]!;
    if (src.kind !== "rhythm") throw new Error("rhythm source expected");
    src.patterns = [{ ...src.patterns[0]!, start: "10:15" }];
    await hub.syncAll();
    h.clock.t = Date.parse("2027-06-14T09:45:00Z");
    const moved = (await hub.tick()).fired;
    expect(moved).toHaveLength(1);
    expect(moved[0]!.eventStart).toBe(Date.parse("2027-06-14T10:15:00Z"));
    expect(h.shown).toHaveLength(2);
  });

  it("posts the Slack reminder only through the Daily brief's self-DM, with Slack-escaped text", async () => {
    const posted: string[] = [];
    const brief = {
      postToSelfDm: async (text: string) => {
        posted.push(text);
        return { at: 0, ok: true, detail: "" };
      },
      digestTarget: () => ({ ok: true as const }),
    };
    const h = harness({ tz: "UTC", pattern: daily("Review <b>&</b> plan", "10:00", "11:00"), at: "2027-06-14T09:30:00Z", brief, slack: true });
    const fired = (await h.make().tick()).fired;
    expect(fired[0]!.channels.slack).toEqual({ ok: true, detail: "posted to your Slack DM" });
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain("Review &lt;b&gt;&amp;&lt;/b&gt; plan");
    expect(posted[0]).not.toContain("<b>");

    // No self-DM set: nothing is posted, the failure is recorded, the desktop still shows.
    const none = { postToSelfDm: brief.postToSelfDm, digestTarget: () => ({ ok: false as const, problem: "no self-DM is set" }) };
    const h2 = harness({ tz: "UTC", pattern: daily("Review", "10:00", "11:00"), at: "2027-06-14T09:30:00Z", brief: none, slack: true });
    const f2 = (await h2.make().tick()).fired;
    expect(f2[0]!.channels).toEqual({ desktop: { ok: true, detail: "" }, slack: { ok: false, detail: "no self-DM is set" } });
    expect(posted).toHaveLength(1);
  });
});
