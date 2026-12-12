/**
 * web/src/lib/setup-wizard.test.ts — the five-step setup wizard's pure rules:
 * step navigation and the progress kept between opens, the five AI answers
 * and what the Sign in step signs in to, the sign-in poll, the dropped-folder
 * rule, the safety default and save body, Next-or-skip, the end line, and the
 * copy rules (every help line 12 words at most, plain words, no emojis).
 */
import { describe, expect, it } from "vitest";
import type { PublicConfig } from "../api/client";
import {
  AI_CHOICES,
  HELP_MAX_WORDS,
  SETUP_END,
  SETUP_STEPS,
  SIGN_IN_POLL_MAX_MS,
  SIGN_IN_POLL_MS,
  WIZARD_HELP,
  WIZARD_TEXT,
  advanceKind,
  chatAiLabel,
  choiceFromConfig,
  droppedFolderPath,
  initialSafety,
  initialWizard,
  parseProgress,
  phaseOfCli,
  progressPct,
  providerSaveBody,
  safetySaveBody,
  serializeProgress,
  signInOpenFailedLine,
  signInTarget,
  startSignInPoll,
  stepMark,
  summaryLine,
  wizardReducer,
  type WizardState,
} from "./setup-wizard";
import { SAFETY_CHOICES } from "../components/SafetyLevel";

const config = {
  providers: {
    mock: { type: "mock", hasApiKey: false },
    bedrock: { type: "bedrock", region: "us-east-1", hasApiKey: false },
    claude: { type: "cli", cli: "claude", managed: "cli-toggle", hasApiKey: false },
    anthropic: { type: "anthropic", hasApiKey: true },
  },
  defaultProvider: "mock",
  defaultModel: "mock-small",
  approvalDefault: "ask",
  workspaceRoots: ["."],
  bindHost: "127.0.0.1",
  port: 5611,
  allowRemote: false,
  yolo: { durations: [10, 20], defaultDuration: 10 },
  modelPrices: { "m-1": { inputPerMTok: 1, outputPerMTok: 2 } },
  needsSetup: false,
} as unknown as PublicConfig;
const withDefault = (name: string): PublicConfig => ({ ...config, defaultProvider: name }) as PublicConfig;

describe("wizard navigation", () => {
  it("has five steps, in the owner's order, then an end screen", () => {
    expect(SETUP_STEPS.map((s) => s.id)).toEqual(["ai", "sign-in", "folders", "apps", "safety"]);
    expect(SETUP_STEPS.map((s) => s.question)).toEqual(["Which AI do you use?", "Sign in", "Add your folders", "Connect apps", "Safety level"]);
    expect(SETUP_END).toBe(5);
  });

  it("Next and Skip move forward and record the step; Back moves back; the ends hold", () => {
    let s: WizardState = initialWizard;
    s = wizardReducer(s, { type: "back" });
    expect(s.index).toBe(0);
    s = wizardReducer(s, { type: "next" });
    expect(s).toEqual({ index: 1, saved: ["ai"], skipped: [] });
    s = wizardReducer(s, { type: "skip" });
    expect(s).toEqual({ index: 2, saved: ["ai"], skipped: ["sign-in"] });
    s = wizardReducer(s, { type: "back" });
    expect(s.index).toBe(1);
    // Saving a step that was skipped before un-skips it.
    s = wizardReducer(s, { type: "next" });
    expect(s).toEqual({ index: 2, saved: ["ai", "sign-in"], skipped: [] });
    for (const type of ["skip", "skip", "next"] as const) s = wizardReducer(s, { type });
    expect(s).toEqual({ index: SETUP_END, saved: ["ai", "sign-in", "safety"], skipped: ["folders", "apps"] });
    // The end screen is not a step: Next and Skip do nothing there; Back leaves it.
    expect(wizardReducer(s, { type: "skip" })).toBe(s);
    expect(wizardReducer(s, { type: "next" })).toBe(s);
    expect(wizardReducer(s, { type: "back" }).index).toBe(4);
    expect(wizardReducer(s, { type: "goto", index: 99 }).index).toBe(SETUP_END);
    expect(wizardReducer(s, { type: "reset" })).toEqual(initialWizard);
  });

  it("skip-all reaches the end with nothing saved", () => {
    let s: WizardState = initialWizard;
    for (let i = 0; i < 5; i++) s = wizardReducer(s, { type: "skip" });
    expect(s).toEqual({ index: SETUP_END, saved: [], skipped: ["ai", "sign-in", "folders", "apps", "safety"] });
    expect(summaryLine(s.saved, "The demo AI")).toBe("0 of 5 steps done. The demo AI is your chat AI.");
  });

  it("the bar fills a fifth per step; the list marks each step", () => {
    expect([0, 1, 4, SETUP_END].map(progressPct)).toEqual([20, 40, 100, 100]);
    const s: WizardState = { index: 2, saved: ["ai"], skipped: ["sign-in"] };
    expect([0, 1, 2, 3].map((i) => stepMark(s, i))).toEqual(["saved", "skipped", "current", "todo"]);
  });
});

