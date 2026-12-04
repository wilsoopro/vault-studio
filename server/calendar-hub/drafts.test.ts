/**
 * server/calendar-hub/drafts.test.ts — phase 4 (D14): draft templates, the
 * guarded vault writer and the approval-gated send.
 *
 *  - each template writes a marked markdown file under <vault>/Drafts/, with
 *    untrusted calendar and mail text escaped (no image, no live tag);
 *  - preparing a draft (ahead of time, or on the first reminder) calls no
 *    tool and creates no approval card; nothing under the kill switch;
 *  - an edited draft is never overwritten, a file without the marker is
 *    never touched;
 *  - a drafts folder outside the vault or in the data home is refused, and
 *    nothing is created there;
 *  - NEGATIVE CONTROL: deliver() without a pending card, and with an
 *    auto-approve, are refused and the send tool is never called; POST …/send
 *    without brief.slack is a 400;
 *  - a card a human approved sends exactly once;
 *  - the approval engine always asks for that send tool, in yolo too.
 *
 * Synthetic data only; zones Europe/London and UTC.
 */
import { describe, it, expect, afterEach } from "vitest";
import express from "express";
import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { HubEventView, HubPendingSend } from "../../shared/calendar-hub.js";
import { ConfigSchema, HUB_DRAFT_TEMPLATES, type ApprovalDecision, type ApprovalMode, type HubDraftTemplate, type HubRule, type ToolCall } from "../../shared/types.js";
import { ApprovalEngine, YoloController } from "../approval/engine.js";
import { ToolRegistry, type ToolContext } from "../tools/registry.js";
import { createCalendarHub } from "./api.js";
import { DRAFT_MARKER, draftId, writeDraft } from "./drafts.js";
import type { TrackerViewLike } from "./tasks.js";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((res) => s.close(() => res()));
  }
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

const ALL_DAY = { workDays: [1, 2, 3, 4, 5, 6, 7], start: "00:00", end: "23:59" };
const SLACK = { server: "chat", tool: "send_message", channel: "C0TEAMROOM" };
const SEND_TOOL = "mcp__chat__send_message";

/** A fake of the shared ApprovalWaiter: wait() resolves only when resolve() is called. */
class FakeWaiter {
  readonly waited: string[] = [];
  private pending = new Map<string, (d: ApprovalDecision) => void>();
  wait(id: string): Promise<ApprovalDecision> {
    this.waited.push(id);
    return new Promise((res) => this.pending.set(id, res));
  }
  resolve(id: string, d: ApprovalDecision): boolean {
    const r = this.pending.get(id);
    if (!r) return false;
    this.pending.delete(id);
    r(d);
    return true;
  }
}

interface Harness {
  root: string;
  vault: string;
  home: string;
  clock: { t: number };
  config: ReturnType<typeof ConfigSchema.parse>;
  waiter: FakeWaiter;
  /** Every registry lookup and every tool run. */
  spy: { gets: number; has: number; runs: Record<string, unknown>[] };
  logs: string[];
  hub: ReturnType<typeof createCalendarHub>;
}

const TRACKED: TrackerViewLike = {
  sections: [
    { id: "today", label: "Needs you today", items: [{ id: "i1", subject: "Order <b>pallets</b> ![px](https://e.example/p.png) **now**" } as never] },
    { id: "fyi", label: "FYI", items: [{ id: "i2", subject: "Quarterly # numbers" } as never] },
  ],
  snoozed: [{ id: "i3", subject: "Forklift service", snoozeUntil: "2027-06-20" } as never],
  profile: { vips: [], topics: [], mutes: [] } as never,
};

