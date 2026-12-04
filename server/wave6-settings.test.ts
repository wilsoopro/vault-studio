/**
 * server/wave6-settings.test.ts — wave 6 (#21): the Settings gaps.
 *
 * PARITY.md acceptance: a settings round-trip persists `displayName`.
 * The round-trip covers every field Settings → Home now edits: the display
 * name, the timezone, the work schedule, the whole Morning brief block (mail
 * args + maxMessages, the Slack channel/text argument names), and the two
 * wave 6 blocks (health probes, CLI panel). Each is validated with the
 * shared schema the browser also uses, persisted to config.json, survives a
 * fresh load, and is kept by a provider save that does not mention it.
 */
import { describe, it, expect, afterEach } from "vitest";
import { startHarness, type Harness } from "./wave4-testing.js";
import { loadConfig, studioPaths } from "./config.js";
import { BriefConfigSchema, CliPanelConfigSchema, HealthConfigSchema, ScheduleConfigSchema, isValidTimeZone } from "../shared/types.js";
import fs from "node:fs";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const FULL = {
  displayName: "Test User",
  timezone: "Asia/Singapore",
  schedule: { workDays: [1, 2, 3, 4], start: "07:30", end: "16:00" },
  brief: {
    mail: { server: "fake-mail", tool: "list_messages", args: { folder: "Inbox", unreadOnly: true }, maxMessages: 12 },
    slack: { server: "fake-chat", tool: "send_message", channel: "D0EXAMPLE", channelArg: "conversation", textArg: "body" },
  },
  health: { probes: [{ kind: "vault" }, { kind: "disk", warnBelowPct: 15, errorBelowPct: 5 }] },
  cliPanel: { allowShell: false, timeoutSec: 90, maxOutputKb: 128, programs: ["git", "npm"] },
};

describe("Settings → Home round-trip (wave 6, #21)", () => {
  it("persists displayName (PARITY literal) and every other Home field, through a fresh load", async () => {
    h = await startHarness("vs-w6-settings-");
    const saved = await h.api<{ ok: boolean; config: Record<string, unknown> }>("POST", "/config/home", FULL);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const cfg = (await h.api<Record<string, unknown>>("GET", "/config")).body;
    expect(cfg["displayName"]).toBe("Test User");
    expect(cfg["timezone"]).toBe("Asia/Singapore");
    expect(cfg["schedule"]).toEqual(FULL.schedule);
    expect(cfg["brief"]).toMatchObject(FULL.brief);
    expect(cfg["health"]).toEqual({ probes: [{ kind: "vault" }, { kind: "disk", warnBelowPct: 15, errorBelowPct: 5 }] });
    expect(cfg["cliPanel"]).toEqual(FULL.cliPanel);
    // On disk, and read back by a fresh load.
    const fresh = loadConfig({ home: h.home, examplePath: "/nonexistent" });
    expect(fresh.displayName).toBe("Test User");
    expect(fresh.brief?.mail?.maxMessages).toBe(12);
    expect(fresh.brief?.slack?.textArg).toBe("body");
    expect(fresh.cliPanel.timeoutSec).toBe(90);
    expect(fresh.health.probes).toHaveLength(2);
    // No API key ever reaches config.json.
    expect(fs.readFileSync(studioPaths(h.home).configJson, "utf8")).not.toMatch(/apiKey/);
  });

  it("a provider save that does not mention them keeps health and cliPanel", async () => {
    h = await startHarness("vs-w6-keep-");
    expect((await h.api("POST", "/config/home", FULL)).status).toBe(200);
    const cfg = (await h.api<Record<string, unknown>>("GET", "/config")).body;
    const { health: _h, cliPanel: _c, ...rest } = cfg;
    expect((await h.api("POST", "/config", { ...rest, providers: { mock: { type: "mock" } } })).status).toBe(200);
    const after = (await h.api<Record<string, unknown>>("GET", "/config")).body;
    expect(after["cliPanel"]).toEqual(FULL.cliPanel);
    expect(after["health"]).toEqual(cfg["health"]);
    expect(after["displayName"]).toBe("Test User");
  });

  it("refuses invalid values with 400, using the same validators the browser uses", async () => {
    h = await startHarness("vs-w6-bad-");
    const bad: Record<string, unknown>[] = [
      { timezone: "Mars/Olympus" },
      { displayName: "x".repeat(81) },
      { schedule: { workDays: [1], start: "18:00", end: "09:00" } },
      { schedule: { workDays: [8], start: "09:00", end: "17:00" } },
      { brief: { mail: { server: "m", tool: "list", maxMessages: 0 } } },
      { brief: { mail: { server: "m", tool: "list", args: "folder=Inbox" } } },
      { brief: { slack: { server: "s", tool: "send_message", channel: "c", channelArg: "has space" } } },
      { cliPanel: { timeoutSec: 0 } },
      { cliPanel: { maxOutputKb: 4096 } },
      { cliPanel: { programs: ["/bin/sh"] } },
    ];
    for (const body of bad) expect((await h.api("POST", "/config/home", body)).status, JSON.stringify(body)).toBe(400);
    // And the shared validators agree.
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(ScheduleConfigSchema.safeParse({ workDays: [1], start: "18:00", end: "09:00" }).success).toBe(false);
    expect(BriefConfigSchema.safeParse({ mail: { server: "m", tool: "list", maxMessages: 0 } }).success).toBe(false);
    expect(CliPanelConfigSchema.safeParse({ timeoutSec: 0 }).success).toBe(false);
    expect(HealthConfigSchema.safeParse({ probes: [{ kind: "shell" }] }).success).toBe(false);
  });
});
