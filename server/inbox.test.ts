/**
 * server/inbox.test.ts — wave 2 (#4) the Home inbox: typed bullets parsed
 * from the daily note (email / Slack / Asana-style tasks / other follow-ups)
 * plus the day's Morning brief, and per-day dismiss + undo persisted to
 * <home>/dismissals.json. The PARITY.md acceptance check is the HTTP test.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema, type InboxItem } from "../shared/types.js";
import { DISMISS_LIMITS, DismissalStore, parseInboxBullets } from "./inbox.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixturesDir = path.join(repoRoot, "e2e", "fixtures");
const vaultFixture = path.join(fixturesDir, "vault");

describe("parseInboxBullets", () => {
  it("parses the three typed shapes anywhere and plain follow-ups only under an Inbox heading", () => {
    const md = [
      "## Tasks",
      "- [ ] Review the open pull request",
      "- [ ] Reply to Ann Example re: Budget",
      "- [x] Reply to Done Person re: Old thing",
      "## Inbox",
      "- [ ] Check #general (3 unread, 0 mentions)",
      "- [ ] File the expenses (due: 2026-10-12)",
      "- [ ] Call the plumber",
      "  - [ ] nested is ignored",
      "## Notes",
      "- [ ] Not an inbox item",
    ].join("\n");
    const items = parseInboxBullets(md);
    expect(items.map((i) => i.source)).toEqual(["email", "slack", "asana", "other"]);
    expect(items[0]).toMatchObject({ sender: "Ann Example", subject: "Budget", title: "Reply to Ann Example re: Budget" });
    expect(items[1]).toMatchObject({ channel: "general", unread: 3, mentions: 0 });
    expect(items[2]).toMatchObject({ title: "File the expenses", due: "2026-10-12" });
    expect(items[3]).toMatchObject({ title: "Call the plumber" });
    // Ids are stable and source-prefixed.
    expect(parseInboxBullets(md).map((i) => i.id)).toEqual(items.map((i) => i.id));
    expect(items[0]!.id.startsWith("email:")).toBe(true);
  });

  it("ignores lines inside code fences", () => {
    expect(parseInboxBullets("```\n- [ ] Reply to X re: Y\n```")).toEqual([]);
  });
});

describe("DismissalStore", () => {
  it("dismiss is idempotent, undo removes, and days older than 60 are pruned", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-dismiss-"));
    try {
      const file = path.join(dir, "dismissals.json");
      const s = new DismissalStore(file, () => new Date("2026-10-09T00:00:00Z"));
      s.dismiss("2026-10-09", "email:abc");
      s.dismiss("2026-10-09", "email:abc");
      // An old day is still pruned: plant one by hand (the API now refuses
      // such a date outright, see the MINOR 7 test below), then write again.
      const planted = JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, string[]> };
      planted.days["2026-07-01"] = ["slack:old"];
      fs.writeFileSync(file, JSON.stringify(planted));
      const s2 = new DismissalStore(file, () => new Date("2026-10-09T00:00:00Z"));
      s2.dismiss("2026-10-09", "email:def");
      s2.undo("2026-10-09", "email:def");
      expect([...s2.get("2026-10-09")]).toEqual(["email:abc"]);
      expect([...new DismissalStore(file, () => new Date("2026-10-09T00:00:00Z")).get("2026-07-01")]).toEqual([]);
      s.undo("2026-10-09", "email:abc");
      expect([...s.get("2026-10-09")]).toEqual([]);
      // A corrupt file is moved aside, not trusted and not fatal.
      fs.writeFileSync(file, "{nope");
      expect([...new DismissalStore(file).get("2026-10-09")]).toEqual([]);
      expect(fs.readdirSync(dir).some((f) => f.startsWith("dismissals.json.corrupt-"))).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("review MINOR 7: bounded — future dates are refused, ids per day and days kept are capped, planted days pruned", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-dismiss-"));
    try {
      const file = path.join(dir, "dismissals.json");
      const s = new DismissalStore(file, () => new Date("2026-10-09T00:00:00Z"));
      expect(() => s.dismiss("2027-01-01", "email:0123456789abcdef")).toThrow(/future/);
      s.dismiss("2026-10-10", "email:0123456789abcdef");
      for (let i = 0; i < DISMISS_LIMITS.maxPerDay + 20; i++) s.dismiss("2026-10-09", `email:${i.toString(16).padStart(16, "0")}`);
      expect(s.get("2026-10-09").size).toBe(DISMISS_LIMITS.maxPerDay);
      // The newest are kept.
      expect(s.get("2026-10-09").has(`email:${(DISMISS_LIMITS.maxPerDay + 19).toString(16).padStart(16, "0")}`)).toBe(true);
      // A hand-planted far-future day is dropped on the next write.
      const doc = JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, string[]> };
      doc.days["2030-01-01"] = ["email:0123456789abcdef"];
      fs.writeFileSync(file, JSON.stringify(doc));
      const again = new DismissalStore(file, () => new Date("2026-10-09T00:00:00Z"));
      again.dismiss("2026-10-09", "slack:0123456789abcdef");
      const after = JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, string[]> };
      expect(Object.keys(after.days).sort()).toEqual(["2026-10-09", "2026-10-10"]);
      // An old day you write to is kept (other old days still age out), but the day count is capped.
      for (let d = 1; d <= DISMISS_LIMITS.maxDays + 5; d++) {
        const date = new Date(Date.UTC(2025, 0, d)).toISOString().slice(0, 10);
        again.dismiss(date, "email:0123456789abcdef");
      }
      const capped = JSON.parse(fs.readFileSync(file, "utf8")) as { days: Record<string, string[]> };
      expect(Object.keys(capped.days).length).toBeLessThanOrEqual(DISMISS_LIMITS.maxDays);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GET /api/inbox + dismiss/undo (acceptance)", () => {
  let server: Server | undefined;
  let home: string | undefined;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    if (home) fs.rmSync(home, { recursive: true, force: true });
    server = undefined;
  });

  it("the fixture note's email, Slack and Asana bullets → 3 items; dismiss one → 2; undo → 3", async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-inbox-home-"));
    const config = ConfigSchema.parse({ workspaceRoots: [fixturesDir], vault: { root: vaultFixture } });
    const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: () => undefined });
    server = ctx.app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server!.once("listening", () => r()));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const h = { "x-vault-token": ctx.token, "content-type": "application/json" };
    const inbox = async (): Promise<{ items: InboxItem[]; dismissed: InboxItem[] }> =>
      (await (await fetch(`${base}/api/inbox?date=2026-10-09`, { headers: h })).json()) as { items: InboxItem[]; dismissed: InboxItem[] };

    const first = await inbox();
    expect(first.items.length).toBe(3);
    expect(first.items.map((i) => i.source)).toEqual(["email", "slack", "asana"]);

    const d = await fetch(`${base}/api/inbox/dismiss`, { method: "POST", headers: h, body: JSON.stringify({ date: "2026-10-09", id: first.items[1]!.id }) });
    expect(d.status).toBe(200);
    const second = await inbox();
    expect(second.items.length).toBe(2);
    expect(second.dismissed.map((i) => i.id)).toEqual([first.items[1]!.id]);
    expect(fs.existsSync(path.join(home, "dismissals.json"))).toBe(true);

    const u = await fetch(`${base}/api/inbox/undo`, { method: "POST", headers: h, body: JSON.stringify({ date: "2026-10-09", id: first.items[1]!.id }) });
    expect(u.status).toBe(200);
    expect((await inbox()).items.length).toBe(3);

    // Bad input is a 400, never a path.
    expect((await fetch(`${base}/api/inbox?date=../x`, { headers: h })).status).toBe(400);
    expect((await fetch(`${base}/api/inbox/dismiss`, { method: "POST", headers: h, body: JSON.stringify({ date: "2026-10-09", id: "x".repeat(500) }) })).status).toBe(400);
    // Review MINOR 7: a far-future date is a 400, not a stored day.
    expect((await fetch(`${base}/api/inbox/dismiss`, { method: "POST", headers: h, body: JSON.stringify({ date: "2099-01-01", id: first.items[0]!.id }) })).status).toBe(400);
  });
});
