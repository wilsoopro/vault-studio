/**
 * server/builds/engines/strands.ts — the Strands Agents build engine (phase 3,
 * item 3).
 *
 * Shape of a run:
 *   run()     a Strands Graph   planner -> builder
 *               planner  read-only tools (list_files, read_file); writes the plan
 *               builder  list/read/write/edit + run_verify; makes the change
 *   (the runner then commits and runs the project's verify gate itself)
 *   review()  a Strands Agent   reviewer
 *               read-only tools + record_verdict; sees the committed diff and
 *               the gate's real verify output, not the builder's claims
 *
 * The reviewer runs after the verify gate rather than as a third Graph node so
 * it judges what was actually committed and verified. No verdict recorded =
 * fail-closed ("changes"), so silence never ships.
 *
 * Model: the agents talk to the model through ProviderModel, a Strands `Model`
 * that wraps the app's own Provider layer. Whatever Settings configures
 * (Bedrock with profile / region / role, Anthropic, OpenAI-compatible) is what
 * the engine uses, with the same credential handling as chat. Tests inject a
 * fake Provider, so no network or credentials are needed.
 *
 * Every model call and tool call is traced to the build timeline (redacted by
 * the store). Tools enforce containment on every call via ctx.files, and each
 * agent has a tool-call budget so a looping model cannot run forever.
 *
 * The SDK is imported LAZILY: if it fails to load, the engine still exists and
 * its preflight reports why, and the server starts normally.
 */
import { z } from "zod";
import type * as StrandsSdk from "@strands-agents/sdk";
import type { BuildReview, EnginePreflight, ProviderMessage } from "../../../shared/types.js";
import type { Provider, ToolSpec } from "../../providers/base.js";
import { redactString } from "../../redact.js";
import type { BuildEngine, EngineContext, EngineRunResult, ReviewEvidence } from "./types.js";

type Sdk = typeof StrandsSdk;
type Role = "planner" | "builder" | "reviewer";

/** What the engine needs to reach a model: resolved from Settings on every call. */
export interface StrandsModelTarget {
  providerName: string;
  providerType: string;
  modelId?: string;
  provider: Provider;
}

export interface StrandsEngineOptions {
  /** Resolve the model from Settings (called per run/preflight, so edits apply without a restart). */
  resolveModel: () => StrandsModelTarget;
  /** Override the SDK loader (tests simulate a load failure). */
  loadSdk?: () => Promise<Sdk>;
  /** Tool calls allowed per agent per run (default 60). */
  maxToolCalls?: number;
  /** Preflight ping timeout (default 20 s). */
  pingTimeoutMs?: number;
  /** Literal secrets scrubbed from preflight reasons. */
  secrets?: string[];
}

/* ------------------------------------------------------------------ *
 * Message conversion (Strands -> app provider turns)
 * ------------------------------------------------------------------ */

/** Structural view of the Strands content blocks we translate (class instances or plain data). */
interface BlockLike {
  type: string;
  text?: string;
  name?: string;
  toolUseId?: string;
  input?: unknown;
  status?: "success" | "error";
  json?: unknown;
  content?: BlockLike[];
}
interface MessageLike {
  role: string;
  content: readonly BlockLike[];
}

function blocksText(blocks: readonly BlockLike[] | undefined): string {
  return (blocks ?? [])
    .map((b) => (b.type === "textBlock" ? (b.text ?? "") : b.type === "jsonBlock" ? JSON.stringify(b.json) : ""))
    .filter((s) => s !== "")
    .join("\n\n");
}

/**
 * Convert Strands messages into the app's ProviderMessage turns: assistant
 * text + tool calls, and each tool result as its own `tool` turn (the shape
 * every app provider adapter already converts for its upstream API).
 */
export function toProviderMessages(messages: readonly MessageLike[]): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      const toolCalls = m.content
        .filter((b) => b.type === "toolUseBlock")
        .map((b) => ({
          id: String(b.toolUseId),
          name: String(b.name),
          args: b.input && typeof b.input === "object" ? (b.input as Record<string, unknown>) : {},
        }));
      out.push({ role: "assistant", content: blocksText(m.content), ...(toolCalls.length ? { toolCalls } : {}) });
      continue;
    }
    // A user message carries the original prompt text and/or tool results.
    for (const b of m.content) {
      if (b.type !== "toolResultBlock") continue;
      out.push({ role: "tool", toolCallId: String(b.toolUseId), content: blocksText(b.content), isError: b.status === "error" });
    }
    const text = blocksText(m.content);
    if (text) out.push({ role: "user", content: text });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * ProviderModel: a Strands Model over an app Provider
 * ------------------------------------------------------------------ */

