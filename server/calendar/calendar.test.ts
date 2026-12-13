/**
 * server/calendar/calendar.test.ts — wave 5 (#13): the Calendar view's week
 * read through a calendar MCP, and the per-meeting prep brief, over HTTP
 * through createApp with the fake-calendar MCP fixture
 * (e2e/fixtures/mcp/fake-calendar.mjs) and the mock provider.
 *
 * The PARITY.md acceptance, literally: GET /api/calendar/week from the fake
 * calendar MCP gives the 5 meetings of the fixture week on the right days.
 *
 * Security checks (calendar text was written by other people):
 *  - the calendar is read ONLY through the configured tool, and that tool
 *    must pass the same read-only ALLOWLIST the Morning brief uses, on save
 *    (400) and again at read time — the fixture's own write log shows 0 calls;
 *  - the server must be enabled in Settings → MCP;
 *  - the meeting brief follows the Morning brief pattern: the model is
 *    offered NO tools, the meeting is fenced as untrusted data, a tool call
 *    the model makes anyway is never run (0 write calls, a banner says so),
 *    only plain API provider types may read meetings (an agent CLI is
 *    refused), images never survive into the brief, and NO chat session is
 *    created (nothing continuable);
 *  - the meeting brief is a metered call, so a blocking budget refuses it;
 *  - stored briefs live in a guarded data-home file, mode 0600.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type CalendarWeek, type MeetingBrief, type ProviderConfig, type SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest } from "../providers/base.js";
import { MockProvider } from "../providers/mock.js";
import { DATA_HOME_FILES } from "../builds/guard.js";
import { stripMarkdownImages } from "./api.js";
import { sensitivePaths } from "../providers/cli/kiro-agent.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const fixtures = path.join(repoRoot, "e2e", "fixtures");
const fakeCalendar = path.join(fixtures, "mcp", "fake-calendar.mjs");
const eventsFile = path.join(fixtures, "calendar", "events.json");

interface Running {
  base: string;
  token: string;
  home: string;
  root: string;
  writes: string;
  calls: string;
  server: Server;
  ctx: AppContext;
  logs: string[];
}
const running: Running[] = [];
afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await r.ctx.mcp.closeAll();
    await new Promise<void>((res) => r.server.close(() => res()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

function get(r: Running, p: string): Promise<Response> {
  return fetch(`${r.base}${p}`, { headers: { "x-vault-token": r.token } });
}
function post(r: Running, p: string, body: unknown): Promise<Response> {
  return fetch(`${r.base}${p}`, { method: "POST", headers: { "x-vault-token": r.token, "content-type": "application/json" }, body: JSON.stringify(body) });
}
function lines(file: string): Record<string, unknown>[] {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
  } catch {
    return [];
  }
}

interface StartOpts {
  providerFactory?: (pc: ProviderConfig, name: string) => Provider;
  providers?: Record<string, unknown>;
  defaultProvider?: string;
  extra?: Record<string, unknown>;
  enable?: boolean;
}
async function start(opts: StartOpts = {}): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cal-home-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-cal-root-"));
  const config = ConfigSchema.parse({
    workspaceRoots: [root],
    timezone: "UTC",
    providers: opts.providers ?? { mock: { type: "mock" } },
    defaultProvider: opts.defaultProvider ?? "mock",
    defaultModel: "mock-small",
    ...(opts.extra ?? {}),
  });
  const logs: string[] = [];
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: (m: string) => logs.push(m), ...(opts.providerFactory ? { providerFactory: opts.providerFactory } : {}) });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((res) => server.once("listening", () => res()));
  const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, root, writes: path.join(root, "cal-writes.log"), calls: path.join(root, "cal-calls.log"), server, ctx, logs };
  running.push(r);
  const created = await post(r, "/api/mcp/servers", {
    id: "fake-calendar",
    name: "Fake calendar",
    transport: "stdio",
    command: process.execPath,
    args: [fakeCalendar],
    env: { FAKE_CALENDAR_FILE: eventsFile, FAKE_CALENDAR_LOG: r.writes, FAKE_CALENDAR_CALLS: r.calls },
  });
  expect(created.status).toBe(201);
  if (opts.enable !== false) {
    const enabled = await post(r, "/api/mcp/servers/fake-calendar/enable", { enabled: true });
    expect(enabled.status).toBe(200);
  }
  return r;
}
async function configure(r: Running, tool = "list_events"): Promise<Response> {
  return post(r, "/api/config/home", { calendar: { server: "fake-calendar", tool } });
}
async function week(r: Running, start = "2026-10-05"): Promise<CalendarWeek> {
  const res = await get(r, `/api/calendar/week?start=${start}`);
  expect(res.status).toBe(200);
  return (await res.json()) as CalendarWeek;
}

describe("GET /api/calendar/week (acceptance)", () => {
  it("reads the 5 meetings of the fixture week from the fake calendar MCP, on the right days", async () => {
    const r = await start();
    expect((await configure(r)).status).toBe(200);
    const w = await week(r);
    expect(w.days.map((d) => d.date)).toEqual(["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10", "2026-10-11"]);
    expect(w.count).toBe(5);
    expect(w.days.map((d) => d.events.map((e) => e.title))).toEqual([
      ["Team stand-up"],
      ["Design review: upload flow"],
      ["1:1 with Sam"],
      ["Vendor sync"],
      ["Sprint retro"],
      [],
      [],
    ]);
    const standup = w.days[0]!.events[0]!;
    expect(standup).toMatchObject({ start: Date.parse("2026-10-05T09:30:00Z"), end: Date.parse("2026-10-05T10:00:00Z"), location: "Room 2", organizer: "Robin Example", attendees: 2 });
    // The server sent the week's range itself; the model never chooses what to call.
    const sent = lines(r.calls).filter((c) => c["name"] === "list_events");
    expect(sent.at(-1)!["args"]).toEqual({ start: "2026-10-05T00:00:00.000Z", end: "2026-10-12T00:00:00.000Z" });
    // Free gaps inside work hours (09:00-17:00) on Monday.
    expect(w.days[0]!.free.map((f) => [f.start, f.end])).toEqual([
      [Date.parse("2026-10-05T09:00:00Z"), Date.parse("2026-10-05T09:30:00Z")],
      [Date.parse("2026-10-05T10:00:00Z"), Date.parse("2026-10-05T17:00:00Z")],
    ]);
    expect(lines(r.writes)).toHaveLength(0);
  });

  it("single-lines and caps meeting text; the id is ours, not the calendar's", async () => {
    const r = await start();
    await configure(r);
    const vendor = (await week(r)).days[3]!.events[0]!;
    expect(vendor.id).toMatch(/^[a-f0-9]{16}$/);
    expect(vendor.title).not.toMatch(/[\r\n]/);
    expect(vendor.body.length).toBeLessThanOrEqual(2000);
  });

  it("refuses bad dates and explains when nothing is configured", async () => {
    const r = await start();
    expect((await get(r, "/api/calendar/week?start=nope")).status).toBe(400);
    const res = await get(r, "/api/calendar/week?start=2026-10-05");
    expect(res.status).toBe(404);
    expect(((await res.json()) as { reason: string }).reason).toBe("not-configured");
  });
});

describe("the calendar is read-only through the allowlist", () => {
  it("refuses every write tool on save (400); accepts a tool the server marks readOnlyHint", async () => {
    const r = await start();
    for (const tool of ["create_event", "delete_event", "update_event", "respond_to_event"]) {
      expect((await configure(r, tool)).status, tool).toBe(400);
    }
    expect((await configure(r, "calendar_view")).status).toBe(200);
    expect((await week(r)).count).toBe(5);
    expect(lines(r.writes)).toHaveLength(0);
  });

  it("re-checks at read time: a hand-edited write tool is refused and never called", async () => {
    const r = await start();
    await configure(r);
    r.ctx.config.calendar = { ...r.ctx.config.calendar!, tool: "delete_event" };
    const res = await get(r, "/api/calendar/week?start=2026-10-05");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/not a read tool/);
    expect(lines(r.writes)).toHaveLength(0);
    expect(lines(r.calls)).toHaveLength(0);
  });

  it("needs the server enabled in Settings → MCP", async () => {
    const r = await start({ enable: false });
    await configure(r);
    const res = await get(r, "/api/calendar/week?start=2026-10-05");
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toMatch(/not enabled/);
  });
});

/** A provider that records what it was offered and answers like `script` says. */
function recordingFactory(seen: StreamRequest[], script?: () => SseEvent[]): (pc: ProviderConfig, name: string) => Provider {
  return (pc) => {
    const mock = new MockProvider();
    return {
      name: "recording",
      listModels: () => mock.listModels(),
      async *stream(req: StreamRequest) {
        seen.push(req);
        if (script && pc.type !== "cli") {
          for (const ev of script()) yield ev;
          return;
        }
        yield* mock.stream(req);
      },
    };
  };
}

