/**
 * server/builds/engines/strands.test.ts — the Strands build engine, driven end
 * to end through the real BuildRunner + a throwaway git repo, with a FAKE model
 * provider (no network, no credentials). Proves: the planner -> builder Graph
 * and the post-verify reviewer run with the right zod tools each; containment
 * holds inside the tools (an escape attempt comes back to the model as a tool
 * error and writes nothing); every model call and tool call lands on the build
 * timeline; reviewer verdicts gate ready/failed (no verdict = fail-closed);
 * model errors and cancellation settle the build; preflight is a real model
 * round trip whose failure is redacted; and an SDK that fails to load leaves
 * the engine constructible with a failing preflight (the server still starts).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Provider, StreamRequest } from "../../providers/base.js";
import type { SseEvent } from "../../../shared/types.js";
import { makeFixtureRepo, VERIFY_OK_TXT, type FixtureRepo } from "../testing.js";
import { BuildStore } from "../store.js";
import { BuildRunner } from "../runner.js";
import { createStrandsEngine, toProviderMessages, type StrandsModelTarget } from "./strands.js";

type Role = "planner" | "builder" | "reviewer";
type Step =
  | { text: string }
  | { tool: string; args: Record<string, unknown> }
  | { error: string }
  | { hang: true };

/** A scripted Provider: picks the role from the system prompt, the step from the turn count. */
class FakeProvider implements Provider {
  readonly name = "fake";
  readonly requests: { role: Role | "ping"; req: StreamRequest }[] = [];
  constructor(
    private readonly scripts: Partial<Record<Role, Step[]>>,
    private readonly ping: Step = { text: "OK" },
  ) {}
  async listModels() {
    return [{ id: "fake-model", label: "Fake", provider: "fake" }];
  }
  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    const role = (["planner", "builder", "reviewer"] as const).find((r) => req.system?.includes(`ROLE: ${r}`));
    this.requests.push({ role: role ?? "ping", req });
    const turn = req.messages.filter((m) => m.role === "assistant").length;
    const step = role ? (this.scripts[role]?.[turn] ?? { text: `${role} done` }) : this.ping;
    if ("hang" in step) {
      await new Promise<void>((resolve) => req.signal?.addEventListener("abort", () => resolve(), { once: true }));
      yield { type: "error", message: "aborted" };
      return;
    }
    if ("error" in step) {
      yield { type: "error", message: step.error };
      return;
    }
    if ("tool" in step) {
      yield { type: "text", delta: `calling ${step.tool}` };
      yield { type: "tool_call", id: `${role}-${turn}`, name: step.tool, args: step.args };
      yield { type: "token_usage", in: 10, out: 3 };
      return;
    }
    for (const part of [step.text.slice(0, 5), step.text.slice(5)]) if (part) yield { type: "text", delta: part };
    yield { type: "token_usage", in: 12, out: 4 };
  }
  toolsFor(role: Role): string[] {
    const r = this.requests.find((x) => x.role === role);
    return (r?.req.tools ?? []).map((t) => t.name).sort();
  }
}

let fx: FixtureRepo;
let buildsDir: string;
let store: BuildStore;

beforeEach(() => {
  fx = makeFixtureRepo("vs-strands-");
  buildsDir = path.join(fx.root, "home", "builds");
  store = new BuildStore({ dir: buildsDir });
});
afterEach(() => fx.cleanup());

const target = (provider: Provider, over: Partial<StrandsModelTarget> = {}): StrandsModelTarget => ({
  providerName: "fake",
  providerType: "bedrock",
  modelId: "fake-model",
  provider,
  ...over,
});

const HAPPY: Partial<Record<Role, Step[]>> = {
  planner: [{ tool: "read_file", args: { path: "README.md" } }, { text: "PLAN: 1. create ok.txt" }],
  builder: [
    { tool: "write_file", args: { path: "../escape.txt", content: "x" } },
    { tool: "write_file", args: { path: "ok.txt", content: "ok\n" } },
    { tool: "run_verify", args: {} },
    { text: "BUILT: added ok.txt" },
  ],
  reviewer: [{ tool: "record_verdict", args: { verdict: "approve", notes: "ok.txt present, verify green" } }, { text: "approved" }],
};

async function runWith(provider: FakeProvider, opts: Parameters<typeof createStrandsEngine>[0] extends infer O ? Partial<O> : never = {}) {
  const engine = createStrandsEngine({ resolveModel: () => target(provider), ...opts });
  const runner = new BuildRunner({ store, engines: [engine], buildsDir });
  await runner.saveProject({ id: "demo", name: "Demo", repoPath: fx.repo, baseBranch: "main", verify: VERIFY_OK_TXT });
  const b = runner.queue({ projectId: "demo", title: "add ok.txt", description: "create ok.txt so verify passes", engine: "strands" });
  const { done } = await runner.start(b.id);
  return { runner, engine, id: b.id, done };
}

