/**
 * server/capture/miner.test.ts — wave 3 (#10b): the friction miner and the
 * CI Engine candidates over HTTP.
 *
 * Unit: the four miners (repeated n-step sequences, hotspots, dwell
 * anomalies, two-tool switching loops), stable ids, the ranking by minutes
 * per day, and the before/after verification that writes the ROI note
 * (refusing to score with no post-launch data). HTTP: the PARITY.md
 * acceptance — the loop fixture's top candidate is a sequence with
 * minutesPerDay > 0, and "Add to backlog" queues a backlog item while the
 * build list stays exactly as it was (a candidate never starts a build).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema, type BacklogItem, type Build, type CaptureCandidate, type CaptureEvent } from "../../shared/types.js";
import { mineCandidates, verifyCandidate } from "./miner.js";
import { rebasedFixture } from "./testing.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../builds/testing.js";
import type { BuildEngine } from "../builds/engines/types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const loopFile = path.join(repoRoot, "e2e", "fixtures", "capture", "loop.json");

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 9);

function ev(ts: number, tool: string, route: string, action: CaptureEvent["action"], extra: Partial<CaptureEvent> = {}): CaptureEvent {
  return { ts, tool, route, action, control: null, dwellMs: null, session: "s_a", ...extra };
}

/** The loop fixture as stored events (the fixture's own routes are already patterns once sanitised). */
function loopEvents(): CaptureEvent[] {
  const raw = JSON.parse(fs.readFileSync(loopFile, "utf8")) as { events: Record<string, unknown>[] };
  return raw.events.map((e) => ({
    ts: Number(e["ts"]),
    tool: String(e["tool"]),
    route: String(e["route"]).replace(/\/\d+$/, "/{id}"),
    action: e["action"] as CaptureEvent["action"],
    control: typeof e["control"] === "string" ? e["control"] : null,
    dwellMs: null,
    session: String(e["session"]),
  }));
}

describe("mineCandidates", () => {
  it("finds the 5-step loop as the top candidate, a sequence, with minutes per day > 0", () => {
    const c = mineCandidates(loopEvents());
    expect(c[0]).toMatchObject({ kind: "sequence", daysObserved: 1, sessions: 12, occurrencesPerDay: 12 });
    expect(c[0]!.steps).toHaveLength(5);
    expect(c[0]!.steps[0]).toBe("app.example.com /queue pageview");
    expect(c[0]!.minutesPerDay).toBeGreaterThan(0);
    // 4 gaps of 20 s per run, 12 runs a day.
    expect(c[0]!.minutesPerOccurrence).toBeCloseTo(80 / 60, 2);
    expect(c[0]!.minutesPerDay).toBeCloseTo(16, 0);
    expect(c[0]!.title).toMatch(/5-step/);
    // Ids are stable across runs (re-mining refreshes, never duplicates).
    expect(mineCandidates(loopEvents())[0]!.id).toBe(c[0]!.id);
    // Ranked by minutes per day.
    for (let i = 1; i < c.length; i++) expect(c[i - 1]!.minutesPerDay).toBeGreaterThanOrEqual(c[i]!.minutesPerDay);
  });

  it("finds a hotspot, a dwell anomaly and a two-tool loop", () => {
    const events: CaptureEvent[] = [];
    for (let i = 0; i < 25; i++) events.push(ev(T0 + i * 60_000, "a.example", "/home", "pageview", { session: `s_h${i}` }));
    for (let i = 0; i < 12; i++) events.push(ev(T0 + i * 60_000, "b.example", "/form", "page_hide", { dwellMs: 60_000 + (i % 3) * 1000, session: `s_d${i}` }));
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < 6; i++) events.push(ev(T0 + r * 3_600_000 + i * 30_000, i % 2 ? "c.example" : "d.example", "/x", "pageview", { session: `s_l${r}` }));
    }
    const kinds = new Set(mineCandidates(events).map((c) => c.kind));
    // The ping-pong also repeats as a short sequence; the three kinds this
    // fixture is built for must all be there.
    expect([...kinds]).toEqual(expect.arrayContaining(["hotspot", "dwell", "loop"]));
  });

  it("returns nothing for too little data", () => {
    expect(mineCandidates([])).toEqual([]);
    expect(mineCandidates([ev(T0, "a.example", "/", "pageview")])).toEqual([]);
  });

  it("stays fast on a large store (50k events on a few pages)", () => {
    const events: CaptureEvent[] = [];
    for (let i = 0; i < 50_000; i++) {
      const s = `s_p${Math.floor(i / 40)}`;
      events.push(ev(T0 + i * 1000, "app.example.com", `/p${["a", "b", "c", "d"][i % 4]}`, i % 5 === 4 ? "page_hide" : "pageview", { session: s, ...(i % 5 === 4 ? { dwellMs: 40_000 } : {}) }));
    }
    const t = Date.now();
    const c = mineCandidates(events);
    expect(Date.now() - t).toBeLessThan(5_000);
    expect(c.length).toBeGreaterThan(0);
  });
});

