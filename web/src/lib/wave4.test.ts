/**
 * web/src/lib/wave4.test.ts — the pure helpers behind the wave 4 views: the
 * Command Centre summary tiles, the saved-command argv display, the preset
 * chips filter and the Pipeline stage strip. No DOM.
 */
import { describe, it, expect } from "vitest";
import { formatArgv, presetsForAgent, shownPicture, stageStrip, summaryTiles } from "./wave4";
import type { CommandCentreDomainCard, CommandCentreTone, DeckPreset, PipelineSnapshot } from "@shared/types";

describe("command centre summary tiles", () => {
  it("are Needs action / Attention / Healthy / Domains in that order, with the matching tone", () => {
    const tiles = summaryTiles({ errors: 2, attention: 3, healthy: 0, idle: 3, domains: 8 });
    expect(tiles.map((t) => [t.label, t.value, t.tone])).toEqual([
      ["Needs action", 2, "error"],
      ["Attention", 3, "warn"],
      ["Healthy", 0, "ok"],
      ["Domains", 8, "idle"],
    ]);
  });
});

describe("command centre cards shown in this browser", () => {
  const card = (id: string, tone: CommandCentreTone): CommandCentreDomainCard => ({ id, label: id, tone, status: "", detail: "", source: id, metrics: [], actions: [] });
  const snap = {
    summary: { errors: 0, attention: 1, healthy: 1, idle: 1, domains: 3 },
    domains: [card("today", "ok"), card("jarvis", "warn"), card("sync", "idle")],
  };

  it("shownPicture_voiceCommandsOff_dropsTheVoiceCardAndRecountsTheTiles", () => {
    const shown = shownPicture(snap, false);

    expect(shown.domains.map((d) => d.id)).toEqual(["today", "sync"]);
    expect(shown.summary).toEqual({ errors: 0, attention: 0, healthy: 1, idle: 1, domains: 2 });
  });

  it("shownPicture_voiceCommandsOn_keepsTheServerPicture", () => {
    expect(shownPicture(snap, true)).toBe(snap);
  });

  it("shownPicture_noVoiceCard_keepsTheServerPicture", () => {
    const plain = { summary: { errors: 0, attention: 0, healthy: 1, idle: 0, domains: 1 }, domains: [card("today", "ok")] };

    expect(shownPicture(plain, false)).toBe(plain);
  });
});

describe("saved command argv display", () => {
  it("shows plain args bare and quotes the ones a reader could misread", () => {
    expect(formatArgv(["echo", "hi"])).toBe("echo hi");
    expect(formatArgv(["node", "-e", "console.log(1)"])).toBe("node -e 'console.log(1)'");
    expect(formatArgv(["say", "it's"])).toBe("say 'it'\\''s'");
    expect(formatArgv(["git", "status", ""])).toBe("git status ''");
  });
});

describe("preset chips", () => {
  const presets: DeckPreset[] = [
    { id: "a", label: "A", prompt: "a" },
    { id: "b", label: "B", prompt: "b", agent: "reviewer" },
  ];
  it("shows global presets everywhere and per-agent ones only for that agent", () => {
    expect(presetsForAgent(presets, "general").map((p) => p.id)).toEqual(["a"]);
    expect(presetsForAgent(presets, "reviewer").map((p) => p.id)).toEqual(["a", "b"]);
    expect(presetsForAgent(presets, undefined).map((p) => p.id)).toEqual(["a"]);
  });
});

describe("pipeline stage strip", () => {
  it("is Capture -> Mine -> Candidates -> Decide -> Build -> Learn with each stage's headline number", () => {
    const snap: Pick<PipelineSnapshot, "capture" | "mine" | "candidates" | "decide" | "build" | "learn"> = {
      capture: { enabled: true, events: 120 },
      mine: { candidates: 4, new: 3 },
      candidates: { queued: 2, picked: 1 },
      decide: { picks: 5 },
      build: { queued: 0, running: 1, ready: 2, failed: 0 },
      learn: { accepted: 3, rejected: 1, outcomes: 4 },
    };
    expect(stageStrip(snap).map((s) => [s.id, s.value])).toEqual([
      ["capture", 120],
      ["mine", 4],
      ["candidates", 2],
      ["decide", 5],
      ["build", 2],
      ["learn", 3],
    ]);
    expect(stageStrip(snap).every((s) => s.label.length > 0 && s.view.length > 0)).toBe(true);
  });
});
