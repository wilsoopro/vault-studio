/**
 * server/calendar-hub/tasks.test.ts — the Tasks layer (D16) from a real
 * Daily brief tracked list: a snoozed item shows on its snooze day, an open
 * item in From VIPs / Needs you today shows today, everything else stays
 * off the agenda. Synthetic data only.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BriefItem } from "../../shared/types.js";
import { Tracker } from "../brief/tracker.js";
import { taskTitle, tasksEvents, TASK_TITLE_MAX } from "./tasks.js";

const tmp: string[] = [];
afterEach(() => {
  while (tmp.length) fs.rmSync(tmp.pop()!, { recursive: true, force: true });
});
function tracker(): Tracker {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-tasks-"));
  tmp.push(d);
  return new Tracker(d, () => {});
}
function mail(n: number, over: Partial<BriefItem> = {}): BriefItem {
  return { id: `id${n}`, category: "needs-action", from: `Person ${n}`, fromAddress: `p${n}@example.com`, subject: `Subject ${n}`, received: "", note: "", suspicious: false, ...over };
}

const TODAY = "2027-03-05";
const NOW = Date.parse("2027-03-05T10:00:00Z");
const opts = { sourceId: "tasks-1", layer: "tasks" as const, tz: "UTC" };

describe("tasksEvents", () => {
  it("a snoozed item is an all-day task on its snooze day; vip/today items are tasks today; the rest are not shown", () => {
    const t = tracker();
    t.merge([mail(1), mail(2), mail(3, { category: "fyi" }), mail(4), mail(5, { subject: "Rota swap ASAP" })], TODAY, NOW);
    t.act("id1", { action: "snooze", until: "2027-03-10" }, TODAY, NOW);
    t.act("id2", { action: "move", section: "vip" }, TODAY, NOW);
    const evs = tasksEvents(t.view(TODAY, NOW), TODAY, opts);
    const rows = evs.map((e) => [e.title, e.date, e.endDate, e.kind, e.layer, e.allDay]);
    expect(rows.slice(0, 2).sort()).toEqual([
      ["Task: Rota swap ASAP", TODAY, "2027-03-06", "task", "tasks", true],
      ["Task: Subject 2", TODAY, "2027-03-06", "task", "tasks", true],
    ]);
    expect(rows[2]).toEqual(["Task: Subject 1", "2027-03-10", "2027-03-11", "task", "tasks", true]);
    expect(evs[2]).toMatchObject({ start: Date.parse("2027-03-10T00:00:00Z"), end: Date.parse("2027-03-11T00:00:00Z"), body: "Snoozed on your Daily brief list until this day.", organizer: "", attendees: 0 });
    // No sender name or address is kept.
    expect(JSON.stringify(evs)).not.toMatch(/Person \d|example\.com/);
    // Stable ids, distinct per item.
    expect(tasksEvents(t.view(TODAY, NOW), TODAY, opts).map((e) => e.id)).toEqual(evs.map((e) => e.id));
    expect(new Set(evs.map((e) => e.id)).size).toBe(3);

    // On its snooze day the item is open again: it shows only if it ranks into vip/today.
    const later = tasksEvents(t.view("2027-03-10", NOW + 5 * 86_400_000), "2027-03-10", opts);
    expect(later.find((e) => e.title === "Task: Subject 1")).toBeUndefined();
  });

  it("muted snoozed items stay hidden; titles are single-lined and capped at 120", () => {
    const t = tracker();
    t.merge([mail(1, { fromAddress: "noreply@example.com" })], TODAY, NOW);
    t.act("id1", { action: "snooze", until: "2027-03-08" }, TODAY, NOW);
    t.setProfile({ mutes: ["noreply@example.com"] });
    expect(tasksEvents(t.view(TODAY, NOW), TODAY, opts)).toEqual([]);
    const long = taskTitle(`Line one\nline two ${"x".repeat(300)}`);
    expect(long.startsWith("Task: Line one line two")).toBe(true);
    expect(long).toHaveLength(TASK_TITLE_MAX);
    expect(taskTitle("")).toBe("Task: (no subject)");
  });
});