describe("verifyCandidate (ROI note)", () => {
  const run = (day: number, n: number): CaptureEvent[] => {
    const out: CaptureEvent[] = [];
    for (let r = 0; r < n; r++) {
      const t = T0 + day * DAY + r * 3_600_000;
      const s = `s_${day}_${r}`;
      out.push(ev(t, "app.example.com", "/queue", "pageview", { session: s }));
      out.push(ev(t + 20_000, "app.example.com", "/queue", "click", { control: "open", session: s }));
      out.push(ev(t + 40_000, "app.example.com", "/orders/{id}", "pageview", { session: s }));
    }
    return out;
  };

  it("compares the rate before and after go-live and writes a plain-English note (with money when a rate is set)", () => {
    const events = [...Array.from({ length: 10 }, (_, d) => run(d, 6)).flat(), ...Array.from({ length: 10 }, (_, d) => run(d + 12, 1)).flat()];
    const cand = mineCandidates(events.filter((e) => e.ts < T0 + 10 * DAY)).find((c) => c.kind === "sequence")!;
    expect(cand).toBeTruthy();
    const v = verifyCandidate(cand, events, T0 + 11 * DAY, { now: T0 + 30 * DAY, hourlyRate: 50 });
    expect(v.ok).toBe(true);
    expect(v.preRatePerDay).toBe(6);
    expect(v.postRatePerDay).toBe(1);
    expect(v.pctChange).toBeCloseTo(-83.3, 1);
    expect(v.confidence).toBe("high");
    expect(v.hoursSavedPerWeek).toBeGreaterThan(0);
    expect(v.moneyPerWeek).toBeCloseTo(v.hoursSavedPerWeek! * 50, 1);
    expect(v.summary).toMatch(/Before .* went live/);
    expect(v.summary).toMatch(/reduction/);
    const noMoney = verifyCandidate(cand, events, T0 + 11 * DAY, { now: T0 + 30 * DAY });
    expect(noMoney.moneyPerWeek).toBeUndefined();
    expect(noMoney.summary).not.toContain("$");
  });

  it("refuses to score with no post-launch observation (absence is not improvement)", () => {
    const events = Array.from({ length: 10 }, (_, d) => run(d, 6)).flat();
    const cand = mineCandidates(events).find((c) => c.kind === "sequence")!;
    const v = verifyCandidate(cand, events, T0 + 11 * DAY, { now: T0 + 12 * DAY });
    expect(v.ok).toBe(false);
    expect(v.error).toMatch(/after go-live/);
    expect(verifyCandidate(cand, events, T0 - DAY, { now: T0 + 12 * DAY }).ok).toBe(false);
  });
});