interface ModelHooks {
  role: Role;
  target: StrandsModelTarget;
  /** Run-level signal (cancel / budget), combined with the SDK's own. */
  signal: AbortSignal;
  onCall: (n: number, info: { in: number; out: number; toolCalls: string[] }) => void;
  onFirstCall?: () => void;
}

type ProviderModelCtor = new (hooks: ModelHooks) => StrandsSdk.Model;

/** The class is built after the SDK loads, because it must extend the SDK's Model. */
function makeProviderModelClass(sdk: Sdk): ProviderModelCtor {
  class ProviderModel extends sdk.Model {
    private cfg: StrandsSdk.BaseModelConfig;
    private calls = 0;
    constructor(private readonly hooks: ModelHooks) {
      super();
      this.cfg = { modelId: hooks.target.modelId ?? "" };
    }
    updateConfig(c: StrandsSdk.BaseModelConfig): void {
      this.cfg = { ...this.cfg, ...c };
    }
    getConfig(): StrandsSdk.BaseModelConfig {
      return this.cfg;
    }
    async *stream(messages: StrandsSdk.Message[], options?: StrandsSdk.StreamOptions): AsyncIterable<StrandsSdk.ModelStreamEvent> {
      const n = ++this.calls;
      if (n === 1) this.hooks.onFirstCall?.();
      const signals = [this.hooks.signal, options?.cancelSignal].filter((s): s is AbortSignal => Boolean(s));
      const tools: ToolSpec[] = (options?.toolSpecs ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: (t.inputSchema as Record<string, unknown> | undefined) ?? { type: "object", properties: {} },
      }));
      const system = typeof options?.systemPrompt === "string" ? options.systemPrompt : undefined;
      const usage = { in: 0, out: 0 };
      const toolNames: string[] = [];
      let textOpen = false;

      yield { type: "modelMessageStartEvent", role: "assistant" };
      for await (const ev of this.hooks.target.provider.stream({
        messages: toProviderMessages(messages as unknown as MessageLike[]),
        ...(system ? { system } : {}),
        ...(tools.length ? { tools } : {}),
        model: this.hooks.target.modelId ?? "",
        signal: AbortSignal.any(signals),
      })) {
        if (ev.type === "text") {
          if (!textOpen) {
            yield { type: "modelContentBlockStartEvent" };
            textOpen = true;
          }
          yield { type: "modelContentBlockDeltaEvent", delta: { type: "textDelta", text: ev.delta } };
        } else if (ev.type === "tool_call") {
          if (textOpen) {
            yield { type: "modelContentBlockStopEvent" };
            textOpen = false;
          }
          toolNames.push(ev.name);
          yield { type: "modelContentBlockStartEvent", start: { type: "toolUseStart", name: ev.name, toolUseId: ev.id } };
          yield { type: "modelContentBlockDeltaEvent", delta: { type: "toolUseInputDelta", input: JSON.stringify(ev.args ?? {}) } };
          yield { type: "modelContentBlockStopEvent" };
        } else if (ev.type === "token_usage") {
          usage.in += ev.in;
          usage.out += ev.out;
        } else if (ev.type === "error") {
          // Prefix the role so a failed build says which agent's model call broke.
          throw new Error(`${this.hooks.role}: model error: ${ev.message}`);
        }
      }
      if (textOpen) yield { type: "modelContentBlockStopEvent" };
      this.hooks.onCall(n, { ...usage, toolCalls: toolNames });
      yield { type: "modelMessageStopEvent", stopReason: toolNames.length ? "toolUse" : "endTurn" };
      yield { type: "modelMetadataEvent", usage: { inputTokens: usage.in, outputTokens: usage.out, totalTokens: usage.in + usage.out } };
    }
  }
  return ProviderModel;
}

/* ------------------------------------------------------------------ *
 * Prompts
 * ------------------------------------------------------------------ */

// Each prompt carries a "ROLE: <name>" marker; the model never needs it, but it
// keeps traces and scripted test providers unambiguous about which agent spoke.
const COMMON = [
  "You work inside one git worktree of the project. All paths are relative to its root.",
  "You cannot run shell commands, use the network, push, or touch anything outside the worktree.",
].join(" ");