describe("strands engine: full run with a fake model", () => {
  it("plans, builds, verifies and reviews to ready, tracing every step", async () => {
    const provider = new FakeProvider(HAPPY);
    const { id, done } = await runWith(provider);
    const b = await done;
    expect(b.status, b.error).toBe("ready");
    expect(fs.readFileSync(path.join(b.worktreePath!, "ok.txt"), "utf8")).toBe("ok\n");
    // The escape attempt wrote nothing outside the worktree.
    expect(fs.existsSync(path.join(buildsDir, id, "escape.txt"))).toBe(false);
    expect(fs.existsSync(path.join(fx.root, "home", "builds", "escape.txt"))).toBe(false);
    expect(b.plan).toContain("PLAN: 1. create ok.txt");
    expect(b.summary).toContain("BUILT: added ok.txt");
    expect(b.review).toEqual({ verdict: "approve", notes: "ok.txt present, verify green", by: "strands-reviewer" });

    // Each role got exactly its tool set (reviewer cannot write).
    expect(provider.toolsFor("planner")).toEqual(["list_files", "read_file"]);
    expect(provider.toolsFor("builder")).toEqual(["edit_file", "list_files", "read_file", "run_verify", "write_file"]);
    expect(provider.toolsFor("reviewer")).toEqual(["list_files", "read_file", "record_verdict"]);
    // The model id from Settings is what reaches the provider.
    expect(provider.requests.every((r) => r.req.model === "fake-model")).toBe(true);

    // The builder saw the planner's output (Graph edge), the reviewer saw the gate's evidence.
    const builderFirst = provider.requests.find((r) => r.role === "builder")!.req;
    expect(JSON.stringify(builderFirst.messages)).toContain("PLAN: 1. create ok.txt");
    const reviewerFirst = provider.requests.find((r) => r.role === "reviewer")!.req;
    const reviewerInput = JSON.stringify(reviewerFirst.messages);
    expect(reviewerInput).toContain("exit code 0");
    expect(reviewerInput).toContain("+ok");

    // Tool results flowed back as tool turns: the escape error reached the model.
    const builderSecond = provider.requests.filter((r) => r.role === "builder")[1]!.req;
    const toolTurn = builderSecond.messages.find((m) => m.role === "tool");
    expect(toolTurn?.isError).toBe(true);
    expect(toolTurn?.content).toMatch(/escapes the worktree/);

    const tl = store.timeline(id);
    const tools = tl.filter((e) => e.kind === "tool").map((e) => e.message);
    expect(tools).toEqual([
      "planner: read_file ok",
      "builder: write_file error",
      "builder: write_file ok",
      "builder: run_verify ok",
      "reviewer: record_verdict ok",
    ]);
    const engineLines = tl.filter((e) => e.kind === "engine").map((e) => e.message);
    expect(engineLines.some((m) => /^planner: model call 1/.test(m))).toBe(true);
    expect(engineLines.some((m) => /^builder: model call 4/.test(m))).toBe(true);
    expect(engineLines.some((m) => /^reviewer: model call/.test(m))).toBe(true);
    expect(engineLines).toContain("graph planner -> builder: COMPLETED");
    // The builder's first model call moved the build from planning to building.
    const states = tl.filter((e) => e.kind === "state").map((e) => e.message);
    expect(states).toContain("planning -> building");
    expect(states.at(-1)).toBe("reviewing -> ready");
  });

  it("fails the build when the reviewer rejects", async () => {
    const provider = new FakeProvider({
      ...HAPPY,
      reviewer: [{ tool: "record_verdict", args: { verdict: "reject", notes: "wrong approach" } }, { text: "no" }],
    });
    const b = await (await runWith(provider)).done;
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/reviewer: reject: wrong approach/);
  });

  it("is fail-closed when the reviewer never records a verdict", async () => {
    const provider = new FakeProvider({ ...HAPPY, reviewer: [{ text: "looks fine to me" }] });
    const b = await (await runWith(provider)).done;
    expect(b.status).toBe("failed");
    expect(b.review?.verdict).toBe("changes");
    expect(b.error).toMatch(/no verdict/);
  });

  it("accepts a JSON verdict in the reviewer's final text", async () => {
    const provider = new FakeProvider({ ...HAPPY, reviewer: [{ text: 'Verdict: {"verdict":"approve","notes":"fine"}' }] });
    const b = await (await runWith(provider)).done;
    expect(b.status, b.error).toBe("ready");
    expect(b.review?.notes).toBe("fine");
  });

  it("fails the build when the model errors, with the error on the record", async () => {
    const provider = new FakeProvider({ ...HAPPY, builder: [{ error: "ThrottlingException: slow down" }] });
    const b = await (await runWith(provider)).done;
    expect(b.status).toBe("failed");
    expect(b.error).toMatch(/builder/);
    expect(b.error).toMatch(/ThrottlingException/);
  });

  it("cancels cleanly while the builder's model call is in flight", async () => {
    const provider = new FakeProvider({ ...HAPPY, builder: [{ hang: true }] });
    const { runner, id, done } = await runWith(provider);
    for (let i = 0; i < 100 && !provider.requests.some((r) => r.role === "builder"); i++) await new Promise((r) => setTimeout(r, 20));
    runner.cancel(id);
    expect((await done).status).toBe("cancelled");
  });

  it("cuts a runaway agent off at the tool-call budget", async () => {
    const loop = Array.from({ length: 6 }, (_, i) => ({ tool: "write_file", args: { path: `f${i}.txt`, content: "x" } }));
    const provider = new FakeProvider({ ...HAPPY, builder: [...loop, { text: "stopped" }] });
    const { id, done } = await runWith(provider, { maxToolCalls: 3 });
    await done;
    const tl = store.timeline(id).filter((e) => e.kind === "tool" && e.message.startsWith("builder: write_file"));
    expect(tl.filter((e) => e.message.endsWith("ok"))).toHaveLength(3);
    expect(tl.filter((e) => e.message.endsWith("refused"))).toHaveLength(3);
  });
});