describe("GET /api/capture/candidates + POST /api/backlog/from-capture/:id (acceptance)", () => {
  let fx: FixtureRepo;
  let server: Server;
  let base: string;
  let token: string;
  let home: string;

  const fakeEngine: BuildEngine = {
    id: "fake",
    label: "fake",
    async preflight() {
      return { ok: true };
    },
    async run(ctx) {
      ctx.files.write("ok.txt", "ok\n");
      return { summary: "ok" };
    },
  };

  beforeEach(async () => {
    fx = makeFixtureRepo("vs-cap-miner-");
    home = path.join(fx.root, "home");
    fs.mkdirSync(home);
    const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [fx.root], capture: { enabled: true } });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, buildEngines: [fakeEngine], sandbox: () => ({ mode: "none" }), historyHome: fx.root });
    token = ctx.token;
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    fx.cleanup();
  });

  async function api<T>(method: string, p: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await fetch(`${base}/api${p}`, {
      method,
      headers: { "x-vault-token": token, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as T };
  }

  async function seedLoop(): Promise<void> {
    const { secret } = (await api<{ secret: string }>("POST", "/capture/installs", {})).body;
    const r = await fetch(`${base}/api/capture/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(rebasedFixture(loopFile)),
    });
    expect(await r.json()).toMatchObject({ accepted: 60 });
  }

  it("the loop fixture's top candidate is a sequence; Add to backlog queues it and never starts a build", async () => {
    await seedLoop();
    const c = await api<{ candidates: CaptureCandidate[]; events: number }>("GET", "/capture/candidates");
    expect(c.status).toBe(200);
    expect(c.body.candidates[0]!.kind).toBe("sequence");
    expect(c.body.candidates[0]!.minutesPerDay).toBeGreaterThan(0);
    expect(c.body.candidates[0]!.status).toBe("new");
    const top = c.body.candidates[0]!;

    expect((await api("POST", "/builds/projects", { id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT, engine: "fake" })).status).toBe(201);
    const buildsBefore = (await api<{ builds: Build[] }>("GET", "/builds")).body.builds;

    expect((await api("POST", `/backlog/from-capture/${top.id}`, { projectId: "ghost" })).status).toBe(400);
    expect((await api("POST", "/backlog/from-capture/c_nope", { projectId: "demo" })).status).toBe(404);
    const add = await api<{ item: BacklogItem }>("POST", `/backlog/from-capture/${top.id}`, { projectId: "demo" });
    expect(add.status).toBe(201);
    expect(add.body.item).toMatchObject({ source: "capture", captureCandidateId: top.id, status: "queued", projectId: "demo" });
    expect(add.body.item.description).toContain("route patterns");

    const backlog = (await api<{ items: BacklogItem[] }>("GET", "/backlog")).body.items;
    expect(backlog.find((i) => i.id === add.body.item.id)).toMatchObject({ status: "queued" });
    // Nothing auto-builds: the build list is unchanged, now and a moment later.
    expect((await api<{ builds: Build[] }>("GET", "/builds")).body.builds).toEqual(buildsBefore);
    await new Promise((r) => setTimeout(r, 200));
    expect((await api<{ builds: Build[] }>("GET", "/builds")).body.builds).toEqual(buildsBefore);

    const again = await api<{ candidates: CaptureCandidate[] }>("GET", "/capture/candidates");
    expect(again.body.candidates.find((x) => x.id === top.id)).toMatchObject({ status: "queued", backlogItemId: add.body.item.id });
    // Adding the same candidate twice is refused rather than duplicated.
    expect((await api("POST", `/backlog/from-capture/${top.id}`, { projectId: "demo" })).status).toBe(409);
  });

  it("dismiss hides a candidate; mark-live + verify stores a verification (here: not enough post data)", async () => {
    await seedLoop();
    const top = (await api<{ candidates: CaptureCandidate[] }>("GET", "/capture/candidates")).body.candidates[0]!;
    expect((await api("POST", `/capture/candidates/${top.id}/live`, { at: Date.now() - 2 * DAY })).status).toBe(200);
    const v = await api<{ verification: { ok: boolean; error?: string } }>("POST", `/capture/candidates/${top.id}/verify`, {});
    expect(v.status).toBe(200);
    expect(v.body.verification.ok).toBe(false);
    expect((await api("POST", `/capture/candidates/${top.id}/dismiss`, {})).status).toBe(200);
    const after = (await api<{ candidates: CaptureCandidate[] }>("GET", "/capture/candidates")).body.candidates.find((x) => x.id === top.id)!;
    expect(after.status).toBe("dismissed");
    expect((await api("POST", "/capture/candidates/c_nope/dismiss", {})).status).toBe(404);
  });
});