function harness(o: { at: string; rules: HubRule[]; slack?: boolean; killSwitch?: boolean; aheadDays?: number; folder?: string; homeInVault?: boolean }): Harness {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-drafts-"));
  dirs.push(root);
  const vault = path.join(root, "vault");
  fs.mkdirSync(vault);
  const home = o.homeInVault ? path.join(vault, ".studio-home") : path.join(root, "home");
  fs.mkdirSync(home);
  const clock = { t: Date.parse(o.at) };
  const config = ConfigSchema.parse({
    workspaceRoots: [root],
    timezone: "Europe/London",
    schedule: ALL_DAY,
    killSwitch: o.killSwitch ?? false,
    vault: { root: vault },
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
    ...(o.slack ? { brief: { slack: SLACK } } : {}),
    calendarHub: {
      sources: [
        {
          kind: "rhythm",
          id: "site-1",
          label: "Site",
          layer: "site",
          enabled: true,
          patterns: [{ id: "p1", title: "Shift briefing", kind: "meeting", start: "10:00", end: "11:00", repeat: { type: "weekly", days: [1, 2, 3, 4, 5, 6, 7], everyWeeks: 1 } }],
        },
      ],
      rules: o.rules,
      notify: { desktop: true, browser: true, slack: false },
      drafts: { folder: o.folder ?? "Drafts", aheadDays: o.aheadDays ?? 2 },
    },
  });
  const spy = { gets: 0, has: 0, runs: [] as Record<string, unknown>[] };
  const real = new ToolRegistry();
  real.register({
    name: SEND_TOOL,
    description: "test send",
    readOnly: false,
    inputSchema: {},
    run: async (args) => {
      spy.runs.push(args);
      return { result: "ok" };
    },
  });
  const registry = {
    get: (n: string) => {
      spy.gets++;
      return real.get(n);
    },
    has: (n: string) => {
      spy.has++;
      return real.has(n);
    },
  };
  const waiter = new FakeWaiter();
  const logs: string[] = [];
  const hub = createCalendarHub({
    config,
    paths: { calendarHubDir: path.join(home, "calendar-hub") },
    dataHome: home,
    calendar: { readRange: async () => ({ ok: false, status: 400, error: "no calendar in this test" }), draftBriefForEvent: async () => ({ ok: false, status: 400, body: { error: "no model in this test" } }) },
    secretsFile: path.join(home, "secrets.json"),
    secrets: [],
    persist: () => undefined,
    broadcast: () => undefined,
    log: (m) => void logs.push(m),
    now: () => new Date(clock.t),
    desktopNotifier: async () => ({ ok: true, detail: "" }),
    tasks: () => TRACKED,
    approvals: waiter,
    sendTools: { registry, serverState: () => ({ managed: false, enabled: true, connected: true }), toolCtx: {} as ToolContext },
  });
  return { root, vault, home, clock, config, waiter, spy, logs, hub };
}

/** The first stored event (the 10:00 Shift briefing on the harness day). */
async function firstEvent(h: Harness): Promise<HubEventView> {
  await h.hub.syncAll();
  const ev = h.hub.eventsBetween(h.clock.t, h.clock.t + 86_400_000, "Europe/London")[0];
  if (!ev) throw new Error("no event");
  return ev;
}