describe("strands engine: preflight", () => {
  it("is ok after a real round trip to the configured model", async () => {
    const provider = new FakeProvider({});
    const engine = createStrandsEngine({ resolveModel: () => target(provider) });
    expect(await engine.preflight()).toEqual({ ok: true });
    expect(provider.requests.map((r) => r.role)).toEqual(["ping"]);
  });

  it("fails, redacted, when the model call is denied (expired or missing permission)", async () => {
    const akia = "AKIA" + "ZZZZZZZZZZZZZZZZ";
    const provider = new FakeProvider({}, { error: `AccessDeniedException: ${akia} is not authorized to perform bedrock:InvokeModelWithResponseStream` });
    const engine = createStrandsEngine({ resolveModel: () => target(provider) });
    const pf = await engine.preflight();
    expect(pf.ok).toBe(false);
    expect(pf.reason).toMatch(/InvokeModelWithResponseStream/);
    expect(pf.reason).not.toContain(akia);
    expect(pf.remedy).toMatch(/Settings/);
  });

  it("fails when the ping hangs past its timeout", async () => {
    const provider = new FakeProvider({}, { hang: true });
    const engine = createStrandsEngine({ resolveModel: () => target(provider), pingTimeoutMs: 150 });
    const pf = await engine.preflight();
    expect(pf).toMatchObject({ ok: false });
    expect(pf.reason).toMatch(/timed out/);
  });

  it("refuses the mock provider and a missing model id without calling the model", async () => {
    const provider = new FakeProvider({});
    const mock = createStrandsEngine({ resolveModel: () => target(provider, { providerType: "mock" }) });
    expect((await mock.preflight()).reason).toMatch(/mock/);
    const noModel = createStrandsEngine({ resolveModel: () => target(provider, { modelId: undefined }) });
    expect((await noModel.preflight()).reason).toMatch(/model/);
    const missing = createStrandsEngine({
      resolveModel: () => {
        throw new Error("no provider configured");
      },
    });
    expect((await missing.preflight()).reason).toMatch(/no provider configured/);
    expect(provider.requests).toEqual([]);
  });

  it("an SDK that fails to load leaves the engine constructible with a failing preflight", async () => {
    const provider = new FakeProvider({});
    const engine = createStrandsEngine({
      resolveModel: () => target(provider),
      loadSdk: () => Promise.reject(new Error("Cannot find module '@strands-agents/sdk'")),
    });
    expect(engine.id).toBe("strands");
    const pf = await engine.preflight();
    expect(pf.ok).toBe(false);
    expect(pf.reason).toMatch(/Strands SDK could not be loaded/);
    expect(provider.requests).toEqual([]);
  });
});

describe("toProviderMessages", () => {
  it("maps text, tool use and tool results (incl. errors and JSON) onto provider turns", () => {
    const out = toProviderMessages([
      { role: "user", content: [{ type: "textBlock", text: "do it" }] },
      {
        role: "assistant",
        content: [
          { type: "textBlock", text: "calling" },
          { type: "toolUseBlock", name: "read_file", toolUseId: "t1", input: { path: "a" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "toolResultBlock", toolUseId: "t1", status: "error", content: [{ type: "textBlock", text: "nope" }] },
          { type: "toolResultBlock", toolUseId: "t2", status: "success", content: [{ type: "jsonBlock", json: { n: 1 } }] },
        ],
      },
    ]);
    expect(out).toEqual([
      { role: "user", content: "do it" },
      { role: "assistant", content: "calling", toolCalls: [{ id: "t1", name: "read_file", args: { path: "a" } }] },
      { role: "tool", toolCallId: "t1", content: "nope", isError: true },
      { role: "tool", toolCallId: "t2", content: '{"n":1}', isError: false },
    ]);
  });
});