describe("progress kept between opens", () => {
  it("round-trips the step, what was saved or skipped, and the AI chosen", () => {
    const p = { index: 3, saved: ["ai", "sign-in"] as const, skipped: ["folders"] as const, chosen: "kiro" as const };
    expect(parseProgress(serializeProgress({ ...p, saved: [...p.saved], skipped: [...p.skipped] }))).toEqual(p);
    expect(parseProgress(serializeProgress({ index: SETUP_END, saved: [], skipped: [] }))).toEqual({ index: SETUP_END, saved: [], skipped: [] });
  });

  it("anything missing, damaged or out of range is a fresh start", () => {
    for (const raw of [null, undefined, "", "{not json", "null", "[]", '{"index":"2"}', '{"index":-1}', '{"index":6}', '{"index":1.5}']) {
      expect(parseProgress(raw)).toEqual(initialWizard);
    }
  });

  it("drops step ids and an AI it does not know, and never lists a step as both saved and skipped", () => {
    const raw = JSON.stringify({ index: 2, saved: ["ai", "cost", "ai", 7], skipped: ["ai", "sign-in", "done"], chosen: "mock" });
    expect(parseProgress(raw)).toEqual({ index: 2, saved: ["ai"], skipped: ["sign-in"] });
  });
});

describe("the five AI answers", () => {
  it("are Claude, ChatGPT (Codex), Gemini, Kiro and AWS Bedrock; four sign in through an agent tool", () => {
    expect(AI_CHOICES.map((c) => c.label)).toEqual(["Claude", "ChatGPT (Codex)", "Gemini", "Kiro", "AWS Bedrock"]);
    expect(AI_CHOICES.map((c) => c.cli)).toEqual(["claude", "codex", "antigravity", "kiro", undefined]);
  });

  it("reads the answer the chat default stands for", () => {
    expect(choiceFromConfig(withDefault("claude"))).toBe("claude");
    expect(choiceFromConfig(withDefault("bedrock"))).toBe("bedrock");
    expect(choiceFromConfig(config)).toBeUndefined();
    expect(choiceFromConfig(undefined)).toBeUndefined();
    expect(chatAiLabel(withDefault("claude"))).toBe("Claude");
    expect(chatAiLabel(config)).toBe("The demo AI");
    expect(chatAiLabel(withDefault("anthropic"))).toBe("anthropic");
    expect(chatAiLabel(withDefault("gone"))).toBeUndefined();
  });

  it("the Sign in step signs in to the answer saved on step 1, else to what the chat default already is", () => {
    expect(signInTarget("gemini", config)).toMatchObject({ kind: "cli", cli: "antigravity", choice: { label: "Gemini" } });
    expect(signInTarget("bedrock", config)).toEqual({ kind: "bedrock" });
    // Step 1 skipped: the chat default decides.
    expect(signInTarget(undefined, withDefault("claude"))).toMatchObject({ kind: "cli", cli: "claude" });
    expect(signInTarget(undefined, withDefault("bedrock"))).toEqual({ kind: "bedrock" });
    expect(signInTarget(undefined, config)).toEqual({ kind: "demo" });
    expect(signInTarget(undefined, withDefault("anthropic"))).toEqual({ kind: "key", name: "anthropic" });
    expect(signInTarget(undefined, withDefault("gone"))).toEqual({ kind: "none" });
    expect(signInTarget(undefined, undefined)).toEqual({ kind: "none" });
  });

  it("the starting phase follows the tool's own check", () => {
    expect(phaseOfCli(undefined)).toBe("working");
    expect(phaseOfCli({ installed: false, auth: "unknown" })).toBe("missing");
    expect(phaseOfCli({ installed: true, auth: "ok" })).toBe("done");
    expect(phaseOfCli({ installed: true, auth: "login-needed" })).toBe("idle");
    expect(phaseOfCli({ installed: true, auth: "unknown" })).toBe("unchecked");
  });
});

