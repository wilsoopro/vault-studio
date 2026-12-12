/**
 * server/sse.ts — SSE framing plus the chat orchestration loop.
 *
 * runChat() is provider-agnostic and transport-agnostic: it drives
 * provider.stream(), runs approved tool calls, and yields the full SseEvent
 * stream (including the orchestrator-owned approval/tool_result/diff/yolo/done
 * events the providers do not emit). The HTTP layer pipes these frames to the
 * response; tests consume the generator directly over the mock provider.
 */
import type {
  AgentSpec,
  ApprovalDecision,
  ApprovalMode,
  ProviderMessage,
  SseEvent,
  ToolCall,
} from "../shared/types.js";
import type { Provider } from "./providers/base.js";
import type { ToolSpec } from "./providers/base.js";
import type { ToolContext, ToolRegistry } from "./tools/registry.js";
import type { ApprovalEngine, YoloController } from "./approval/engine.js";
import type { DelegationScope } from "./approval/delegation.js";

/** Format a single SSE frame for an event. */
export function sseFrame(event: SseEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/**
 * Format a multiplexed SSE frame: a per-stream monotonic `id:` (so a reconnect
 * can resume via Last-Event-ID) plus a `{ session, event }` envelope the client
 * fans out to the matching pane. See SseEnvelopeSchema for the rationale.
 */
export function sseEnvelopeFrame(id: number, session: string, event: SseEvent): string {
  return `id: ${id}\ndata: ${JSON.stringify({ session, event })}\n\n`;
}

/** Build the ToolSpec list the provider advertises, honouring an allowlist. */
export function toolSpecsFor(registry: ToolRegistry, allow?: string[]): ToolSpec[] {
  const tools = registry.list().filter((t) => !allow || allow.includes(t.name));
  return tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

/** The `<server>` of an `mcp__<server>__<tool>` name, or undefined for any other tool. */
export function mcpServerOf(toolName: string): string | undefined {
  if (!toolName.startsWith("mcp__")) return undefined;
  const rest = toolName.slice(5);
  const cut = rest.indexOf("__");
  return cut > 0 ? rest.slice(0, cut) : undefined;
}

/**
 * Phase 3 item 8: the per-agent MCP allow list. An MCP tool is allowed only
 * when its server id is in `agent.mcpServers` (or that list is ["*"]); an
 * agent without the list gets NO MCP tools. Only meaningful for MCP names.
 */
export function mcpToolAllowed(agent: AgentSpec, toolName: string): boolean {
  const server = mcpServerOf(toolName);
  if (server === undefined) return false;
  const allow = agent.mcpServers ?? [];
  return allow.includes("*") || allow.includes(server);
}

/**
 * The tools advertised to the model for this agent: built-ins by the agent's
 * `tools` allowlist (unchanged rule: omitted = all), MCP tools by its
 * `mcpServers` allow list. The `tools` list cannot widen MCP access: an MCP
 * tool needs its server allowed either way.
 */
/**
 * THE capability predicate, shared by advertisement (toolSpecsForAgent) and
 * dispatch (runChat): MCP tools need their server allowed; built-ins need the
 * agent's `tools` allowlist (omitted = all).
 */
export function agentToolAllowed(agent: AgentSpec, toolName: string): boolean {
  return mcpServerOf(toolName) !== undefined ? mcpToolAllowed(agent, toolName) : !agent.tools || agent.tools.includes(toolName);
}

export function toolSpecsForAgent(registry: ToolRegistry, agent: AgentSpec): ToolSpec[] {
  return registry
    .list()
    .filter((t) => agentToolAllowed(agent, t.name))
    .map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

/** Thrown by raceAbort when the run's signal fires before the promise settles. */
class RunAbortedError extends Error {}

/**
 * Settle with `p`, or reject as soon as `signal` aborts - even if `p` ignores
 * the signal. The abandoned promise is not killed (JS cannot); its result is
 * discarded and its rejection swallowed.
 */
function raceAbort<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => undefined);
    return Promise.reject(new RunAbortedError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new RunAbortedError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export interface RunChatParams {
  provider: Provider;
  registry: ToolRegistry;
  engine: ApprovalEngine;
  toolCtx: ToolContext;
  agent: AgentSpec;
  model: string;
  messages: ProviderMessage[];
  approvalMode: ApprovalMode;
  /** Optional YOLO controller, for countdown events on auto-approval. */
  yolo?: YoloController;
  /**
   * Resolve a human approval. Required for modes/tools that do not auto-approve.
   * The HTTP layer wires this to POST /api/approvals/:id; tests inject a stub.
   */
  waitForApproval?: (req: { id: string; toolCall: ToolCall }) => Promise<ApprovalDecision>;
  /**
   * Per-session set of tool names the user has "Approved for session". Matching
   * calls auto-approve (still denylist-checked and audited). When the user picks
   * "approve-session" for a tool, runChat adds its name here, so the HTTP layer
   * passing the SAME Set across a session's sends makes the grant persist.
   */
  sessionTrust?: Set<string>;
  signal?: AbortSignal;
  /** Safety cap on model<->tool loop iterations. */
  maxIterations?: number;
  /**
   * Item 3 (lesson re-injection): extra system text appended to the agent's
   * systemPrompt at prompt assembly, carrying the re-injected lessons framed as
   * reference data (see server/lessons/inject.ts). Applied to EVERY provider
   * turn in this run, so mock, bedrock and automation runs all get it
   * identically. Empty/undefined => the agent's systemPrompt is used unchanged.
   */
  systemSuffix?: string;
  /**
   * Item 3: the ids of the lessons re-injected via `systemSuffix`. When
   * non-empty, runChat emits a single `lessons_applied` event before the first
   * model turn so the consumer can persist them on the assistant turn (the UI
   * "lessons applied" chip) and the live UI can show it immediately.
   */
  appliedLessonIds?: string[];
  /**
   * A delegated (child) run: an active interactive YOLO grant never widens it.
   * Combined with `signal`/`deadlineAt` inherited from the parent.
   */
  delegated?: boolean;
  /** Epoch ms after which the run stops (a child inherits its parent's). */
  deadlineAt?: number;
}

export async function* runChat(params: RunChatParams): AsyncIterable<SseEvent> {
  const {
    provider,
    registry,
    engine,
    toolCtx,
    agent,
    model,
    approvalMode,
    yolo,
    waitForApproval,
  } = params;
  // Cancellation + wall-clock deadline: one signal for the run. A delegated
  // child is handed the parent's signal and deadline, so it stops with them.
  let deadlineSignal: AbortSignal | undefined;
  if (params.deadlineAt !== undefined) {
    const remaining = params.deadlineAt - Date.now();
    // An already-passed deadline aborts with the same kind of reason a timer gives.
    deadlineSignal = remaining <= 0 ? AbortSignal.abort(new DOMException("run deadline exceeded", "TimeoutError")) : AbortSignal.timeout(remaining);
  }
  const signal =
    params.signal && deadlineSignal ? AbortSignal.any([params.signal, deadlineSignal]) : (params.signal ?? deadlineSignal);
  const maxIterations = params.maxIterations ?? 16;
  const messages: ProviderMessage[] = [...params.messages];
  const tools = toolSpecsForAgent(registry, agent);

  // Prompt assembly (item 3): append any re-injected lessons to the agent's
  // system prompt as reference DATA. Composed here, once, so it reaches EVERY
  // provider (mock, bedrock, …) and both interactive and automation runs
  // identically — they all stream through this single `system` value below.
  const system =
    params.systemSuffix && params.systemSuffix.length > 0
      ? agent.systemPrompt
        ? `${agent.systemPrompt}\n\n${params.systemSuffix}`
        : params.systemSuffix
      : agent.systemPrompt;

  // Surface which lessons were applied ONCE, before the first model turn, so
  // the consumer can persist them on the assistant turn (the UI chip) and the
  // live UI can show it immediately. Ids only — no lesson text on the stream.
  if (params.appliedLessonIds && params.appliedLessonIds.length > 0) {
    yield { type: "lessons_applied", ids: params.appliedLessonIds };
  }

  // An aborted run (user cancel OR deadline) ends with an ERROR then done, so
  // a consumer/ledger never records a cancelled run as a success.
  // Decided by WHY the signal fired, not by the clock: the deadline timer can
  // fire a moment before Date.now() reaches deadlineAt. A deadline aborts with
  // a TimeoutError reason, and a delegated child inherits it through the
  // parent's combined signal. A caller's own cancel wins when both fired.
  const timedOut = (s: AbortSignal | undefined) => Boolean(s?.aborted) && (s?.reason as { name?: string } | undefined)?.name === "TimeoutError";
  const stopMessage = () => {
    if (params.signal?.aborted && !timedOut(params.signal)) return "run cancelled";
    return timedOut(signal) ? "run deadline exceeded" : "run cancelled";
  };

  for (let iter = 0; iter < maxIterations; iter++) {
    if (signal?.aborted) {
      yield { type: "error", message: stopMessage() };
      yield { type: "done" };
      return;
    }

    const toolCalls: ToolCall[] = [];
    let assistantText = "";
    // Phase 3 item 4: tools an EXTERNAL agent CLI ran itself (under its own
    // permission mode). They are surfaced as read-only cards — the CLI's own
    // result is forwarded — and are never executed or re-run by this loop, so
    // a CLI tool sharing a name with one of ours (read_file) cannot run ours.
    const externalIds = new Set<string>();

    // One model turn.
    const it = provider.stream({ messages, system, tools, model, signal })[Symbol.asyncIterator]();
    let aborted = false;
    while (true) {
      let step: IteratorResult<SseEvent>;
      try {
        step = await raceAbort(it.next(), signal);
      } catch (err) {
        if (!(err instanceof RunAbortedError)) throw err;
        aborted = true;
        void Promise.resolve(it.return?.()).catch(() => undefined);
        break;
      }
      if (step.done) break;
      const ev = step.value;
      if (ev.type === "text") {
        assistantText += ev.delta;
        yield ev;
      } else if (ev.type === "tool_call" && ev.external) {
        externalIds.add(ev.id);
        yield ev;
        const shown: ApprovalDecision = {
          id: ev.id,
          decision: "approve",
          auto: true,
          reason: `run by the external ${provider.name} agent CLI under its own permissions (shown read-only)`,
        };
        yield { type: "approval_resolved", id: ev.id, decision: shown };
      } else if (ev.type === "tool_result" && externalIds.has(ev.id)) {
        yield ev;
      } else if (ev.type === "tool_call") {
        toolCalls.push({ id: ev.id, name: ev.name, args: ev.args });
        yield ev;
      } else if (ev.type === "token_usage") {
        yield ev;
      } else if (ev.type === "error") {
        yield ev;
        yield { type: "done" };
        return;
      }
    }

    if (aborted) {
      yield { type: "error", message: stopMessage() };
      yield { type: "done" };
      return;
    }

    // Record the assistant turn.
    messages.push({
      role: "assistant",
      content: assistantText,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
    });

    // No tool calls -> the turn is complete.
    if (toolCalls.length === 0) {
      yield { type: "done" };
      return;
    }

    // Run each tool call through the approval engine.
    for (const call of toolCalls) {
      // Item 8: the MCP allow list is enforced at EXECUTION too. The tool is
      // in the shared registry, so a model naming a tool it was never offered
      // would otherwise reach it by lookup alone.
      if (signal?.aborted) {
        yield { type: "error", message: stopMessage() };
        yield { type: "done" };
        return;
      }
      if (!agentToolAllowed(agent, call.name)) {
        const server = mcpServerOf(call.name);
        const reason =
          server !== undefined
            ? `MCP server "${server}" is not allowed for agent "${agent.name}"`
            : `tool "${call.name}" is not in the tool allowlist of agent "${agent.name}"`;
        const resolved: ApprovalDecision = { id: call.id, decision: "deny", auto: true, reason };
        yield { type: "approval_resolved", id: call.id, decision: resolved };
        const result = `blocked: ${reason}`;
        yield { type: "tool_result", id: call.id, result, isError: true };
        messages.push({ role: "tool", content: result, toolCallId: call.id });
        continue;
      }
      const tool = registry.get(call.name);
      if (!tool) {
        const result = `unknown tool: ${call.name}`;
        yield { type: "tool_result", id: call.id, result, isError: true };
        messages.push({ role: "tool", content: result, toolCallId: call.id });
        continue;
      }

      const decision = engine.decide(call, approvalMode, {
        readOnly: tool.readOnly,
        sessionTrusted: params.sessionTrust?.has(call.name) ?? false,
        ...(params.delegated ? { ignoreYolo: true } : {}),
      });
      let args = call.args;

      if (decision.disposition === "denied") {
        const resolved: ApprovalDecision = { id: call.id, decision: "deny", auto: true, reason: decision.reason };
        yield { type: "approval_resolved", id: call.id, decision: resolved };
        const result = `blocked: ${decision.reason}`;
        yield { type: "tool_result", id: call.id, result, isError: true };
        messages.push({ role: "tool", content: result, toolCallId: call.id });
        continue;
      }

      if (decision.disposition === "needs-approval") {
        yield { type: "approval_request", id: call.id, toolCall: call };
        if (!waitForApproval) {
          const result = "no approver available";
          yield { type: "tool_result", id: call.id, result, isError: true };
          messages.push({ role: "tool", content: result, toolCallId: call.id });
          continue;
        }
        let human: ApprovalDecision;
        try {
          human = await raceAbort(waitForApproval({ id: call.id, toolCall: call }), signal);
        } catch (err) {
          if (!(err instanceof RunAbortedError)) throw err;
          yield { type: "error", message: stopMessage() };
          yield { type: "done" };
          return;
        }
        yield { type: "approval_resolved", id: call.id, decision: human };
        // Wave 2 review (MAJOR 4): fail closed. Only an exact "approve" or
        // "approve-session" runs the tool; anything else (a typo, "Deny",
        // "reject", a missing value) is treated as a deny.
        if (human.decision !== "approve" && human.decision !== "approve-session") {
          const result = "denied by user";
          yield { type: "tool_result", id: call.id, result, isError: true };
          messages.push({ role: "tool", content: result, toolCallId: call.id });
          continue;
        }
        // "Approve for session" trusts this tool for the rest of the session, so
        // subsequent calls to it auto-approve (still denylisted + audited).
        if (human.editedArgs) {
          // The human's edit is new input: the non-overridable hard-deny rules
          // run again on the FINAL args, and those args are what gets audited.
          const edited: ToolCall = { id: call.id, name: call.name, args: human.editedArgs };
          const recheck = engine.recheckEdited(edited, decision.effectiveMode);
          if (!recheck.allowed) {
            const reason = recheck.reason ?? "denylisted";
            const resolved: ApprovalDecision = { id: call.id, decision: "deny", auto: true, reason: `edited arguments: ${reason}` };
            yield { type: "approval_resolved", id: call.id, decision: resolved };
            const result = `blocked: edited arguments: ${reason}`;
            yield { type: "tool_result", id: call.id, result, isError: true };
            messages.push({ role: "tool", content: result, toolCallId: call.id });
            continue;
          }
          args = human.editedArgs;
        }
        // Grant session trust only AFTER the final args passed the hard-deny
        // recheck, so a denied edit cannot leave a standing grant behind.
        if (human.decision === "approve-session") params.sessionTrust?.add(call.name);
      } else {
        // Auto-approved: surface the decision and, under YOLO, the countdown.
        const resolved: ApprovalDecision = { id: call.id, decision: "approve", auto: true, reason: decision.reason };
        yield { type: "approval_resolved", id: call.id, decision: resolved };
        if (decision.effectiveMode === "yolo" && yolo) {
          yield { type: "yolo", remainingSec: yolo.remainingSec() };
        }
      }

      // Execute the tool.
      try {
        // A delegation carries this run's ceiling (allowlists, effective mode,
        // cancellation, deadline) so the child cannot hold more than we do.
        let ctxForTool = toolCtx;
        const spawn = toolCtx.spawnSubagent;
        if (spawn) {
          const scope: DelegationScope = {
            parent: agent,
            approvalMode: decision.effectiveMode,
            ...(signal ? { signal } : {}),
            ...(params.deadlineAt !== undefined ? { deadlineAt: params.deadlineAt } : {}),
          };
          ctxForTool = { ...toolCtx, spawnSubagent: (a, p) => spawn(a, p, scope) };
        }
        // Cancellation after approval but before execution: never start a tool
        // for a run that is already over.
        if (signal?.aborted) {
          yield { type: "error", message: stopMessage() };
          yield { type: "done" };
          return;
        }
        ctxForTool = { ...ctxForTool, ...(signal ? { signal } : {}) };
        const out = await raceAbort(tool.run(args, ctxForTool), signal);
        if (out.diff) yield { type: "diff", path: out.diff.path, unified: out.diff.unified };
        yield { type: "tool_result", id: call.id, result: out.result, isError: Boolean(out.isError), ...(out.unconfined ? { unconfined: true } : {}) };
        messages.push({ role: "tool", content: out.result, toolCallId: call.id });
      } catch (err) {
        if (err instanceof RunAbortedError) {
          yield { type: "tool_result", id: call.id, result: "cancelled", isError: true };
          yield { type: "error", message: stopMessage() };
          yield { type: "done" };
          return;
        }
        const result = `tool error: ${(err as Error).message}`;
        yield { type: "tool_result", id: call.id, result, isError: true };
        messages.push({ role: "tool", content: result, toolCallId: call.id });
      }
    }
  }

  // Loop cap reached.
  yield { type: "error", message: "max tool iterations reached" };
  yield { type: "done" };
}