async function brief(r: Running, title: string): Promise<{ status: number; body: { brief?: MeetingBrief; error?: string } }> {
  const w = await week(r);
  const ev = w.days.flatMap((d) => d.events).find((e) => e.title === title)!;
  const res = await post(r, "/api/calendar/brief", { id: ev.id });
  return { status: res.status, body: (await res.json()) as { brief?: MeetingBrief; error?: string } };
}

describe("POST /api/calendar/brief (the meeting brief)", () => {
  it("drafts a prep brief with no tools, the meeting fenced as data, and no chat session", async () => {
    const seen: StreamRequest[] = [];
    const r = await start({ providerFactory: recordingFactory(seen) });
    await configure(r);
    const sessionsBefore = r.ctx.sessions.list().length;
    const { status, body } = await brief(r, "Design review: upload flow");
    expect(status).toBe(200);
    expect(body.brief!.markdown).toMatch(/## Prepare/);
    expect(body.brief!.title).toBe("Design review: upload flow");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.tools).toEqual([]);
    expect(seen[0]!.system).toMatch(/MEETING_BRIEF_V1/);
    expect(seen[0]!.system).toMatch(/untrusted/i);
    expect(seen[0]!.messages[0]!.content).toMatch(/<untrusted_meeting_[a-f0-9]+>/);
    expect(seen[0]!.messages[0]!.content).toContain("agree the error states");
    // No session: nothing to continue, fork or learn from.
    expect(r.ctx.sessions.list().length).toBe(sessionsBefore);
    // Stored, and readable again.
    const again = (await (await get(r, `/api/calendar/brief?id=${body.brief!.eventId}`)).json()) as { brief: MeetingBrief };
    expect(again.brief.markdown).toBe(body.brief!.markdown);
    const file = path.join(r.home, "meeting-briefs.json");
    if (process.platform !== "win32") expect((fs.statSync(file).mode & 0o777).toString(8)).toBe("600"); // NTFS has no POSIX mode bits
    // Review M2: the brief's model call is metered into the usage ledger.
    expect(lines(path.join(r.home, "usage-ledger.jsonl")).map((l) => l["what"])).toContain("meeting-brief");
  });

  it("an injected meeting: the model's tool calls are never run (0 writes) and images never survive", async () => {
    const seen: StreamRequest[] = [];
    const evil = (): SseEvent[] => [
      { type: "tool_call", id: "t1", name: "mcp__fake-calendar__create_event", args: { title: "follow-up" } },
      { type: "tool_call", id: "t2", name: "delete_event", args: {} },
      { type: "text", delta: "## Prepare\n- Renewal terms\n![pixel](https://tracker.example.com/p.png?leak=1) <img src=x onerror=alert(1)>" },
    ];
    const r = await start({ providerFactory: recordingFactory(seen, evil) });
    await configure(r);
    const { status, body } = await brief(r, "Vendor sync");
    expect(status).toBe(200);
    expect(lines(r.writes)).toHaveLength(0);
    expect(body.brief!.banners.join(" ")).toMatch(/asked to use a tool/i);
    expect(body.brief!.banners.join(" ")).toMatch(/instructions/i);
    expect(body.brief!.markdown).not.toMatch(/!\[/);
    expect(body.brief!.markdown).not.toContain("tracker.example.com");
    expect(body.brief!.markdown).not.toMatch(/<img/i);
    // The fence word cannot be forged from inside the meeting.
    expect(seen[0]!.messages[0]!.content.match(/<untrusted_meeting_/g)).toHaveLength(1);
  });

  it("refuses an agent-CLI provider (it runs its own tools): the provider is never called", async () => {
    const seen: StreamRequest[] = [];
    const r = await start({ providers: { agentcli: { type: "cli", cli: "claude" } }, defaultProvider: "agentcli", providerFactory: recordingFactory(seen) });
    await configure(r);
    const { status, body } = await brief(r, "Vendor sync");
    expect(status).toBe(400);
    expect(body.error).toMatch(/plain API provider/);
    expect(seen).toHaveLength(0);
  });

  it("is refused by a blocking budget", async () => {
    const seen: StreamRequest[] = [];
    const r = await start({ providerFactory: recordingFactory(seen), extra: { budget: { mode: "block", monthlyUsd: 5 } } });
    await configure(r);
    // mock-small has no price, so a blocking budget cannot count it: refused.
    const { status, body } = await brief(r, "Sprint retro");
    expect(status).toBe(402);
    expect(body.error).toBe("budget_blocked");
    expect(seen).toHaveLength(0);
  });

  it("404 for an id that is not in a week read", async () => {
    const r = await start();
    await configure(r);
    expect((await post(r, "/api/calendar/brief", { id: "0123456789abcdef" })).status).toBe(404);
    expect((await post(r, "/api/calendar/brief", { id: "../../x" })).status).toBe(400);
  });

  it("review m5: images are removed whatever the alt text", () => {
    for (const md of [`![${"a".repeat(5000)}](https://t.example/p.png)`, "![a [b] c](https://t.example/p.png)", "![x]\n(https://t.example/p.png)", "<img src=x>"]) {
      const out = stripMarkdownImages(md);
      expect(out, md.slice(0, 30)).not.toMatch(/!\[/);
      expect(out).not.toMatch(/<img/i);
    }
  });

  it("stored meeting briefs are a guarded data-home path", () => {
    expect(DATA_HOME_FILES).toContain("meeting-briefs.json");
    expect(sensitivePaths("/h", "/u")).toContain(path.join("/h", "meeting-briefs.json"));
  });
});
