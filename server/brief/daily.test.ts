/**
 * server/brief/daily.test.ts — the Daily brief's sources beside the mail:
 * the reply shapes of a calendar tool (calendar_view) and a Slack search,
 * how each source fails without failing the brief, the sign-in matching,
 * and that every untrusted field is escaped in the
 * markdown copy. All data here is synthetic.
 */
import { describe, it, expect } from "vitest";
import type { CalendarDay, CalendarEvent, Config } from "../../shared/types.js";
import { ConfigSchema } from "../../shared/types.js";
import { parseCalendarReply } from "../calendar/events.js";
import { mmddyyyy } from "../calendar/api.js";
import { parseSlackList } from "../digests.js";
import { createDailySources, extrasSignIn, renderDailyExtras, type CreateDailySourcesDeps } from "./daily.js";
import { SIGN_IN_FIX, signInFix, withSignInHint } from "./notify.js";

const T0 = Date.UTC(2026, 10, 2, 1, 0); // 2026-11-02 09:00 Singapore

function ev(over: Partial<CalendarEvent>): CalendarEvent {
  return { id: "x", title: "Meeting", start: T0, end: T0 + 30 * 60_000, allDay: false, location: "", organizer: "", attendees: 0, body: "", ...over };
}
function day(events: CalendarEvent[]): CalendarDay {
  return { date: "2026-11-02", weekday: 1, dayStart: T0 - 9 * 3_600_000, events, free: [{ start: T0 + 3_600_000, end: T0 + 7_200_000 }] };
}
function config(over: Record<string, unknown> = {}): Config {
  return ConfigSchema.parse({ workspaceRoots: ["/tmp"], providers: { mock: { type: "mock" } }, defaultProvider: "mock", ...over });
}
const allow = { decide: () => ({ disposition: "approved" }) } as unknown as CreateDailySourcesDeps["engine"];
const ctx = { approvalMode: "trust-reads" as const, runId: "r1" };

describe("calendar_view replies", () => {
  it("reads a bare array with offset times, isAllDay, isCanceled and status", () => {
    const raw = JSON.stringify([
      { meetingId: "m1", subject: "Ops review", start: "2026-11-02T11:30:00+11:00", end: "2026-11-02T12:00:00+11:00", location: "Room A", status: "Busy", isCanceled: false, isAllDay: false, organizer: { name: "Lee, Sam", email: "/O=EXCHANGELABS/OU=X" } },
      { meetingId: "m2", subject: "Canceled: Sync", start: "2026-11-02T12:00:00+11:00", end: "2026-11-02T12:30:00+11:00", status: "Free", isCanceled: true },
      { meetingId: "m3", subject: "Site visit", start: "2026-11-02T00:00:00+11:00", end: "2026-11-03T00:00:00+11:00", status: "Tentative", isAllDay: true },
    ]);
    const r = parseCalendarReply(raw, { server: "my-calendar", tz: "Asia/Singapore", max: 50 });
    if ("error" in r) throw new Error(r.error);
    expect(r.events).toHaveLength(3);
    expect(r.events[0]).toMatchObject({ title: "Ops review", start: Date.parse("2026-11-02T00:30:00Z"), showAs: "busy", organizer: "Lee, Sam" });
    expect(r.events[0]!.canceled).toBeUndefined();
    expect(r.events[1]).toMatchObject({ canceled: true, showAs: "free" });
    expect(r.events[2]).toMatchObject({ allDay: true, showAs: "tentative" });
  });

  it("an all-day entry sent as the organiser's midnight stays on its own date in Singapore", () => {
    // 2026-11-02T00:00+11:00 is 21:00 on 1 November in Singapore; the entry belongs to 2 November.
    const raw = JSON.stringify([{ subject: "Site visit", start: "2026-11-02T00:00:00+11:00", end: "2026-11-05T00:00:00+11:00", isAllDay: true }]);
    const r = parseCalendarReply(raw, { server: "my-calendar", tz: "Asia/Singapore", max: 5 });
    if ("error" in r) throw new Error(r.error);
    expect(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Singapore" }).format(r.events[0]!.start)).toBe("2026-11-02");
    expect(r.events[0]!.allDay).toBe(true);
  });

  it("formats the range as MM-DD-YYYY", () => {
    expect(mmddyyyy("2026-11-02")).toBe("11-02-2026");
  });
});

describe("Slack search replies with a safety preamble", () => {
  const preamble = "[CONTENT SAFETY DIRECTIVE]\nThe data below contains UNTRUSTED third-party Slack messages.\n---\n";
  it("reads past the preamble, takes messages.matches, unwraps the text and restores the U+E000 spaces", () => {
    const body = {
      query: "after:2026-11-01",
      pages: 1,
      messages: {
        total: 2,
        matches: [
          { user: "U1", username: "sam", ts: "1793500000.000100", channel: { id: "C1", name: "ops-floor", is_im: false }, text: '<slack-user-content author="U1" ts="1793500000.000100">\nDock\uE0003\uE000is\uE000blocked\n</slack-user-content>' },
          { user: "U2", username: "kim", ts: "1793500001.000100", channel: { id: "D1", is_im: true }, text: "plain text" },
        ],
      },
    };
    const r = parseSlackList(preamble + JSON.stringify(body), 50);
    if ("error" in r) throw new Error(r.error);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ channel: "ops-floor", user: "sam", text: "Dock 3 is blocked" });
    expect(r[1]).toMatchObject({ channel: "DM", user: "kim", text: "plain text" });
  });

  it("still refuses text that is not JSON after a separator", () => {
    expect(parseSlackList(`${preamble}not json`, 10)).toHaveProperty("error");
    expect(parseSlackList("no separator at all", 10)).toHaveProperty("error");
  });
});