const PROMPTS: Record<Role, string> = {
  planner: [
    "ROLE: planner",
    COMMON,
    "Read what you need, then reply with a short numbered plan: which files to change and how, and how the project's verify command will prove it.",
    "Do not write files.",
  ].join("\n"),
  builder: [
    "ROLE: builder",
    COMMON,
    "Implement the plan with the file tools. Prefer edit_file for small changes. Call run_verify to check your work and fix failures.",
    "When finished, reply with a one-paragraph summary of what you changed.",
  ].join("\n"),
  reviewer: [
    "ROLE: reviewer",
    COMMON,
    "Review the committed change against the task. You may read files but not change them.",
    "Call record_verdict exactly once: approve only if the change does what the task asks and verify passed; otherwise changes (fixable) or reject.",
  ].join("\n"),
};

function taskText(ctx: EngineContext): string {
  const d = ctx.build.description?.trim();
  return `Task: ${ctx.build.title}${d ? `\n\nDetails:\n${d}` : ""}\n\nProject verify command: ${JSON.stringify(ctx.project.verify)}`;
}

/** First `{...}` containing "verdict" in a reviewer's text, as a fallback to the tool. */
const VerdictSchema = z.object({ verdict: z.enum(["approve", "changes", "reject"]), notes: z.string().default("") });
function parseVerdictText(text: string): z.infer<typeof VerdictSchema> | undefined {
  for (const m of text.matchAll(/\{[^{}]*"verdict"[^{}]*\}/g)) {
    try {
      const v = VerdictSchema.safeParse(JSON.parse(m[0]));
      if (v.success) return v.data;
    } catch {
      // not JSON; keep looking
    }
  }
  return undefined;
}

function nodeText(content: readonly BlockLike[] | undefined): string {
  return blocksText(content).trim();
}

/* ------------------------------------------------------------------ *
 * The engine
 * ------------------------------------------------------------------ */

const DEFAULT_MAX_TOOL_CALLS = 60;
const DEFAULT_PING_TIMEOUT_MS = 20_000;
const READ_PREVIEW = 200;
const VERIFY_TAIL = 4000;
const DIFF_CAP = 60_000;