/** Timers the test fires by hand. */
function fakeTimers() {
  const pending = new Map<number, () => void>();
  let next = 0;
  const delays: number[] = [];
  return {
    setTimer: (fn: () => void, ms: number) => {
      delays.push(ms);
      pending.set(++next, fn);
      return next;
    },
    clearTimer: (h: unknown) => void pending.delete(h as number),
    delays,
    pending,
    /** Fire the one waiting timer and let its check settle. */
    async fire() {
      const [id, fn] = [...pending.entries()][0] ?? [];
      if (id === undefined || !fn) return false;
      pending.delete(id);
      fn();
      await new Promise((r) => setTimeout(r, 0));
      return true;
    },
  };
}

describe("the sign-in poll", () => {
  it("asks every 3 seconds, for 3 minutes at most", () => {
    expect(SIGN_IN_POLL_MS).toBe(3000);
    expect(SIGN_IN_POLL_MAX_MS).toBe(180000);
  });

  it("stops at the first check that says signed in", async () => {
    const t = fakeTimers();
    const answers = [false, false, true];
    let checks = 0;
    const events: string[] = [];
    startSignInPoll({ check: async () => answers[checks++]!, onDone: () => events.push("done"), onGiveUp: () => events.push("gave up"), ...t });
    expect(checks).toBe(0);
    await t.fire();
    await t.fire();
    expect(events).toEqual([]);
    await t.fire();
    expect(events).toEqual(["done"]);
    expect(checks).toBe(3);
    // Nothing is waiting any more, and each wait was 3 seconds.
    expect(t.pending.size).toBe(0);
    expect(t.delays).toEqual([3000, 3000, 3000]);
  });

  it("gives up after the last try, once; a check that throws counts as not yet", async () => {
    const t = fakeTimers();
    let checks = 0;
    const events: string[] = [];
    startSignInPoll({
      check: async () => {
        checks += 1;
        if (checks === 1) throw new Error("server is not reachable");
        return false;
      },
      onDone: () => events.push("done"),
      onGiveUp: () => events.push("gave up"),
      everyMs: 1000,
      maxMs: 3000,
      ...t,
    });
    while (await t.fire());
    expect(checks).toBe(3);
    expect(events).toEqual(["gave up"]);
  });

  it("the default run is 60 checks", async () => {
    const t = fakeTimers();
    let checks = 0;
    let gaveUp = 0;
    startSignInPoll({ check: async () => (checks++, false), onDone: () => undefined, onGiveUp: () => gaveUp++, ...t });
    while (await t.fire());
    expect(checks).toBe(60);
    expect(gaveUp).toBe(1);
  });

  it("stop() ends it: no later check, no callback", async () => {
    const t = fakeTimers();
    let checks = 0;
    const events: string[] = [];
    const stop = startSignInPoll({ check: async () => (checks++, false), onDone: () => events.push("done"), onGiveUp: () => events.push("gave up"), ...t });
    await t.fire();
    stop();
    expect(t.pending.size).toBe(0);
    expect(await t.fire()).toBe(false);
    expect(checks).toBe(1);
    expect(events).toEqual([]);
  });

  it("a check still running when stop() is called reports nothing", async () => {
    const t = fakeTimers();
    const events: string[] = [];
    let release: (v: boolean) => void = () => undefined;
    const stop = startSignInPoll({ check: () => new Promise<boolean>((r) => (release = r)), onDone: () => events.push("done"), onGiveUp: () => events.push("gave up"), ...t });
    await t.fire();
    stop();
    release(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(events).toEqual([]);
  });

  it("a window that did not open is one line: the reason, then the fix", () => {
    expect(signInOpenFailedLine(new Error("no display is available.\nstack"))).toBe("The sign-in window did not open: no display is available. Press Sign in again.");
    expect(signInOpenFailedLine("")).toBe(WIZARD_TEXT.signInOpenFailed);
  });
});

describe("a dropped folder", () => {
  const drop = (data: Record<string, string>, files?: object[]) => ({ getData: (t: string) => data[t] ?? "", ...(files ? { files } : {}) });

  it("uses the path a desktop shell puts on the dropped file", () => {
    expect(droppedFolderPath(drop({}, [{ path: "/home/u/notes" }]))).toBe("/home/u/notes");
    expect(droppedFolderPath(drop({}, [{ path: "G:\\My Drive" }]))).toBe("G:\\My Drive");
  });

  it("reads a file address or a plain absolute path sent as text", () => {
    expect(droppedFolderPath(drop({ "text/uri-list": "# a comment\r\nfile:///home/u/My%20Notes\r\n" }))).toBe("/home/u/My Notes");
    expect(droppedFolderPath(drop({ "text/uri-list": "file:///C:/Users/u/Notes" }))).toBe("C:/Users/u/Notes");
    expect(droppedFolderPath(drop({ "text/plain": "/srv/brain" }))).toBe("/srv/brain");
  });

  it("a plain browser hides the path: no answer, so the page says to press Add a folder", () => {
    // What Chrome and Firefox hand over for a dragged folder: a File with a name only.
    expect(droppedFolderPath(drop({}, [{ name: "notes" }]))).toBeUndefined();
    expect(droppedFolderPath(drop({ "text/plain": "notes" }))).toBeUndefined();
    expect(droppedFolderPath(drop({ "text/uri-list": "https://example.com/notes" }))).toBeUndefined();
    expect(droppedFolderPath(drop({ "text/plain": "../relative/path" }))).toBeUndefined();
    expect(droppedFolderPath(null)).toBeUndefined();
    expect(droppedFolderPath({ getData: () => { throw new Error("blocked"); } })).toBeUndefined();
  });
});

describe("safety level", () => {
  it("opens on Ask before changes, unless what is in force is safer", () => {
    expect(initialSafety("ask")).toBe("ask");
    expect(initialSafety("trust-reads")).toBe("trust-reads");
    expect(initialSafety("trust")).toBe("trust-reads");
    expect(initialSafety("yolo")).toBe("trust-reads");
    expect(initialSafety(undefined)).toBe("trust-reads");
  });

  it("the save changes the safety level and nothing else", () => {
    const body = safetySaveBody(config, "trust-reads");
    expect(body.approvalDefault).toBe("trust-reads");
    expect(body.defaultProvider).toBe("mock");
    expect(body.defaultModel).toBe("mock-small");
    expect(Object.keys(body.providers)).toEqual(["mock", "bedrock", "claude", "anthropic"]);
    expect(body.modelPrices).toEqual(config.modelPrices);
    // POST /api/config resets omitted listener fields, so they go back unchanged.
    expect(body).toMatchObject({ bindHost: "127.0.0.1", port: 5611, allowRemote: false, yolo: { durations: [10, 20], defaultDuration: 10 } });
    expect(JSON.stringify(body)).not.toContain("apiKey");
    // A default that is not configured is not invented by the save.
    expect(Object.keys(safetySaveBody(withDefault("gone"), "ask").providers)).toEqual(["mock", "bedrock", "claude", "anthropic"]);
  });

  it("a provider save keeps every other provider, the approval mode and the prices", () => {
    const body = providerSaveBody(config, "bedrock", { type: "bedrock", region: "eu-west-1" }, "model-x");
    expect(body.defaultProvider).toBe("bedrock");
    expect(body.defaultModel).toBe("model-x");
    expect(body.approvalDefault).toBe("ask");
    expect(body.providers.claude).toEqual({ type: "cli", cli: "claude" });
    // A new default with no model chosen drops the old provider's model.
    expect(providerSaveBody(config, "bedrock", { type: "bedrock" }).defaultModel).toBeUndefined();
  });
});

describe("Next on a step where nothing was done counts as a skip", () => {
  const facts = { target: "cli" as const, folders: 1, apps: 1 };
  it("sign in with no AI, folders with none added, apps with none on", () => {
    expect(advanceKind("sign-in", { ...facts, target: "none" })).toBe("skip");
    // Not installed is not an error: Next moves on, and the step is not called done.
    expect(advanceKind("sign-in", { ...facts, toolMissing: true })).toBe("skip");
    expect(advanceKind("folders", { ...facts, toolMissing: true })).toBe("next");
    expect(advanceKind("folders", { ...facts, folders: 0 })).toBe("skip");
    expect(advanceKind("apps", { ...facts, apps: 0 })).toBe("skip");
  });
  it("every other Next counts as done", () => {
    for (const s of SETUP_STEPS) expect(advanceKind(s.id, facts)).toBe("next");
    expect(advanceKind("sign-in", { ...facts, target: "demo" })).toBe("next");
    expect(advanceKind("ai", { target: "none", folders: 0, apps: 0 })).toBe("next");
  });
});

describe("the end line", () => {
  it("is one line: how many steps were done, and the chat AI", () => {
    expect(summaryLine(["ai", "sign-in", "safety"], "Claude")).toBe("3 of 5 steps done. Claude is your chat AI.");
    expect(summaryLine([], undefined)).toBe("0 of 5 steps done. No chat AI is set yet.");
  });
});

describe("copy rules", () => {
  const words = (s: string): number => s.trim().split(/\s+/).length;
  const help: [string, string][] = [
    ...Object.entries(WIZARD_HELP),
    ...AI_CHOICES.map((c): [string, string] => [`ai.${c.id}`, c.help]),
    ...SAFETY_CHOICES.map((c): [string, string] => [`safety.${c.mode}`, c.help]),
  ];
  const all: [string, string][] = [
    ...help,
    ...Object.entries(WIZARD_TEXT),
    ...SETUP_STEPS.flatMap((s): [string, string][] => [[`title.${s.id}`, s.title], [`question.${s.id}`, s.question]]),
    ...AI_CHOICES.map((c): [string, string] => [`label.${c.id}`, c.label]),
  ];

  it.each(help)("help line %s is 12 words at most", (_id, line) => {
    expect(HELP_MAX_WORDS).toBe(12);
    expect(words(line)).toBeLessThanOrEqual(HELP_MAX_WORDS);
  });

  it.each(all)("%s uses plain words: no jargon, no emoji", (_id, line) => {
    expect(line).not.toMatch(/provider type|SigV4|bwrap|\$VAULT_STUDIO_HOME|\bMCP\b|\bCLI\b|credential chain/i);
    expect(line).not.toMatch(/\p{Extended_Pictographic}/u);
    expect(line.trim()).toBe(line);
    expect(line.length).toBeGreaterThan(0);
  });
});