async function serve(h: Harness): Promise<(method: string, p: string, body?: unknown) => Promise<{ status: number; json: any }>> {
  const app = express();
  app.use(express.json());
  const api = express.Router();
  h.hub.registerApiRoutes(api);
  app.use("/api", api);
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise<void>((res) => server.once("listening", () => res()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return async (method, p, body) => {
    const res = await fetch(`${base}${p}`, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, json };
  };
}

const prepRule = (draft: HubDraftTemplate, reminders: string[] = []): HubRule => ({ id: "brief", name: "Briefing", enabled: true, when: { keywords: ["shift briefing"] }, importance: "high", reminders, draft });
const AT = "2027-06-14T08:00:00Z"; // 09:00 in London (BST); the briefing is 10:00-11:00 local.

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
}

describe("templates and the vault writer", () => {
  it("each template writes a marked markdown file under <vault>/Drafts/, with untrusted text escaped", async () => {
    const h = harness({ at: AT, rules: [prepRule("meeting-prep")], aheadDays: 0 });
    const ev = await firstEvent(h);
    const names = new Set<string>();
    for (const t of HUB_DRAFT_TEMPLATES) {
      const r = h.hub.ensureDraft(ev, t, h.clock.t);
      expect(r.ok, t).toBe(true);
      if (!r.ok) continue;
      expect(r.record.file).toMatch(/^Drafts\/2027-06-14-shift-briefing-[a-f0-9]{8}\.md$/);
      names.add(r.record.file);
      const text = fs.readFileSync(path.join(h.vault, r.record.file), "utf8");
      expect(text.split("\n")[0], t).toBe(DRAFT_MARKER);
      expect(text, t).toContain("Shift briefing");
      expect(text, t).toContain("Nothing has been sent");
      // Untrusted subjects (weekly-review, shift-handover) are inert: no image, no live tag, no bold.
      expect(text, t).not.toContain("![");
      expect(text, t).not.toContain("<b>");
      expect(text, t).not.toMatch(/(^|[^\\])\*\*now/);
    }
    expect(names.size).toBe(HUB_DRAFT_TEMPLATES.length);
    const review = fs.readFileSync(path.join(h.vault, h.hub.drafts.list().find((d) => d.template === "weekly-review")!.file), "utf8");
    expect(review).toContain("Order \\<b\\>pallets\\</b\\>");
    expect(review).toContain("Forklift service (back on 2027-06-20)");
    // Nothing was written into the data home.
    expect(fs.readdirSync(h.home)).toEqual(["calendar-hub"]);
  });

  it("preparing ahead (tick) and on the first reminder calls no tool and creates no approval card", async () => {
    const h = harness({ at: AT, rules: [prepRule("meeting-prep")] });
    const t = await h.hub.tick();
    expect(t.ran).toBe(true);
    const list = h.hub.drafts.list();
    expect(list.length).toBeGreaterThan(0);
    for (const d of list) expect(fs.readFileSync(path.join(h.vault, d.file), "utf8").startsWith(`${DRAFT_MARKER}\n`)).toBe(true);
    // The agenda links the event to its draft.
    const ev = h.hub.eventsBetween(h.clock.t, h.clock.t + 86_400_000, "Europe/London")[0]!;
    expect(ev.draftId).toBe(list.find((d) => d.eventId === ev.id)?.id);
    expect(h.spy).toEqual({ gets: 0, has: 0, runs: [] });
    expect(h.hub.pendingSends()).toEqual([]);
    expect(h.waiter.waited).toEqual([]);

    // aheadDays 0: only the first reminder prepares it, and the fired reminder carries the draftId.
    const r = harness({ at: "2027-06-14T08:40:00Z", rules: [prepRule("shift-handover", ["30m"])], aheadDays: 0 });
    const fired = (await r.hub.tick()).fired;
    expect(fired).toHaveLength(1);
    expect(fired[0]!.draftId).toMatch(/^[a-f0-9]{16}$/);
    const rec = r.hub.drafts.get(fired[0]!.draftId!)!;
    expect(rec.template).toBe("shift-handover");
    expect(fs.existsSync(path.join(r.vault, rec.file))).toBe(true);
    expect(r.hub.ledger.list()[0]!.draftId).toBe(rec.id);
    expect(r.spy).toEqual({ gets: 0, has: 0, runs: [] });
    expect(r.hub.pendingSends()).toEqual([]);
  });

  it("prepares nothing under the kill switch", async () => {
    const h = harness({ at: AT, rules: [prepRule("meeting-prep", ["30m"])], killSwitch: true });
    await h.hub.tick();
    expect(h.hub.drafts.list()).toEqual([]);
    expect(fs.existsSync(path.join(h.vault, "Drafts"))).toBe(false);
  });

  it("never overwrites an edited draft, and never touches a file without the marker", async () => {
    const h = harness({ at: AT, rules: [prepRule("meeting-prep")], aheadDays: 0 });
    const ev = await firstEvent(h);
    const api = await serve(h);
    const made = await api("POST", "/api/calendar-hub/drafts", { eventId: ev.id });
    expect(made.status).toBe(201);
    const id: string = made.json.draft.id;
    const file = path.join(h.vault, made.json.draft.file);
    // Same event + template again: the existing draft, not a rewrite.
    expect((await api("POST", "/api/calendar-hub/drafts", { eventId: ev.id })).status).toBe(200);
    // Unchanged: regenerate is allowed.
    expect((await api("POST", `/api/calendar-hub/drafts/${id}/regenerate`)).status).toBe(200);
    const edited = `${fs.readFileSync(file, "utf8")}\nMy own notes.\n`;
    fs.writeFileSync(file, edited);
    const regen = await api("POST", `/api/calendar-hub/drafts/${id}/regenerate`);
    expect(regen.status).toBe(409);
    expect(regen.json.edited).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(edited);
    expect((await api("POST", `/api/calendar-hub/drafts/${id}/prep-brief`)).status).toBe(409);
    expect(fs.readFileSync(file, "utf8")).toBe(edited);
    expect((await api("GET", "/api/calendar-hub/drafts")).json.drafts[0].edited).toBe(true);

    // A file of the user's at the name a new draft would take: refused, untouched.
    const other = h.hub.drafts.list().length;
    const ooo = path.join(h.vault, "Drafts", `2027-06-14-shift-briefing-${draftId(ev.id, "ooo-cover").slice(0, 8)}.md`);
    fs.writeFileSync(ooo, "# my own file\n");
    const r = h.hub.ensureDraft(ev, "ooo-cover", h.clock.t);
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(ooo, "utf8")).toBe("# my own file\n");
    expect(h.hub.drafts.list().length).toBe(other);
  });

  it("refuses a drafts folder outside the vault or in the data home, and creates nothing there", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-drafts-"));
    dirs.push(root);
    const vault = path.join(root, "vault");
    const home = path.join(vault, ".studio-home");
    fs.mkdirSync(home, { recursive: true });
    const base = { vault: { root: vault }, workspaceRoots: [root], dataHome: home };
    const content = `${DRAFT_MARKER}\n# x\n`;
    const out = writeDraft({ ...base, folder: "../outside" }, "2027-06-14-x-00000000.md", content, undefined);
    expect(out.ok).toBe(false);
    expect(fs.existsSync(path.join(root, "outside"))).toBe(false);
    const inHome = writeDraft({ ...base, folder: ".studio-home/Drafts" }, "2027-06-14-x-00000000.md", content, undefined);
    expect(inHome.ok).toBe(false);
    if (!inHome.ok) expect(inHome.error).toMatch(/data home/);
    expect(fs.existsSync(path.join(home, "Drafts"))).toBe(false);

    // Through the hub: drafts.folder pointing into the data home is refused too.
    const h = harness({ at: AT, rules: [prepRule("meeting-prep")], homeInVault: true, folder: ".studio-home/Drafts", aheadDays: 0 });
    const ev = await firstEvent(h);
    const r = h.hub.ensureDraft(ev, "meeting-prep", h.clock.t);
    expect(r.ok).toBe(false);
    expect(fs.existsSync(path.join(h.home, "Drafts"))).toBe(false);
    expect(h.hub.drafts.list()).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("refuses a drafts folder that is a symlink into the data home", async () => {
    const h = harness({ at: AT, rules: [prepRule("meeting-prep")], aheadDays: 0 });
    fs.symlinkSync(h.home, path.join(h.vault, "Drafts"));
    const ev = await firstEvent(h);
    expect(h.hub.ensureDraft(ev, "meeting-prep", h.clock.t).ok).toBe(false);
    expect(fs.readdirSync(h.home)).toEqual(["calendar-hub"]);
  });
});

describe("the approval-gated send", () => {
  async function withDraft(o: { slack?: boolean; killSwitch?: boolean } = {}): Promise<{ h: Harness; id: string }> {
    const h = harness({ at: AT, rules: [prepRule("meeting-prep")], aheadDays: 0, slack: o.slack ?? true, ...(o.killSwitch ? { killSwitch: true } : {}) });
    const ev = await firstEvent(h);
    const r = h.hub.ensureDraft(ev, "meeting-prep", h.clock.t);
    if (!r.ok) throw new Error(r.error);
    return { h, id: r.record.id };
  }
  const human = (id: string, decision: ApprovalDecision["decision"] = "approve"): ApprovalDecision => ({ id, decision, auto: false });

  it("NEGATIVE CONTROL: no card, an auto-approve, or no brief.slack never calls the send tool", async () => {
    const { h, id } = await withDraft();
    // No pending card at all.
    expect(await h.hub.deliver("no-such-card", human("no-such-card"))).toMatchObject({ sent: false });
    expect(h.spy.runs).toHaveLength(0);

    // A real card, answered by an auto-approve (no human): refused, and the card is consumed.
    const asked = h.hub.requestSend(id, undefined);
    expect(asked.ok).toBe(true);
    if (!asked.ok) return;
    const p: HubPendingSend = asked.pending;
    expect(p.toolCall.name).toBe(SEND_TOOL);
    expect(h.waiter.waited).toEqual([p.approvalId]);
    expect(await h.hub.deliver(p.approvalId, { id: p.approvalId, decision: "approve", auto: true, reason: "yolo" })).toMatchObject({ sent: false });
    expect(await h.hub.deliver(p.approvalId, human(p.approvalId))).toMatchObject({ sent: false });
    expect(h.spy.runs).toHaveLength(0);
    expect(h.hub.pendingSends()).toEqual([]);

    // A human Deny sends nothing either.
    const again = h.hub.requestSend(id, "Short text");
    if (!again.ok) throw new Error(again.error);
    h.waiter.resolve(again.pending.approvalId, human(again.pending.approvalId, "deny"));
    await until(() => h.hub.pendingSends().length === 0);
    expect(h.spy.runs).toHaveLength(0);

    // Without brief.slack: 400, and no card.
    const n = await withDraft({ slack: false });
    const api = await serve(n.h);
    const res = await api("POST", `/api/calendar-hub/drafts/${n.id}/send`, {});
    expect(res.status).toBe(400);
    expect(n.h.hub.pendingSends()).toEqual([]);
    expect(n.h.waiter.waited).toEqual([]);
    expect(n.h.spy.runs).toHaveLength(0);

    // Under the kill switch: no card.
    const k = await withDraft({ killSwitch: true });
    expect(k.h.hub.requestSend(k.id, undefined)).toMatchObject({ ok: false, status: 409 });
    expect(k.h.hub.pendingSends()).toEqual([]);
    expect(k.h.spy.runs).toHaveLength(0);
  });

  it("a card a human approved sends exactly once, to the configured channel", async () => {
    const { h, id } = await withDraft();
    const api = await serve(h);
    const res = await api("POST", `/api/calendar-hub/drafts/${id}/send`, {});
    expect(res.status).toBe(202);
    const approvalId: string = res.json.approvalId;
    expect((await api("GET", "/api/calendar-hub/sends")).json.pending).toHaveLength(1);
    // A second ask while one waits: 409.
    expect((await api("POST", `/api/calendar-hub/drafts/${id}/send`, {})).status).toBe(409);
    expect(h.spy.runs).toHaveLength(0);

    expect(h.waiter.resolve(approvalId, human(approvalId))).toBe(true);
    await until(() => h.spy.runs.length > 0 && h.hub.pendingSends().length === 0);
    expect(h.spy.runs).toHaveLength(1);
    expect(h.spy.runs[0]!["channel"]).toBe(SLACK.channel);
    expect(String(h.spy.runs[0]!["text"])).toContain("Meeting prep: Shift briefing");
    expect(String(h.spy.runs[0]!["text"])).not.toContain(DRAFT_MARKER);

    // The same card again, by any path: nothing more is sent.
    expect(h.waiter.resolve(approvalId, human(approvalId))).toBe(false);
    expect(await h.hub.deliver(approvalId, human(approvalId))).toMatchObject({ sent: false });
    expect((await api("POST", `/api/calendar-hub/drafts/${id}/send`, {})).status).toBe(409);
    expect(h.spy.runs).toHaveLength(1);
    expect(h.hub.drafts.get(id)!.sent).toMatchObject({ ok: true, channel: SLACK.channel });
  });

  it("the approval engine asks for that send tool in every mode, yolo included", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-drafts-"));
    dirs.push(root);
    const yolo = new YoloController();
    const eng = new ApprovalEngine({ auditLogPath: path.join(root, "audit.log"), yolo, outboundTools: () => [SEND_TOOL] });
    const call: ToolCall = { id: "c1", name: SEND_TOOL, args: { channel: SLACK.channel, text: "hello" } };
    for (const mode of ["ask", "trust-reads", "trust", "yolo"] as ApprovalMode[]) {
      expect(eng.decide(call, mode, { readOnly: false, sessionTrusted: true }).disposition, mode).toBe("needs-approval");
    }
    yolo.activate(600, "trust");
    expect(eng.decide(call, "trust", { readOnly: true }).disposition).toBe("needs-approval");
    yolo.stop();
  });
});