export function createStrandsEngine(opts: StrandsEngineOptions): BuildEngine {
  const loader = opts.loadSdk ?? (() => import("@strands-agents/sdk"));
  const maxToolCalls = opts.maxToolCalls ?? DEFAULT_MAX_TOOL_CALLS;
  let sdkPromise: Promise<Sdk> | undefined;

  /** Load once; a failed load is forgotten so a later call can retry. */
  function loadSdk(): Promise<Sdk> {
    if (!sdkPromise) {
      sdkPromise = loader().catch((err: unknown) => {
        sdkPromise = undefined;
        throw new Error(`Strands SDK could not be loaded: ${(err as Error).message}`);
      });
    }
    return sdkPromise;
  }

  const redact = (s: string) => redactString(s, { secrets: opts.secrets ?? [] });

  /** Validate the Settings target without calling the model. */
  function checkTarget(): { target?: StrandsModelTarget; fail?: EnginePreflight } {
    let target: StrandsModelTarget;
    try {
      target = opts.resolveModel();
    } catch (err) {
      return { fail: { ok: false, reason: redact((err as Error).message), remedy: "Add a provider in Settings." } };
    }
    if (target.providerType === "mock") {
      return { fail: { ok: false, reason: "the mock provider cannot run builds", remedy: "Configure a real provider (Bedrock, Anthropic or OpenAI-compatible) in Settings." } };
    }
    if (!target.modelId) {
      return { fail: { ok: false, reason: "no model selected for builds", remedy: "Pick a default model in Settings." } };
    }
    return { target };
  }

  /** Tools for one agent, each traced and budgeted. */
  function makeTools(sdk: Sdk, ctx: EngineContext, role: Role, extra: StrandsSdk.Tool[] = []): StrandsSdk.Tool[] {
    let used = 0;
    // Wrap a tool body: enforce the budget, trace the outcome, and turn a
    // thrown error into a tool error the model sees (the SDK does the latter).
    const guarded =
      <I>(name: string, fn: (input: I) => Promise<string> | string) =>
      async (input: I): Promise<string> => {
        if (ctx.signal.aborted) throw new Error("build cancelled");
        if (used >= maxToolCalls) {
          ctx.trace("tool", `${role}: ${name} refused`, { reason: `tool-call budget of ${maxToolCalls} spent` });
          throw new Error(`tool-call budget of ${maxToolCalls} is spent; finish now`);
        }
        used++;
        try {
          const out = await fn(input);
          ctx.trace("tool", `${role}: ${name} ok`, { input: previewArgs(input), result: out.slice(0, READ_PREVIEW) });
          return out;
        } catch (err) {
          ctx.trace("tool", `${role}: ${name} error`, { input: previewArgs(input), error: (err as Error).message });
          throw err;
        }
      };

    const files = ctx.files;
    const tools: StrandsSdk.Tool[] = [
      sdk.tool({
        name: "list_files",
        description: "List files in the worktree (or under a sub-directory), one path per line.",
        inputSchema: z.object({ dir: z.string().optional().describe("Sub-directory, default the worktree root") }),
        callback: guarded("list_files", (i: { dir?: string | undefined }) => files.list(i.dir ?? ".").join("\n") || "(no files)"),
      }),
      sdk.tool({
        name: "read_file",
        description: "Read a UTF-8 text file from the worktree.",
        inputSchema: z.object({ path: z.string() }),
        callback: guarded("read_file", (i: { path: string }) => files.read(i.path)),
      }),
    ];
    if (!files.readOnly && role === "builder") {
      tools.push(
        sdk.tool({
          name: "write_file",
          description: "Create or overwrite a file in the worktree.",
          inputSchema: z.object({ path: z.string(), content: z.string() }),
          callback: guarded("write_file", (i: { path: string; content: string }) => {
            const r = files.write(i.path, i.content);
            return `${r.created ? "created" : "overwrote"} ${i.path} (${r.bytes} bytes)`;
          }),
        }),
        sdk.tool({
          name: "edit_file",
          description: "Replace exactly one occurrence of old_text with new_text in a worktree file.",
          inputSchema: z.object({ path: z.string(), old_text: z.string(), new_text: z.string() }),
          callback: guarded("edit_file", (i: { path: string; old_text: string; new_text: string }) => {
            const r = files.edit(i.path, i.old_text, i.new_text);
            return `edited ${i.path} (${r.bytes} bytes)`;
          }),
        }),
        sdk.tool({
          name: "run_verify",
          description: "Run the project's verify command in the worktree and return its exit code and output tail.",
          inputSchema: z.object({}),
          callback: guarded("run_verify", async () => {
            const v = await ctx.runVerify();
            return `verify ${v.ok ? "passed" : "failed"}: exit code ${v.exitCode ?? "none"}${v.timedOut ? " (timed out)" : ""}\n${v.output.slice(-VERIFY_TAIL)}`;
          }),
        }),
      );
    }
    for (const t of extra) tools.push(t);
    return tools;
  }

  function makeAgent(sdk: Sdk, Cls: ProviderModelCtor, ctx: EngineContext, role: Role, target: StrandsModelTarget, tools: StrandsSdk.Tool[]): StrandsSdk.Agent {
    const model = new Cls({
      role,
      target,
      signal: ctx.signal,
      onCall: (n, info) => ctx.trace("engine", `${role}: model call ${n}`, info),
      // The builder's first model call is the moment planning ends.
      ...(role === "builder" ? { onFirstCall: () => ctx.phase("building") } : {}),
    });
    return new sdk.Agent({
      id: role,
      name: role,
      model,
      systemPrompt: PROMPTS[role],
      tools,
      printer: false,
      // Fail fast and let the user re-run; a hidden retry loop would also burn the budget.
      retryStrategy: null,
      // Sequential tools keep the timeline in the order the model asked.
      toolExecutor: "sequential",
    });
  }

  function requireTarget(): StrandsModelTarget {
    const { target, fail } = checkTarget();
    if (!target) throw new Error(`strands engine not ready: ${fail?.reason ?? "unknown"}`);
    return target;
  }

  return {
    id: "strands",
    label: "Strands Agents",

    async preflight(): Promise<EnginePreflight> {
      const { target, fail } = checkTarget();
      if (!target) return fail!;
      try {
        await loadSdk();
      } catch (err) {
        return { ok: false, reason: redact((err as Error).message), remedy: "Reinstall dependencies (npm ci) and restart the server." };
      }
      // A REAL round trip: the old engine only checked that credentials
      // existed, and lost 32 runs to expired ones.
      const ac = new AbortController();
      const timeoutMs = opts.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS;
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const ping = (async (): Promise<EnginePreflight> => {
          for await (const ev of target.provider.stream({
            messages: [{ role: "user", content: "Reply with the single word OK." }],
            model: target.modelId!,
            signal: ac.signal,
          })) {
            if (ev.type === "error") throw new Error(ev.message);
          }
          return { ok: true };
        })();
        const timedOut = new Promise<EnginePreflight>((resolve) =>
          ac.signal.addEventListener("abort", () => resolve({ ok: false, reason: `model ping timed out after ${timeoutMs} ms` }), { once: true }),
        );
        const res = await Promise.race([ping, timedOut]);
        return res.ok ? res : { ...res, remedy: "Check the provider's network access and model availability in Settings." };
      } catch (err) {
        return {
          ok: false,
          reason: redact(`model ping to ${target.providerName}/${target.modelId} failed: ${(err as Error).message}`),
          remedy: "Check the provider's credentials, region and model access in Settings (the model must allow streaming invocation).",
        };
      } finally {
        clearTimeout(timer);
        ac.abort();
      }
    },

    async run(ctx: EngineContext): Promise<EngineRunResult> {
      const target = requireTarget();
      const sdk = await loadSdk();
      const Cls = makeProviderModelClass(sdk);
      const planner = makeAgent(sdk, Cls, ctx, "planner", target, makeTools(sdk, ctx, "planner"));
      const builder = makeAgent(sdk, Cls, ctx, "builder", target, makeTools(sdk, ctx, "builder"));
      // Deterministic DAG: the builder starts only after the planner completes,
      // and receives the task plus the planner's output as its input.
      const graph = new sdk.Graph({ id: "build", nodes: [planner, builder], edges: [["planner", "builder"]], maxSteps: 4 });
      ctx.trace("engine", `strands graph planner -> builder on ${target.providerName}/${target.modelId}`);
      const result = await graph.invoke(taskText(ctx), { cancelSignal: ctx.signal });
      for (const r of result.results) {
        ctx.trace("engine", `${r.nodeId}: node ${r.status} (${Math.round(r.duration)} ms)`, r.error ? { error: r.error.message } : undefined);
      }
      ctx.trace("engine", `graph planner -> builder: ${result.status}`);
      if (result.status !== "COMPLETED") {
        const failed = result.results.find((r) => r.status !== "COMPLETED");
        const why = failed?.error?.message ?? result.error?.message ?? "no detail";
        throw new Error(`strands graph ${result.status}${failed ? ` at ${failed.nodeId}` : ""}: ${why}`);
      }
      const byId = (id: string) => result.results.find((r) => r.nodeId === id);
      const plan = nodeText(byId("planner")?.content as BlockLike[] | undefined);
      const summary = nodeText(byId("builder")?.content as BlockLike[] | undefined) || "(the builder gave no summary)";
      return { summary, ...(plan ? { plan } : {}) };
    },

    async review(ctx: EngineContext, evidence: ReviewEvidence): Promise<BuildReview> {
      const target = requireTarget();
      const sdk = await loadSdk();
      const Cls = makeProviderModelClass(sdk);
      let recorded: z.infer<typeof VerdictSchema> | undefined;
      const recordVerdict = sdk.tool({
        name: "record_verdict",
        description: "Record your review verdict (call once).",
        inputSchema: z.object({ verdict: z.enum(["approve", "changes", "reject"]), notes: z.string() }),
        callback: (i: { verdict: "approve" | "changes" | "reject"; notes: string }) => {
          recorded = { verdict: i.verdict, notes: i.notes };
          ctx.trace("tool", "reviewer: record_verdict ok", { verdict: i.verdict });
          return "verdict recorded";
        },
      });
      const reviewer = makeAgent(sdk, Cls, ctx, "reviewer", target, makeTools(sdk, ctx, "reviewer", [recordVerdict]));
      const v = evidence.verify;
      const input = [
        taskText(ctx),
        `Builder summary:\n${evidence.summary}`,
        `Verify (run by the server on the committed tree): ${v.ok ? "passed" : "failed"}, exit code ${v.exitCode ?? "none"}${v.timedOut ? ", timed out" : ""}\n${v.output.slice(-VERIFY_TAIL)}`,
        `Diff:\n${evidence.diff.length > DIFF_CAP ? evidence.diff.slice(0, DIFF_CAP) + "\n… (diff truncated)" : evidence.diff}`,
      ].join("\n\n");
      const res = await reviewer.invoke(input, { cancelSignal: ctx.signal });
      const verdict = recorded ?? parseVerdictText(nodeText(res.lastMessage.content as unknown as BlockLike[]));
      if (!verdict) {
        return { verdict: "changes", notes: "the reviewer recorded no verdict (fail-closed)", by: "strands-reviewer" };
      }
      return { verdict: verdict.verdict, notes: verdict.notes, by: "strands-reviewer" };
    },
  };
}

/** A small, size-capped view of tool args for the timeline (file contents are not copied whole). */
function previewArgs(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    out[k] = typeof v === "string" && v.length > READ_PREVIEW ? `${v.slice(0, READ_PREVIEW)}… (${v.length} chars)` : v;
  }
  return out;
}
