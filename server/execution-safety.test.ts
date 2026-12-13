/**
 * Phase A execution-safety regressions (22 Oct 2026): built-in allowlist at
 * dispatch, hard-deny recheck of human-edited args, and the delegation ceiling.
 * Scripted MockProvider + recording tools only: no real model, shell or network.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runChat } from "./sse.js";
import { MockProvider } from "./providers/mock.js";
import { ToolRegistry, type Tool, type ToolContext } from "./tools/registry.js";
import { Sandbox } from "./tools/sandbox.js";
import { ApprovalEngine, YoloController } from "./approval/engine.js";
import { deriveChildRun, stricterMode, type DelegationScope } from "./approval/delegation.js";
import { BUILTIN_AGENTS } from "./agents/loader.js";
import type { AgentSpec, ApprovalDecision, ApprovalMode, SseEvent } from "../shared/types.js";

let root: string;
let home: string;
let ran: Array<{ tool: string; args: Record<string, unknown> }>;
let scopes: DelegationScope[];
const general = BUILTIN_AGENTS.find((a) => a.name === "general")!;

function rec(name: string, readOnly: boolean): Tool {
  return {
    name,
    description: name,
    readOnly,
    inputSchema: { type: "object" },
    async run(args) {
      ran.push({ tool: name, args });
      return { result: `ran ${name}` };
    },
  };
}
function registry(): ToolRegistry {
  const r = new ToolRegistry();
  r.register(rec("read_file", true));
  r.register(rec("write_file", false));
  r.register(rec("shell", false));
  r.register({
    ...rec("spawn_subagent", false),
    async run(args, ctx) {
      return { result: (await ctx.spawnSubagent?.(String(args["agent"]), String(args["prompt"]))) ?? "no spawner" };
    },
  });
  return r;
}
const agent = (over: Partial<AgentSpec>): AgentSpec => ({ ...general, tools: undefined, ...over }) as AgentSpec;
let ctx: ToolContext;
let yolo: YoloController;
let engine: ApprovalEngine;
let audit: Array<{ tool: string; args: Record<string, unknown>; reason: string }>;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-xs-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-xs-home-"));
  ran = [];
  scopes = [];
  audit = [];
  yolo = new YoloController();
  engine = new ApprovalEngine({
    auditLogPath: path.join(home, "audit.log"),
    yolo,
    appendAudit: (e) => void audit.push({ tool: e.tool, args: e.args, reason: e.reason }),
  });
  ctx = {
    sandbox: new Sandbox([root]),
    memoryDir: path.join(home, "memory"),
    todos: { items: [] },
    spawnSubagent: async (_a, _p, scope) => {
      if (scope) scopes.push(scope);
      return "child done";
    },
  };
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

async function run(a: AgentSpec, prompt: string, mode: ApprovalMode, extra: Partial<Parameters<typeof runChat>[0]> = {}) {
  const events: SseEvent[] = [];
  for await (const ev of runChat({
    provider: new MockProvider(),
    registry: registry(),
    engine,
    toolCtx: ctx,
    agent: a,
    model: "mock-small",
    messages: [{ role: "user", content: prompt }],
    approvalMode: mode,
    ...extra,
  }))
    events.push(ev);
  return events;
}
const results = (evs: SseEvent[]) => evs.filter((e): e is Extract<SseEvent, { type: "tool_result" }> => e.type === "tool_result");

describe("built-in allowlist is enforced at dispatch", () => {
  for (const mode of ["ask", "trust-reads", "trust", "yolo"] as ApprovalMode[]) {
    it(`blocks an unoffered built-in under ${mode}, even with a session grant`, async () => {
      const evs = await run(agent({ tools: ["read_file"] }), 'CALL:write_file:{"path":"x","content":"y"}', mode, {
        sessionTrust: new Set(["write_file"]),
        waitForApproval: async (r) => ({ id: r.id, decision: "approve", auto: false }),
      });
      expect(ran).toEqual([]);
      expect(results(evs)[0]).toMatchObject({ isError: true });
      expect(results(evs)[0]!.result).toMatch(/not in the tool allowlist/);
    });
  }
  it("still runs an allowlisted tool (no regression)", async () => {
    await run(agent({ tools: ["read_file"] }), 'CALL:read_file:{"path":"a"}', "trust");
    expect(ran.map((r) => r.tool)).toEqual(["read_file"]);
  });
});

describe("edited approval args are re-checked against the hard-deny list", () => {
  const edit = (cmd: string) => async (r: { id: string }): Promise<ApprovalDecision> => ({
    id: r.id,
    decision: "approve",
    auto: false,
    editedArgs: { command: cmd },
  });
  it("denies a benign call edited into a hard-denied command; nothing executes", async () => {
    const evs = await run(agent({}), 'CALL:shell:{"command":"echo hi"}', "ask", { waitForApproval: edit("rm -rf /") });
    expect(ran).toEqual([]);
    expect(results(evs)[0]!.result).toMatch(/blocked: edited arguments/);
  });
  it("negative control: a benign edit runs with the edited args and audits them", async () => {
    await run(agent({}), 'CALL:shell:{"command":"echo hi"}', "ask", { waitForApproval: edit("echo bye") });
    expect(ran).toEqual([{ tool: "shell", args: { command: "echo bye" } }]);
    expect(audit.some((a) => a.reason === "human-edited args approved" && (a.args as { command: string }).command === "echo bye")).toBe(true);
  });
});

describe("delegation ceiling", () => {
  it("runChat hands the parent's agent, effective mode, signal and deadline to the spawner", async () => {
    const ac = new AbortController();
    const parent = agent({ tools: ["spawn_subagent", "read_file"] });
    const deadlineAt = Date.now() + 60_000;
    await run(parent, 'CALL:spawn_subagent:{"agent":"kid","prompt":"p"}', "trust", { signal: ac.signal, deadlineAt });
    expect(scopes).toHaveLength(1);
    expect(scopes[0]!.parent.name).toBe(parent.name);
    expect(scopes[0]!.approvalMode).toBe("trust");
    expect(scopes[0]!.deadlineAt).toBe(deadlineAt);
    ac.abort();
    expect(scopes[0]!.signal!.aborted).toBe(true);
  });
  it("an active YOLO grant is recorded as parent mode but a child can never inherit it", async () => {
    yolo.activate(60, "ask");
    await run(agent({}), 'CALL:spawn_subagent:{"agent":"kid","prompt":"p"}', "ask");
    expect(scopes[0]!.approvalMode).toBe("yolo");
    expect(deriveChildRun(scopes[0]!, agent({ approvalMode: "yolo" })).approvalMode).toBe("trust");
  });
  it("delegated runs ignore the interactive YOLO grant in the engine", async () => {
    yolo.activate(60, "ask");
    await run(agent({ approvalMode: "ask" }), 'CALL:write_file:{"path":"x","content":"y"}', "ask", { delegated: true });
    expect(ran).toEqual([]); // no approver: needs-approval fails closed
    ran = [];
    await run(agent({ approvalMode: "ask" }), 'CALL:write_file:{"path":"x","content":"y"}', "ask"); // control: YOLO applies
    expect(ran.map((r) => r.tool)).toEqual(["write_file"]);
  });
  it("deriveChildRun intersects tools, MCP servers and modes", () => {
    const scope: DelegationScope = { parent: agent({ tools: ["read_file", "grep"], mcpServers: ["a"] }), approvalMode: "trust-reads" };
    const c = deriveChildRun(scope, agent({ tools: ["read_file", "write_file"], mcpServers: ["a", "b"], approvalMode: "trust" }));
    expect(c.agent.tools).toEqual(["read_file"]);
    expect(c.agent.mcpServers).toEqual(["a"]);
    expect(c.approvalMode).toBe("trust-reads");
    expect(deriveChildRun(scope, agent({ approvalMode: "ask" })).approvalMode).toBe("ask");
    expect(deriveChildRun(scope, agent({})).agent.tools).toEqual(["read_file", "grep"]); // child "all" => parent's list
    expect(deriveChildRun({ ...scope, parent: agent({ mcpServers: ["*"] }) }, agent({ mcpServers: ["b"] })).agent.mcpServers).toEqual(["b"]);
    expect(deriveChildRun({ ...scope, parent: agent({ mcpServers: undefined }) }, agent({ mcpServers: ["*"] })).agent.mcpServers).toEqual([]);
    expect(stricterMode("yolo", "ask")).toBe("ask");
  });
  it("a child run stops when the parent deadline has passed or the parent signal aborted", async () => {
    const past = await run(agent({}), 'CALL:read_file:{"path":"a"}', "trust", { deadlineAt: Date.now() - 1 });
    expect(ran).toEqual([]);
    expect(past.at(-1)).toEqual({ type: "done" });
    const ac = new AbortController();
    ac.abort();
    await run(agent({}), 'CALL:read_file:{"path":"a"}', "trust", { signal: ac.signal });
    expect(ran).toEqual([]);
  });
});

describe("cancellation / deadline race promises that ignore the signal", () => {
  const hang = <T,>() => new Promise<T>(() => undefined);
  const withTimeout = <T,>(p: Promise<T>) =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("TEST TIMEOUT: runChat did not stop")), 2000))]);
  const collectAll = async (extra: Partial<Parameters<typeof runChat>[0]>, provider?: unknown) => {
    const evs: SseEvent[] = [];
    await withTimeout(
      (async () => {
        for await (const ev of runChat({
          provider: (provider ?? new MockProvider()) as never,
          registry: registry(),
          engine,
          toolCtx: ctx,
          agent: agent({}),
          model: "m",
          messages: [{ role: "user", content: 'CALL:read_file:{"path":"a"}' }],
          approvalMode: "ask",
          ...extra,
        }))
          evs.push(ev);
      })(),
    );
    return evs;
  };
  const stuckProvider = { name: "stuck", stream: () => ({ [Symbol.asyncIterator]: () => ({ next: () => hang() }) }) };
  const isStopped = (evs: SseEvent[], msg: RegExp) => {
    expect(evs.some((e) => e.type === "error" && msg.test(e.message))).toBe(true);
    expect(evs.at(-1)).toEqual({ type: "done" });
  };

  it("a provider that never yields and ignores the signal is abandoned on cancel (error, not success)", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    isStopped(await collectAll({ signal: ac.signal }, stuckProvider), /cancelled/);
  });
  it("the same stuck provider hits the deadline", async () => {
    isStopped(await collectAll({ deadlineAt: Date.now() + 30 }, stuckProvider), /deadline/);
  });
  it("a delegated child that inherits the parent's combined signal reports the deadline, not a cancel", async () => {
    const ac = new AbortController();
    const parentSignal = AbortSignal.any([ac.signal, AbortSignal.timeout(30)]);
    isStopped(await collectAll({ signal: parentSignal, deadlineAt: Date.now() + 30, delegated: true }, stuckProvider), /^run deadline exceeded$/);
  });
  it("an already-expired deadline reports the deadline, for the run and for a child started after it", async () => {
    isStopped(await collectAll({ deadlineAt: Date.now() - 1 }), /^run deadline exceeded$/);
    const expired = AbortSignal.any([new AbortController().signal, AbortSignal.abort(new DOMException("late", "TimeoutError"))]);
    isStopped(await collectAll({ signal: expired, deadlineAt: Date.now() - 1, delegated: true }), /^run deadline exceeded$/);
    expect(ran).toEqual([]);
  });
  it("a caller cancel wins over a passed deadline when both fired", async () => {
    const ac = new AbortController();
    ac.abort();
    isStopped(await collectAll({ signal: ac.signal, deadlineAt: Date.now() - 1 }), /^run cancelled$/);
  });
  it("a human approval that never resolves is abandoned on cancel and the tool never runs", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    isStopped(await collectAll({ signal: ac.signal, waitForApproval: () => hang() }), /cancelled/);
    expect(ran).toEqual([]);
  });
  it("cancel during approval that then approves late never executes the tool", async () => {
    const ac = new AbortController();
    const evs = await collectAll({
      signal: ac.signal,
      waitForApproval: async (r) => {
        ac.abort();
        return { id: r.id, decision: "approve", auto: false };
      },
    });
    isStopped(evs, /cancelled/);
    expect(ran).toEqual([]);
  });
  it("a tool that ignores the signal is abandoned; ToolContext.signal is provided", async () => {
    const ac = new AbortController();
    const reg = new ToolRegistry();
    let seen: AbortSignal | undefined;
    reg.register({ name: "read_file", description: "", readOnly: true, inputSchema: {}, run: (_a, c) => ((seen = c.signal), setTimeout(() => ac.abort(), 20), hang()) });
    const evs: SseEvent[] = [];
    await withTimeout(
      (async () => {
        for await (const ev of runChat({ provider: new MockProvider(), registry: reg, engine, toolCtx: ctx, agent: agent({}), model: "m", signal: ac.signal, messages: [{ role: "user", content: 'CALL:read_file:{"path":"a"}' }], approvalMode: "trust" })) evs.push(ev);
      })(),
    );
    expect(seen).toBeDefined();
    isStopped(evs, /cancelled/);
    expect(results(evs).some((r) => r.isError && r.result === "cancelled")).toBe(true);
  });
});

describe("approve-session is granted only after the edited-args recheck", () => {
  const approveSession = (cmd: string) => async (r: { id: string }): Promise<ApprovalDecision> => ({ id: r.id, decision: "approve-session", auto: false, editedArgs: { command: cmd } });
  it("a hard-denied edit leaves NO session grant", async () => {
    const trust = new Set<string>();
    await run(agent({}), 'CALL:shell:{"command":"echo hi"}', "ask", { sessionTrust: trust, waitForApproval: approveSession("rm -rf /") });
    expect(trust.has("shell")).toBe(false);
  });
  it("negative control: a clean edit does grant it", async () => {
    const trust = new Set<string>();
    await run(agent({}), 'CALL:shell:{"command":"echo hi"}', "ask", { sessionTrust: trust, waitForApproval: approveSession("echo ok") });
    expect(trust.has("shell")).toBe(true);
  });
});

describe("shell tool cancellation", () => {
  it("refuses explicitly on native Windows without spawning", async () => {
    const { shellTool } = await import("./tools/builtins/shell.js");
    const r = await shellTool.run({ command: "echo hi" }, { ...ctx, signal: undefined });
    if (process.platform === "win32") {
      expect(r.isError).toBe(true);
      expect(r.result).toMatch(/unsupported on native Windows/);
    } else {
      expect(r.result).toMatch(/hi/);
    }
  });
  it.skipIf(process.platform === "win32")("posix: abort kills the process group and resolves only after it is reaped", async () => {
    const { shellTool } = await import("./tools/builtins/shell.js");
    const ac = new AbortController();
    const marker = path.join(root, "late.txt");
    setTimeout(() => ac.abort(), 200);
    const r = await shellTool.run({ command: `(sleep 2; echo late > '${marker}') & wait` }, { ...ctx, signal: ac.signal });
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/cancelled/);
    await new Promise((res) => setTimeout(res, 2500));
    expect(fs.existsSync(marker)).toBe(false);
  });
});
