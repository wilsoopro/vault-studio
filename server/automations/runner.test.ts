/**
 * server/automations/runner.test.ts — the unattended run's failure finalisation.
 *
 * A run that throws or rejects mid-run (a provider/tool error that escapes the
 * stream, a session write that throws, or the run's own finalising store write)
 * must ALWAYS finish the run record as "error" with the error text and let the
 * `done` promise RESOLVE — the scheduler releases the run's per-job/global slot
 * when `done` settles, so a rejecting `done` would both leave the record
 * "running" forever and (before fix 4's slot release) leak the slot.
 *
 * The heavy collaborators (runChat / consumeChatRun / loadAgents /
 * resolveProviderName) are stubbed so this isolates runner.ts's own
 * error-handling. The AutomationStore and SessionStore are real, on temp paths.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomationStore } from "./store.js";
import { SessionStore } from "../session/store.js";
import { AutomationRunner, type AutomationRunnerDeps, type RunSpec } from "./runner.js";
import { ConfigSchema, type Config, type SseEvent } from "../../shared/types.js";
import { consumeChatRun } from "../chat-run.js";
import type { ChatRunSummary } from "../chat-run.js";

// runChat is never actually consumed here (consumeChatRun is stubbed), but it is
// invoked synchronously inside begin(), so it must return an async iterable.
vi.mock("../sse.js", () => ({
  runChat: vi.fn(() => (async function* () {})()),
}));
// Classify + persist loop is stubbed per-test to resolve or reject.
vi.mock("../chat-run.js", () => ({
  consumeChatRun: vi.fn(),
}));
// A single ready agent so begin() does not short-circuit on misconfiguration.
vi.mock("../agents/loader.js", () => ({
  loadAgents: vi.fn(() => [{ name: "general", provider: "mock", model: "mock-small" }]),
}));
vi.mock("../providers/registry.js", () => ({
  resolveProviderName: vi.fn((_config: unknown, name?: string) => name ?? "mock"),
  // Round S2: the runner's "is this provider configured?" check (own-key lookup).
  providerConfigOf: vi.fn((cfg: Config, name: string) => (Object.hasOwn(cfg.providers, name) ? cfg.providers[name] : undefined)),
}));

let dir: string;
let store: AutomationStore;
let sessions: SessionStore;
let events: { session: string; ev: SseEvent }[];
let deps: AutomationRunnerDeps;

const config: Config = ConfigSchema.parse({
  providers: { mock: { type: "mock" } },
  defaultProvider: "mock",
  defaultModel: "mock-small",
  workspaceRoots: ["/tmp"],
});

const spec: RunSpec = {
  ownerKind: "job",
  ownerId: "job-1",
  name: "Nightly",
  prompt: "do the thing",
  agent: "general",
  approvalMode: "trust-reads",
  trigger: "manual",
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-runner-"));
  store = new AutomationStore(path.join(dir, "automations.json"));
  sessions = new SessionStore(path.join(dir, "sessions"));
  events = [];
  deps = {
    config,
    store,
    sessions,
    // Unused: runChat/consumeChatRun are stubbed, so these are never touched.
    registry: {} as AutomationRunnerDeps["registry"],
    engine: {} as AutomationRunnerDeps["engine"],
    toolCtx: {} as AutomationRunnerDeps["toolCtx"],
    makeProvider: () => ({}) as ReturnType<AutomationRunnerDeps["makeProvider"]>,
    loadAgentsOpts: {} as AutomationRunnerDeps["loadAgentsOpts"],
    broadcast: (session, ev) => {
      events.push({ session, ev });
    },
  };
  vi.mocked(consumeChatRun).mockReset();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("AutomationRunner failure finalisation", () => {
  it("finalises the run as error (and resolves done) when the run rejects mid-run", async () => {
    // A provider/tool error (or a session write) that escapes the stream shows up
    // as a rejected consumeChatRun. Before the fix this rejected `done` and left
    // the record "running"; now it must finish as "error" with the text.
    vi.mocked(consumeChatRun).mockRejectedValueOnce(new Error("provider exploded"));

    const runner = new AutomationRunner(deps);
    const { run, done } = runner.begin(spec);
    expect(run.status).toBe("running");

    const terminal = await done; // before the fix: this REJECTS → test fails
    expect(terminal.status).toBe("error");
    expect(terminal.error).toBe("provider exploded");

    // The persisted record is finalised, never left "running".
    const persisted = store.listRuns("job", "job-1");
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.status).toBe("error");
    expect(persisted[0]!.error).toBe("provider exploded");

    // The reason is surfaced into the run's session so opening it explains.
    expect(
      events.some((e) => e.session === run.sessionId && e.ev.type === "error" && e.ev.message === "provider exploded"),
    ).toBe(true);
  });

  it("still resolves done as error when the finalising store write itself throws", async () => {
    // The clean run completes, but persisting its terminal record fails (a disk
    // error). `done` must not reject — the scheduler releases the slot on settle,
    // and the returned record must still read "error".
    vi.mocked(consumeChatRun).mockResolvedValueOnce({ status: "ok" } as ChatRunSummary);
    vi.spyOn(store, "updateRun").mockImplementation(() => {
      throw new Error("disk full");
    });

    const runner = new AutomationRunner(deps);
    const { done } = runner.begin(spec);

    const terminal = await done; // before the fix: this REJECTS → test fails
    expect(terminal.status).toBe("error");
    expect(terminal.error).toBe("disk full");
  });

  it("records a clean run as its reported status", async () => {
    // Sanity: the happy path is unchanged by the error wrapping.
    vi.mocked(consumeChatRun).mockResolvedValueOnce({ status: "ok" } as ChatRunSummary);

    const runner = new AutomationRunner(deps);
    const { done } = runner.begin(spec);
    const terminal = await done;
    expect(terminal.status).toBe("ok");

    const persisted = store.listRuns("job", "job-1");
    expect(persisted[0]!.status).toBe("ok");
  });
});
