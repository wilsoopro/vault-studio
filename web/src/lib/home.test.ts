/**
 * web/src/lib/home.test.ts — the pure helpers behind the Home view (wave 1,
 * #2): greeting by configured timezone + displayName, agenda parsing from the
 * daily note, and the ring-stat numbers.
 */
import { describe, it, expect } from "vitest";
import {
  agendaFromSections,
  chatTimeLabel,
  countTasks,
  dailyCounts,
  friendlyDate,
  greetingFor,
  greetingLine,
  homeNextStep,
  homeParts,
  hourIn,
  nextAutomation,
  recentChats,
  sameDayCount,
  todayIn,
} from "./home";

// 08:00 in Asia/Singapore (UTC+8, no DST) is 00:00 UTC.
const AT_8AM_UTC8 = new Date("2026-10-09T00:00:00Z");

describe("homeNextStep", () => {
  it("sends the user to setup until it is finished", () => {
    expect(homeNextStep(false)).toEqual({ line: "Finish setup, then start your first chat.", action: "setup", label: "Continue setup" });
  });

  it("offers a chat once setup is finished", () => {
    expect(homeNextStep(true)).toEqual({ line: "Start a chat, or open a project.", action: "chat", label: "Start a chat" });
  });
});

describe("homeParts", () => {
  it("Simple view is the hero, the Setup bar and the recent chats, nothing else", () => {
    expect(homeParts(false)).toEqual(["hero", "setupBar", "pickUp"]);
  });

  it("Show all tools keeps the full workbench and has no recent-chats list", () => {
    expect(homeParts(true)).toEqual(["strip", "hero", "setupBar", "getStarted", "flow", "stats", "intro", "setupLinks", "apps", "today", "dock"]);
  });
});

describe("recentChats", () => {
  const chat = (id: string, updatedAt: number, locked?: boolean) => ({ id, updatedAt, ...(locked ? { locked } : {}) });

  it("lists the newest first and stops at five", () => {
    const sessions = [chat("a", 1), chat("b", 6), chat("c", 3), chat("d", 5), chat("e", 2), chat("f", 4)];
    expect(recentChats(sessions).map((s) => s.id)).toEqual(["b", "d", "f", "c", "e"]);
  });

  it("leaves out locked records and does not reorder its input", () => {
    const sessions = [chat("a", 1), chat("brief", 9, true), chat("b", 2)];
    expect(recentChats(sessions).map((s) => s.id)).toEqual(["b", "a"]);
    expect(sessions.map((s) => s.id)).toEqual(["a", "brief", "b"]);
  });

  it("is empty when there are no chats", () => {
    expect(recentChats([])).toEqual([]);
  });
});

describe("chatTimeLabel", () => {
  it("shows the clock time for a chat used today in the zone", () => {
    // 23:30 UTC on 8 Oct is 07:30 on 9 Oct in Singapore: the same day as 08:00 there.
    expect(chatTimeLabel(Date.parse("2026-10-08T23:30:00Z"), AT_8AM_UTC8, "Asia/Singapore")).toBe("07:30");
  });

  it("shows the day and month for an older chat", () => {
    expect(chatTimeLabel(Date.parse("2026-10-07T03:00:00Z"), AT_8AM_UTC8, "Asia/Singapore")).toBe("7 Oct");
  });

  it("falls back to the runtime zone for an unknown zone", () => {
    expect(chatTimeLabel(Date.parse("2026-08-15T12:00:00Z"), AT_8AM_UTC8, "Not/AZone")).toBe("15 Aug");
  });
});

