/**
 * server/recorder-card.test.ts — the workflow recorder's card on the Command
 * Centre. The card exists so a recorder that is off, half set up or silent
 * says so on the hub instead of looking like "nothing found".
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CommandCentreSnapshot } from "../shared/types.js";
import { recorderCard, type RecorderCardSummary } from "./command-centre.js";
import { startHarness, type Harness } from "./wave4-testing.js";

const NOW = Date.UTC(2026, 9, 1, 12);
const base: RecorderCardSummary = { enabled: true, events: 500, sensors: 1, newestTs: NOW - 60_000, candidates: [] };
const cand = (title: string, minutesPerDay: number, status = "new") => ({ title, minutesPerDay, status });

describe("recorderCard", () => {
  it("off: idle, one action that opens the recorder to set it up, no metrics", () => {
    const c = recorderCard({ ...base, enabled: false }, NOW);
    expect(c).toMatchObject({ id: "recorder", tone: "idle", status: "Off", metrics: [] });
    expect(c.actions).toEqual([{ kind: "view", target: "ci-engine", label: "Set up recorder" }]);
  });

  it("on with no sensor: a warning that offers the sensor install", () => {
    const c = recorderCard({ ...base, events: 0, sensors: 0, newestTs: null }, NOW);
    expect(c).toMatchObject({ tone: "warn", status: "On, but no sensor is installed" });
    expect(c.actions.map((a) => a.target)).toEqual(["ci-engine", "userscripts"]);
  });

  it("sensor installed but silent: a warning, not a healthy empty list", () => {
    expect(recorderCard({ ...base, events: 0, newestTs: null }, NOW)).toMatchObject({ tone: "warn", status: "On, no events received yet" });
  });

  it("patterns to review: counts the new ones and names the biggest by minutes a day", () => {
    const c = recorderCard({ ...base, candidates: [cand("small", 2), cand("Automate the export routine", 16), cand("queued one", 30, "queued"), cand("gone", 99, "dismissed")] }, NOW);
    expect(c).toMatchObject({ tone: "warn", status: "2 patterns to review" });
    expect(c.detail).toContain("Biggest: Automate the export routine (about 16 min a day)");
    expect(c.metrics).toEqual([
      { label: "events kept", value: 500 },
      { label: "new patterns", value: 2 },
      { label: "in backlog", value: 1 },
      { label: "live", value: 0 },
    ]);
  });

  it("nothing new: healthy while events keep arriving, a warning once a day passes with none", () => {
    expect(recorderCard(base, NOW).tone).toBe("ok");
    expect(recorderCard({ ...base, newestTs: NOW - 25 * 3_600_000 }, NOW)).toMatchObject({ tone: "warn", status: "Nothing received in the last day" });
  });
});

describe("the recorder on the Command Centre snapshot", () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it("is listed with the way in, off by default, and turns to 'no sensor' once capture is on", async () => {
    h = await startHarness("vs-recorder-card-");
    const off = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    const card = off.body.domains.find((d) => d.id === "recorder")!;
    expect(card).toMatchObject({ label: "Workflow recorder", tone: "idle", status: "Off" });
    expect(card.actions[0]).toEqual({ kind: "view", target: "ci-engine", label: "Set up recorder" });
    await h.close();
    h = await startHarness("vs-recorder-card-on-", { config: { capture: { enabled: true } } });
    const on = await h.api<CommandCentreSnapshot>("GET", "/command-centre/snapshot");
    expect(on.body.domains.find((d) => d.id === "recorder")).toMatchObject({ tone: "warn", status: "On, but no sensor is installed" });
  });
});