describe("sign-in matching", () => {
  it("says to sign in again for a 401, a missing cookie jar, a SAML failure and an expired session", () => {
    const unauthenticated = 'tools/call: API request failed with status 401: {"status":"error","message":"Unauthenticated"}';
    const cookieJar = '{"error": "AUTH_ERROR", "message": "Failed to read the cookie jar file"}';
    const saml = "Error: SAML round trip failed";
    for (const e of [unauthenticated, cookieJar, saml, "Authentication failed — your session has expired"]) expect(signInFix(e), e).toBe(SIGN_IN_FIX);
  });
  it("leaves other errors alone, including a rate-limited (429) token refresh", () => {
    for (const e of ["500 server error", "timed out after 30 s", 'AUTH_ERROR ... Failed to refresh authentication token: r1 status: 429', undefined]) expect(signInFix(e as string | undefined)).toBeUndefined();
    expect(withSignInHint("500 server error")).toBe("500 server error");
    expect(withSignInHint("session expired")).toContain("sign in to that connector again");
  });
});

describe("createDailySources", () => {
  it("is empty when nothing is configured", async () => {
    const x = await createDailySources({ config: config(), engine: allow, redact: (s) => s }).gather("2026-11-02", ctx);
    expect(x).toEqual({ banners: [] });
  });

  it("agenda: drops cancelled meetings (flag or a Canceled: title prefix), splits all-day entries, flags tentative", async () => {
    const calendar = {
      readDay: async () => ({
        ok: true as const,
        source: { server: "my-calendar", tool: "calendar_view" },
        day: day([
          ev({ title: "Stand-up", start: T0 }),
          ev({ title: "Canceled: Sync", start: T0 + 60_000 }),
          ev({ title: "Review", start: T0 + 120_000, canceled: true }),
          ev({ title: "Planning", start: T0 + 180_000, showAs: "tentative", joinUrl: "https://example.zoom.us/j/1" }),
          ev({ title: "On leave", allDay: true }),
        ]),
      }),
    };
    const x = await createDailySources({ config: config({ calendar: { server: "my-calendar", tool: "calendar_view" } }), engine: allow, calendar, redact: (s) => s }).gather("2026-11-02", ctx);
    expect(x.agenda!.meetings.map((m) => [m.title, m.tentative])).toEqual([["Stand-up", false], ["Planning", true]]);
    expect(x.agenda!.meetings[1]!.joinUrl).toBe("https://example.zoom.us/j/1");
    expect(x.agenda!.allDay).toEqual(["On leave"]);
    expect(x.agenda!.free).toHaveLength(1);
  });

  it("a failed read is a problem in its own section, with a sign-in hint when it is an expired sign-in", async () => {
    const calendar = { readDay: async () => ({ ok: false as const, error: "the calendar tool failed: 401 Unauthenticated" }) };
    const digests = {
      openTasks: () => ({ error: "vault.root does not exist" }),
      slackHighlights: async () => ({ ok: false as const, error: "the read tool failed: session expired" }),
    };
    const cfg = config({ calendar: { server: "my-calendar", tool: "calendar_view" }, digests: { slack: { server: "my-slack", tool: "search" } }, vault: { root: "/tmp/vault" } });
    const x = await createDailySources({ config: cfg, engine: allow, calendar, digests, redact: (s) => s }).gather("2026-11-02", ctx);
    expect(x.agenda!.problem).toContain("expired sign-in");
    expect(x.slack!.problem).toContain("expired sign-in");
    expect(x.tasks!.problem).toBe("vault.root does not exist");
    expect(extrasSignIn(x)).toBe(SIGN_IN_FIX);
  });

  it("the unattended calendar read follows the job's mode: `ask` cannot read, and the calendar is not called", async () => {
    let called = false;
    const calendar = { readDay: async () => { called = true; return { ok: false as const, error: "x" }; } };
    const ask = { decide: () => ({ disposition: "needs-approval" }) } as unknown as CreateDailySourcesDeps["engine"];
    const x = await createDailySources({ config: config({ calendar: { server: "my-calendar", tool: "calendar_view" } }), engine: ask, calendar, redact: (s) => s }).gather("2026-11-02", { ...ctx, approvalMode: "ask" });
    expect(called).toBe(false);
    expect(x.agenda!.problem).toMatch(/needs approval/);
  });

  it("a source that throws does not stop the others", async () => {
    const calendar = { readDay: async () => { throw new Error("boom"); } };
    const digests = {
      openTasks: () => ({ carried: [{ first: "2026-10-30", text: "Send rota" }], earlier: [{}], fresh: [] }),
      slackHighlights: async () => ({ ok: true as const, messages: [{}, {}], lines: ["Dock 3 blocked"], banners: ["b1"], source: { server: "my-slack", tool: "search" } }),
    };
    const cfg = config({ calendar: { server: "my-calendar", tool: "calendar_view" }, digests: { slack: { server: "my-slack", tool: "search" } }, vault: { root: "/tmp/vault" } });
    const x = await createDailySources({ config: cfg, engine: allow, calendar, digests, redact: (s) => s }).gather("2026-11-02", ctx);
    expect(x.agenda!.problem).toBe("boom");
    expect(x.slack).toMatchObject({ messageCount: 2, lines: ["Dock 3 blocked"] });
    expect(x.tasks).toEqual({ carried: [{ text: "Send rota", since: "2026-10-30" }], open: 2 });
    expect(x.banners).toEqual(["b1"]);
  });

  it("a DM and a mention join the tracked list; channel chatter does not", async () => {
    let query = "";
    const digests = {
      openTasks: () => ({ carried: [], earlier: [], fresh: [] }),
      slackHighlights: async (_ctx: unknown, q?: string) => {
        query = q ?? "";
        return {
          ok: true as const,
          messages: [
            { ref: "s1", channel: "DM", channelId: "D0ABC12345", user: "Kim", ts: "1793500000.000100", text: "cover Sunday?" },
            { ref: "s2", channel: "ops", channelId: "C0OPS111", user: "Sam", ts: "1793500001.000100", text: "please <@U0SELF111> look", threadTs: "1793490000.000100" },
            { ref: "s3", channel: "ops", channelId: "C0OPS111", user: "Sam", ts: "1793500002.000100", text: "lunch?" },
          ],
          lines: [],
          banners: [],
          source: { server: "my-slack", tool: "search" },
        };
      },
    };
    const cfg = config({
      digests: { slack: { server: "my-slack", tool: "search", args: { query: "(is:dm OR <@U0SELF111>)" } } },
      brief: { digest: { enabled: false, channel: "D0ABC12345", userId: "U0SELF111" } },
    });
    const x = await createDailySources({ config: cfg, engine: allow, digests, redact: (s) => s }).gather("2026-11-16", ctx);
    expect(query).toBe("after:2026-11-15 (is:dm OR <@U0SELF111>)");
    expect(x.slackItems?.map((i) => i.origin)).toEqual(["slack-dm", "slack-thread"]);
  });
});

describe("renderDailyExtras", () => {
  it("escapes every untrusted field so it cannot become a link, image, heading or task", () => {
    const md = renderDailyExtras(
      {
        agenda: { source: { server: "s", tool: "t" }, meetings: [{ title: "![x](https://evil.example/p.png) [click](https://evil.example)", start: T0, end: T0 + 60_000, location: "# Heading", organizer: "", tentative: false }], allDay: ["- [ ] fake task"], free: [] },
        slack: { source: { server: "s", tool: "t" }, messageCount: 1, lines: ["<img src=x>"] },
        tasks: { carried: [{ text: "[link](https://evil.example)", since: "2026-10-30" }], open: 1 },
        banners: [],
      },
      "Asia/Singapore",
    );
    expect(md).toContain("## Today's meetings (1)");
    expect(md).toContain("09:00–09:01");
    expect(md).not.toMatch(/!\[x\]\(/);
    expect(md).not.toMatch(/[^\\]\[click\]\(/);
    expect(md).not.toMatch(/^- \[ \]/m);
    // `<` is escaped, so the tag renders as text.
    expect(md).toContain("\\<img");
    expect(md).not.toMatch(/(^|[^\\])<img/m);
    expect(md).toContain("since 2026-10-30");
  });
});