describe("greeting", () => {
  it("greetingFor splits the day at 12 and 17", () => {
    expect(greetingFor(0)).toBe("Good morning");
    expect(greetingFor(11)).toBe("Good morning");
    expect(greetingFor(12)).toBe("Good afternoon");
    expect(greetingFor(16)).toBe("Good afternoon");
    expect(greetingFor(17)).toBe("Good evening");
    expect(greetingFor(23)).toBe("Good evening");
  });

  it("uses the configured zone, not the browser's", () => {
    expect(hourIn(AT_8AM_UTC8, "Asia/Singapore")).toBe(8);
    expect(hourIn(AT_8AM_UTC8, "UTC")).toBe(0);
    expect(greetingLine(AT_8AM_UTC8, "Asia/Singapore", "Test User")).toBe("Good morning, Test User.");
    expect(greetingLine(new Date("2026-10-09T06:00:00Z"), "Asia/Singapore", "Test User")).toBe("Good afternoon, Test User.");
  });

  it("drops the name cleanly when displayName is unset, and trims it", () => {
    expect(greetingLine(AT_8AM_UTC8, "Asia/Singapore", undefined)).toBe("Good morning.");
    expect(greetingLine(AT_8AM_UTC8, "Asia/Singapore", "   ")).toBe("Good morning.");
    expect(greetingLine(AT_8AM_UTC8, "Asia/Singapore", "  Sam ")).toBe("Good morning, Sam.");
  });

  it("falls back to the browser zone for an unset or invalid timezone", () => {
    // vitest pins TZ=UTC.
    expect(hourIn(AT_8AM_UTC8, undefined)).toBe(0);
    expect(hourIn(AT_8AM_UTC8, "Not/AZone")).toBe(0);
  });

  it("formats today's date in the zone", () => {
    expect(todayIn(new Date("2026-10-08T17:00:00Z"), "Asia/Singapore")).toBe("2026-10-09");
    expect(friendlyDate(AT_8AM_UTC8, "Asia/Singapore")).toBe("Friday, 9 October");
  });
});

describe("daily note", () => {
  const sections = [
    { level: 1, title: "Friday", body: "" },
    { level: 2, title: "Agenda", body: "- 09:00 — Team stand-up\n- [ ] 11:30 - Design review (2 people)\n- no time here\n* 15:00 Focus time" },
    { level: 2, title: "Tasks", body: "- [ ] a\n- [x] b\n- [ ] c" },
  ];
  it("agendaFromSections reads timed lines from an Agenda/Meetings/Schedule section", () => {
    expect(agendaFromSections(sections)).toEqual([
      { time: "09:00", title: "Team stand-up" },
      { time: "11:30", title: "Design review (2 people)" },
      { time: "15:00", title: "Focus time" },
    ]);
    expect(agendaFromSections([{ level: 2, title: "Meetings", body: "- 7:05 Early" }])).toEqual([{ time: "07:05", title: "Early" }]);
    expect(agendaFromSections([{ level: 2, title: "Notes", body: "- 09:00 not agenda" }])).toEqual([]);
  });
  it("countTasks counts open and done checkboxes", () => {
    expect(countTasks("- [ ] a\n- [x] b\n- [X] c\n  - [ ] nested\nnot - [ ] inline")).toEqual({ open: 2, done: 2 });
  });
});

describe("ring stats", () => {
  it("sameDayCount counts timestamps on today's date in the zone", () => {
    const at = (iso: string) => new Date(iso).getTime();
    // Singapore 2026-10-09 runs 2026-10-08T16:00Z .. 2026-10-09T16:00Z.
    const ts = [at("2026-10-08T15:59:00Z"), at("2026-10-08T16:01:00Z"), at("2026-10-09T10:00:00Z"), at("2026-10-09T16:30:00Z")];
    expect(sameDayCount(ts, AT_8AM_UTC8, "Asia/Singapore")).toBe(2);
  });
  it("dailyCounts buckets the last N days, oldest first", () => {
    const at = (iso: string) => new Date(iso).getTime();
    const ts = [at("2026-10-09T01:00:00Z"), at("2026-10-09T02:00:00Z"), at("2026-10-07T01:00:00Z")];
    expect(dailyCounts(ts, AT_8AM_UTC8, "Asia/Singapore", 4)).toEqual([0, 1, 0, 2]);
  });
  it("nextAutomation picks the soonest enabled job", () => {
    const jobs = [
      { id: "a", name: "Off", enabled: false, schedule: { kind: "every" as const, minutes: 1 } },
      { id: "b", name: "Hourly", enabled: true, schedule: { kind: "cron" as const, expr: "0 * * * *" } },
      { id: "c", name: "Ten", enabled: true, schedule: { kind: "every" as const, minutes: 10 } },
    ];
    const n = nextAutomation(jobs, AT_8AM_UTC8);
    expect(n?.id).toBe("c");
    expect(n?.at.getTime()).toBe(AT_8AM_UTC8.getTime() + 10 * 60_000);
    expect(nextAutomation([jobs[0]!], AT_8AM_UTC8)).toBeUndefined();
  });
});
