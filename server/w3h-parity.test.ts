/**
 * server/w3h-parity.test.ts — overhaul W3-H settings-parity additions:
 * session retention (store prune + sweeper + the Home settings route),
 * GET /api/server-info, and the ~ display of the data home.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigSchema } from "../shared/types.js";
import { SessionStore } from "./session/store.js";
import { startSessionRetention } from "./session/retention.js";
import { displayHome, serverInfo } from "./server-info.js";
import { startHarness, type Harness } from "./wave4-testing.js";

const DAY = 86_400_000;
const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "vs-w3h-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A session whose file mtime and updatedAt are both `ageDays` old. */
function aged(store: SessionStore, dir: string, ageDays: number, now: number, pinned = false): string {
  const at = now - ageDays * DAY;
  const meta = store.create({ createdAt: at, pinned });
  // updatedAt is stamped with the real clock; rewrite the meta line to the past.
  const file = path.join(dir, `${meta.id}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ t: "meta", meta: { ...meta, updatedAt: at } }) + "\n");
  fs.utimesSync(file, at / 1000, at / 1000);
  return meta.id;
}

describe("SessionStore.pruneOlderThan", () => {
  it("deletes only unpinned sessions idle longer than the window", () => {
    const dir = tmp();
    const store = new SessionStore(dir);
    const now = Date.now();
    const old = aged(store, dir, 40, now);
    const oldPinned = aged(store, dir, 40, now, true);
    const recent = aged(store, dir, 5, now);
    expect(store.pruneOlderThan(30, now)).toEqual([old]);
    const left = store.list().map((m) => m.id).sort();
    expect(left).toEqual([oldPinned, recent].sort());
  });

  it("keeps everything when days is 0 and skips a corrupt file", () => {
    const dir = tmp();
    const store = new SessionStore(dir);
    const now = Date.now();
    const old = aged(store, dir, 400, now);
    fs.writeFileSync(path.join(dir, "broken.jsonl"), "{not json\n");
    fs.utimesSync(path.join(dir, "broken.jsonl"), 0, 0);
    expect(store.pruneOlderThan(0, now)).toEqual([]);
    expect(store.pruneOlderThan(30, now)).toEqual([old]);
    expect(fs.existsSync(path.join(dir, "broken.jsonl"))).toBe(true);
  });

  it("a recent turn (file mtime) keeps an old session", () => {
    const dir = tmp();
    const store = new SessionStore(dir);
    const now = Date.now();
    const id = aged(store, dir, 90, now);
    fs.utimesSync(path.join(dir, `${id}.jsonl`), (now - DAY) / 1000, (now - DAY) / 1000);
    expect(store.pruneOlderThan(30, now)).toEqual([]);
  });
});

describe("startSessionRetention", () => {
  it("reads the LIVE config on each sweep and logs counts only", () => {
    const calls: number[] = [];
    const logs: string[] = [];
    const config = { retention: { sessionsDays: 0 } };
    const sweeper = startSessionRetention({ pruneOlderThan: (d) => { calls.push(d); return ["a", "b"]; } }, config, (l) => logs.push(l), { runNow: true });
    try {
      expect(calls).toEqual([]); // 0 = off: the store is not even asked
      config.retention.sessionsDays = 14;
      expect(sweeper.sweep()).toBe(2);
      expect(calls).toEqual([14]);
      expect(logs).toEqual(["[vault-studio] retention: deleted 2 session(s) idle for more than 14 day(s)."]);
    } finally {
      sweeper.stop();
    }
  });
});

describe("server info", () => {
  it("shows the user home as ~ and only on whole path segments", () => {
    expect(displayHome("/u/someone/.vault-studio", "/u/someone")).toBe(path.join("~", ".vault-studio"));
    expect(displayHome("/u/someone", "/u/someone")).toBe("~");
    expect(displayHome("/u/someone-else/.vault-studio", "/u/someone")).toBe(path.resolve("/u/someone-else/.vault-studio"));
    expect(displayHome("/srv/vs", "/")).toBe(path.resolve("/srv/vs"));
    expect(serverInfo("/srv/vs", { timeZone: "Europe/London", userHome: "/u/x" })).toEqual({ timeZone: "Europe/London", dataHome: path.resolve("/srv/vs") });
  });
});

describe("routes", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it("GET /api/server-info returns the zone and data home; retention round-trips through /config/home", async () => {
    h = await startHarness("w3h-");
    const info = await h.api<{ timeZone: string; dataHome: string }>("GET", "/server-info");
    expect(info.status).toBe(200);
    expect(info.body.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(info.body.dataHome).toBe(displayHome(h.home));

    const before = await h.api<{ retention: { sessionsDays: number } }>("GET", "/config");
    expect(before.body.retention).toEqual({ sessionsDays: 0 });

    const bad = await h.api("POST", "/config/home", { retention: { sessionsDays: -1 } });
    expect(bad.status).toBe(400);

    const ok = await h.api<{ config: { retention: { sessionsDays: number }; capture: { retentionDays: number } } }>("POST", "/config/home", {
      retention: { sessionsDays: 45 },
      capture: { enabled: false, denyHosts: [], retentionDays: 10 },
    });
    expect(ok.status).toBe(200);
    expect(ok.body.config.retention).toEqual({ sessionsDays: 45 });
    expect(ok.body.config.capture.retentionDays).toBe(10);
    const onDisk = ConfigSchema.parse(JSON.parse(fs.readFileSync(path.join(h.home, "config.json"), "utf8")));
    expect(onDisk.retention.sessionsDays).toBe(45);

    // A later save that omits retention keeps it.
    const other = await h.api<{ config: { retention: { sessionsDays: number } } }>("POST", "/config/home", { displayName: "Sam" });
    expect(other.body.config.retention).toEqual({ sessionsDays: 45 });
  });
});
