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
  aiStepPlan,
  chatAiLabel,
  choiceFromConfig,
  createSignInFlow,
  droppedFolderPath,
  initialSafety,
  initialWizard,
  parseProgress,
  phaseOfCli,
  pollSlot,
  progressAtStepOne,
  progressPct,
  providerSaveBody,
  safetySaveBody,
  serializeProgress,
  setUpAiTarget,
  signInOpenFailedLine,
  signInStepPlan,
  signInTarget,
  startSignInPoll,
  stepMark,
  endScreen,
  summaryLine,
  wizardReducer,
  type PollOptions,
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
    expect(summaryLine(s.saved, "Demo AI")).toBe("0 of 5 steps done. Demo AI is your chat AI.");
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

  it("progressAtStepOne moves back to step 1 and keeps what was saved, skipped and chosen", () => {
    const raw = serializeProgress({ index: 3, saved: ["folders"], skipped: ["ai"], chosen: "kiro" });
    expect(parseProgress(progressAtStepOne(raw))).toEqual({ index: 0, saved: ["folders"], skipped: ["ai"], chosen: "kiro" });
    expect(parseProgress(progressAtStepOne(null))).toEqual(initialWizard);
    expect(parseProgress(progressAtStepOne("{not json"))).toEqual(initialWizard);
  });

  it("setUpAiTarget is the wizard until setup was finished, then Settings", () => {
    expect(setUpAiTarget(undefined)).toBe("wizard");
    expect(setUpAiTarget(false)).toBe("wizard");
    expect(setUpAiTarget(true)).toBe("settings");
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
    expect(chatAiLabel(config)).toBe("Demo AI");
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
  it("opens on the level in force, so Next never loosens it unpicked", () => {
    expect(initialSafety("ask")).toBe("ask");
    expect(initialSafety("trust-reads")).toBe("trust-reads");
    // A user on "Don't ask" sees "Don't ask", not "Ask before changes".
    expect(initialSafety("trust")).toBe("trust");
  });

  it("never opens on a looser level than the one in force", () => {
    const rank = ["ask", "trust-reads", "trust", "yolo"];
    for (const inForce of rank) expect(rank.indexOf(initialSafety(inForce))).toBeLessThanOrEqual(rank.indexOf(inForce));
    // YOLO is not one of the three: the nearest level that is not looser.
    expect(initialSafety("yolo")).toBe("trust");
    // No value: the server's own default is "ask", so nothing looser is preselected.
    expect(initialSafety(undefined)).toBe("ask");
    expect(initialSafety("something-new")).toBe("ask");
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

const claude = AI_CHOICES.find((c) => c.id === "claude")!;
const bedrock = AI_CHOICES.find((c) => c.id === "bedrock")!;
const READY = { installed: true, auth: "ok", label: "Claude Code" } as const;
const SIGN_IN = { installed: true, auth: "login-needed", label: "Claude Code" } as const;
const UNCHECKED = { installed: true, auth: "unknown", label: "Claude Code" } as const;
const MISSING = { installed: false, auth: "unknown", label: "Claude Code" } as const;

describe("step 1: what Next does with the answer", () => {
  it("chat already uses the picked AI: nothing to save, the step is done", () => {
    expect(aiStepPlan(claude, "claude", SIGN_IN)).toBe("keep");
    expect(aiStepPlan(bedrock, "bedrock", undefined)).toBe("keep");
  });

  it("a signed-in tool becomes the chat default at once", () => {
    expect(aiStepPlan(claude, undefined, READY)).toBe("make-default");
    expect(aiStepPlan(claude, "bedrock", READY)).toBe("make-default");
  });

  it("a tool that is not signed in, cannot be checked or is still being checked is only remembered", () => {
    expect(aiStepPlan(claude, undefined, SIGN_IN)).toBe("remember");
    expect(aiStepPlan(claude, undefined, UNCHECKED)).toBe("remember");
    expect(aiStepPlan(claude, undefined, undefined)).toBe("remember");
  });

  it("a tool that is not installed is not made the default: the step is skipped", () => {
    expect(aiStepPlan(claude, undefined, MISSING)).toBe("missing");
    expect(advanceKind("ai", { ai: "missing", folders: 0, apps: 0 })).toBe("skip");
  });

  it("AWS Bedrock is never the chat default before its test: step 1 only remembers it", () => {
    // Also for a user whose chat already runs on a working tool.
    expect(aiStepPlan(bedrock, "claude", undefined)).toBe("remember");
    expect(aiStepPlan(bedrock, undefined, undefined)).toBe("remember");
  });
});

describe("step 2: what Next does about the sign-in", () => {
  const cli = signInTarget("claude", config);
  const facts = { target: cli, tool: READY, isDefault: true, bedrockTested: false, providerTested: false };

  it("signed in and already the chat default: done", () => {
    expect(signInStepPlan(facts)).toEqual({ kind: "done" });
  });

  it("signed in (or a tool Studio cannot check) but not the default yet: it becomes the default", () => {
    expect(signInStepPlan({ ...facts, isDefault: false })).toEqual({ kind: "make-default" });
    expect(signInStepPlan({ ...facts, tool: UNCHECKED, isDefault: false })).toEqual({ kind: "make-default" });
  });

  it("not signed in blocks Next with one red line, even when the tool already is the default", () => {
    for (const isDefault of [true, false]) {
      expect(signInStepPlan({ ...facts, tool: SIGN_IN, isDefault })).toEqual({ kind: "blocked", line: "Claude Code is not signed in. Press Sign in, then Check again." });
    }
    expect(signInStepPlan({ ...facts, tool: undefined })).toMatchObject({ kind: "blocked", line: expect.stringMatching(/still being checked/) });
  });

  it("a tool that is not installed is skipped, with no red line", () => {
    expect(signInStepPlan({ ...facts, tool: MISSING, isDefault: false })).toEqual({ kind: "skip" });
  });

  it("AWS Bedrock becomes the chat default only once its test passed", () => {
    const b = { ...facts, target: signInTarget("bedrock", config), tool: undefined, isDefault: false };
    expect(signInStepPlan(b)).toEqual({ kind: "blocked", line: WIZARD_TEXT.bedrockNotTested });
    expect(signInStepPlan({ ...b, bedrockTested: true })).toEqual({ kind: "make-default" });
    expect(signInStepPlan({ ...b, bedrockTested: true, isDefault: true })).toEqual({ kind: "done" });
  });

  it("nothing to sign in to is a skip; a key counts only once it was tested", () => {
    expect(signInStepPlan({ ...facts, target: { kind: "none" } })).toEqual({ kind: "skip" });
    // The demo AI needs no sign-in, so no sign-in happened.
    expect(signInStepPlan({ ...facts, target: { kind: "demo" } })).toEqual({ kind: "skip" });
    expect(signInStepPlan({ ...facts, target: { kind: "key", name: "anthropic" } })).toEqual({ kind: "skip" });
    expect(signInStepPlan({ ...facts, target: { kind: "key", name: "anthropic" }, providerTested: true })).toEqual({ kind: "done" });
  });
});

describe("a step counts as done only when its effect happened", () => {
  const facts = { folders: 1, apps: 1 };
  it("your AI: done when chat uses it, passed on when only remembered, skipped when not installed", () => {
    expect(advanceKind("ai", { ...facts, ai: "keep" })).toBe("next");
    expect(advanceKind("ai", { ...facts, ai: "make-default" })).toBe("next");
    expect(advanceKind("ai", { ...facts, ai: "remember" })).toBe("pass");
    expect(advanceKind("ai", { ...facts, ai: "missing" })).toBe("skip");
  });

  it("sign in: done only with a sign-in", () => {
    expect(advanceKind("sign-in", { ...facts, signIn: "done" })).toBe("next");
    expect(advanceKind("sign-in", { ...facts, signIn: "make-default" })).toBe("next");
    // Not installed is not an error: Next moves on, and the step is not called done.
    expect(advanceKind("sign-in", { ...facts, signIn: "skip" })).toBe("skip");
    expect(advanceKind("sign-in", facts)).toBe("skip");
  });

  it("folders with none added and apps with none on are skips; safety is done once saved", () => {
    expect(advanceKind("folders", facts)).toBe("next");
    expect(advanceKind("folders", { ...facts, folders: 0 })).toBe("skip");
    expect(advanceKind("apps", facts)).toBe("next");
    expect(advanceKind("apps", { ...facts, apps: 0 })).toBe("skip");
    expect(advanceKind("safety", { folders: 0, apps: 0 })).toBe("next");
  });

  it("a remembered AI is neither done nor skipped until the Sign in step finishes it", () => {
    let s = wizardReducer(initialWizard, { type: "pass" });
    expect(s).toEqual({ index: 1, saved: [], skipped: [] });
    expect(stepMark(s, 0)).toBe("todo");
    // Skipping the sign-in leaves it not done: the end line does not count it.
    expect(summaryLine(wizardReducer(s, { type: "skip" }).saved, "Demo AI")).toBe("0 of 5 steps done. Demo AI is your chat AI.");
    // The Sign in step made the tool the chat default: "Your AI" is done now, then Sign in.
    s = wizardReducer(wizardReducer(s, { type: "done", id: "ai" }), { type: "next" });
    expect(s).toEqual({ index: 2, saved: ["ai", "sign-in"], skipped: [] });
    // "done" also clears an earlier skip, and "pass" on the end screen does nothing.
    expect(wizardReducer({ index: 1, saved: [], skipped: ["ai"] }, { type: "done", id: "ai" })).toEqual({ index: 1, saved: ["ai"], skipped: [] });
    const end: WizardState = { index: SETUP_END, saved: [], skipped: [] };
    expect(wizardReducer(end, { type: "pass" })).toBe(end);
  });
});

describe("the Sign in button's flow", () => {
  /** A flow on fake polls: `polls` is every poll started, with whether it was stopped. */
  function flowWith(login: () => Promise<unknown>) {
    const polls: { stopped: boolean; o: PollOptions }[] = [];
    const events: string[] = [];
    const flow = createSignInFlow({
      login,
      check: async () => false,
      onOpening: (v) => events.push(`opening ${v}`),
      onWaiting: (v) => events.push(`waiting ${v}`),
      onError: (line) => events.push(`error ${line}`),
      startPoll: (o) => {
        const p = { stopped: false, o };
        polls.push(p);
        return () => void (p.stopped = true);
      },
    });
    return { flow, polls, events };
  }
  /** A login call the test answers by hand. */
  function heldLogin() {
    let release: () => void = () => undefined;
    let calls = 0;
    const login = (): Promise<void> => {
      calls += 1;
      return new Promise<void>((r) => (release = r));
    };
    return { login, release: () => release(), calls: () => calls };
  }

  it("the button is off while the window opens, then one poll starts", async () => {
    const h = heldLogin();
    const f = flowWith(h.login);
    const run = f.flow.signIn();
    expect(f.events).toContain("opening true");
    expect(f.polls).toHaveLength(0);
    h.release();
    await run;
    expect(f.events.slice(-2)).toEqual(["opening false", "waiting true"]);
    expect(f.polls).toHaveLength(1);
  });

  it("a second press while the window is opening does nothing: one login call, one poll", async () => {
    const h = heldLogin();
    const f = flowWith(h.login);
    const first = f.flow.signIn();
    await f.flow.signIn();
    expect(h.calls()).toBe(1);
    h.release();
    await first;
    expect(f.polls).toHaveLength(1);
    expect(f.polls[0]!.stopped).toBe(false);
  });

  it("a press after the window opened stops the first poll before the second starts", async () => {
    const f = flowWith(async () => undefined);
    await f.flow.signIn();
    await f.flow.signIn();
    expect(f.polls.map((p) => p.stopped)).toEqual([true, false]);
  });

  it("a close or step change DURING the login call starts no poll afterwards", async () => {
    const h = heldLogin();
    const f = flowWith(h.login);
    const run = f.flow.signIn();
    f.flow.cancel();
    h.release();
    await run;
    expect(f.polls).toHaveLength(0);
    expect(f.events).not.toContain("waiting true");
    // The button comes back on.
    expect(f.events.at(-1)).toBe("opening false");
  });

  it("a login call that fails after a cancel shows no red line on the next step", async () => {
    let fail: (e: Error) => void = () => undefined;
    const f = flowWith(() => new Promise<void>((_r, rej) => (fail = rej)));
    const run = f.flow.signIn();
    f.flow.cancel();
    fail(new Error("no display"));
    await run;
    expect(f.events.filter((e) => e.startsWith("error ") && e !== "error undefined")).toEqual([]);
  });

  it("cancel() stops a running poll; a window that does not open is one red line", async () => {
    const f = flowWith(async () => undefined);
    await f.flow.signIn();
    f.flow.cancel();
    expect(f.polls[0]!.stopped).toBe(true);
    expect(f.events.at(-1)).toBe("waiting false");
    const bad = flowWith(async () => {
      throw new Error("no display is available.");
    });
    await bad.flow.signIn();
    expect(bad.events).toContain("error The sign-in window did not open: no display is available. Press Sign in again.");
    expect(bad.polls).toHaveLength(0);
  });

  it("the poll giving up shows the timeout line and ends the wait", async () => {
    const f = flowWith(async () => undefined);
    await f.flow.signIn();
    f.polls[0]!.o.onGiveUp();
    expect(f.events.slice(-2)).toEqual(["waiting false", `error ${WIZARD_TEXT.signInTimeout}`]);
  });
});

describe("one poll at a time (the AWS Bedrock status poll)", () => {
  it("Check again restarts a poll that gave up, and never leaves two running", async () => {
    const t = fakeTimers();
    let checks = 0;
    let gaveUp = 0;
    const slot = pollSlot();
    const o = { check: async () => (checks++, false), onDone: () => undefined, onGiveUp: () => gaveUp++, everyMs: 1000, maxMs: 2000, ...t };
    slot.start(o);
    while (await t.fire());
    // The first poll ran out: nothing is waiting, the tick would stop updating.
    expect([checks, gaveUp, t.pending.size]).toEqual([2, 1, 0]);
    // Check again: a fresh poll runs its full time again.
    slot.start(o);
    expect(t.pending.size).toBe(1);
    while (await t.fire());
    expect([checks, gaveUp]).toEqual([4, 2]);
    // A restart while one is running stops the old one first.
    slot.start(o);
    slot.start(o);
    expect(t.pending.size).toBe(1);
    slot.stop();
    expect(t.pending.size).toBe(0);
  });
});

describe("the end line", () => {
  it("is one line: how many steps were done, and the chat AI", () => {
    expect(summaryLine(["ai", "sign-in", "safety"], "Claude")).toBe("3 of 5 steps done. Claude is your chat AI.");
    expect(summaryLine([], undefined)).toBe("0 of 5 steps done. No chat AI is set yet.");
  });
});

describe("the end screen follows the count of steps done", () => {
  it("nothing done on the demo AI: says so, offers Go back and the demo AI", () => {
    expect(endScreen([], "Demo AI")).toEqual({
      heading: "Nothing is set up yet",
      left: ["Your AI", "Sign in", "Folders", "Apps", "Safety"],
      leftLine: undefined,
      backLabel: "Go back",
      primaryLabel: "Try the Demo AI",
    });
  });

  it("nothing done while chat already has a real AI: the main button does not name the demo AI", () => {
    expect(endScreen([], "Claude")).toMatchObject({ heading: "Nothing is set up yet", backLabel: "Go back", primaryLabel: "Start a chat" });
    expect(endScreen([], undefined)).toMatchObject({ heading: "Nothing is set up yet", primaryLabel: "Start a chat" });
  });

  it.each([
    [["safety"], "Left to do: Your AI, Sign in, Folders, Apps."],
    [["folders", "apps", "safety"], "Left to do: Your AI, Sign in."],
    [["safety", "ai", "sign-in", "folders"], "Left to do: Apps."],
  ] as const)("some done (%j): Setup saved, and what is left in step order", (saved, leftLine) => {
    expect(endScreen(saved, "Demo AI")).toMatchObject({ heading: "Setup saved", leftLine, backLabel: "Back", primaryLabel: "Start a chat" });
  });

  it("all five done: You are set up, nothing left", () => {
    expect(endScreen(["ai", "sign-in", "folders", "apps", "safety"], "Claude")).toEqual({
      heading: "You are set up",
      left: [],
      leftLine: undefined,
      backLabel: "Back",
      primaryLabel: "Start a chat",
    });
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
