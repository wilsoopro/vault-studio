/**
 * server/chat-run.ts — consume a runChat() event stream: broadcast every event
 * to the session's SSE subscribers AND persist the assistant + tool turns (and,
 * since round S1, any run error) so the full transcript survives a restart.
 * Returns a terminal status summary.
 *
 * This is the one place that reconstructs the persisted turns from the ephemeral
 * event stream, shared by the interactive POST /api/chat/send handler and the
 * unattended automation runner so both persist identically (BUG 1's enriched
 * tool-turn shape included) and both classify a run the same way.
 */
import type { ProviderMessage, SseEvent, ToolCall, ApprovalDecision } from "../shared/types.js";
import type { SessionStore } from "./session/store.js";
import { redactString, secretList, type SecretSource } from "./redact.js";

export interface ChatRunSummary {
  /** ok = clean; error = provider/orchestrator error; denied-tools = a tool was denied. */
  status: "ok" | "error" | "denied-tools";
  /** The error text when status is "error". */
  error?: string;
}

export interface ConsumeChatRunParams {
  session: string;
  events: AsyncIterable<SseEvent>;
  sessions: SessionStore;
  /** Fan one event out to the session's SSE subscribers. */
  broadcast: (session: string, ev: SseEvent) => void;
  /**
   * Optional learning-system hook (item 2), called once per COMPLETED tool round
   * with the tool name, its raw args/result and the round's outcome
   * (ok | err | denied). This is where observations are captured INSIDE the
   * agent loop — not from a shell hook. It is wrapped in try/catch here, and the
   * sink it is wired to (server/observations/store.ts) is itself
   * failure-tolerant, so a capture or store error can NEVER break or alter a
   * chat turn. A no-op when unset (unattended automation runs do not pass it).
   */
  observe?: (round: ObservationRound) => void;
  /**
   * Round S1 (A2): the app's LIVE secret list (index.ts allSecrets). A run
   * error is saved in the session history and shown again on reload, so its
   * text is scrubbed with this list (plus the shared pattern rules) before it
   * is broadcast or written. Absent => the pattern rules still apply.
   */
  secrets?: SecretSource;
  /**
   * Wave 5 (#17): the model this run uses. Saved on each assistant turn's
   * usage record, so the usage budget prices the turn by what actually ran.
   */
  model?: string;
}

/** One completed tool round, handed to the optional `observe` hook. */
export interface ObservationRound {
  session: string;
  tool: string;
  /** The tool call's arguments (redacted + capped by the sink, not here). */
  args: unknown;
  /** The tool result text. */
  result: string;
  outcome: "ok" | "err" | "denied";
}

/**
 * Drive the event stream to completion. Mirrors exactly what runChat() builds
 * internally: one assistant turn (its streamed text + requested tool calls)
 * followed by one tool turn per result, each tool turn enriched with the tool
 * name/args/isError/decision so a reload renders the card identically (BUG 1).
 */
export async function consumeChatRun(params: ConsumeChatRunParams): Promise<ChatRunSummary> {
  const { session, events, sessions, broadcast, observe, secrets } = params;

  // Round S1 (A2): scrub an error's text once, so the live red box and the
  // copy saved in the history (shown after a reload) are the same redacted text.
  const redactError = (message: string): string => redactString(message, { secrets: secretList(secrets) });
  // Save a run error in the session history. Best-effort: a write failure here
  // must not turn a reported error into an unhandled rejection.
  const persistError = (message: string): void => {
    try {
      sessions.appendError(session, message);
    } catch {
      /* the error was already broadcast; losing the saved copy is not fatal */
    }
  };

  let assistantText = "";
  let pendingCalls: ToolCall[] = [];
  // The most recent token_usage seen for the turn being built; persisted on the
  // assistant turn so the UI token chip survives a session reload (D3).
  let pendingUsage: { in: number; out: number; costUsd?: number; model?: string } | undefined;
  // Item 3: the lesson ids re-injected into this run's system prompt (from the
  // one `lessons_applied` event at the start of the run). Persisted on each
  // assistant turn so the UI "lessons applied" chip survives a reload. It is
  // NOT cleared per turn: every assistant turn in this run was generated with
  // those lessons in context, so marking each is truthful.
  let pendingLessons: string[] | undefined;
  // Captured per tool-call id (name/args from tool_call, decision from
  // approval_resolved) so the persisted tool turn carries the full card shape.
  const callById = new Map<string, ToolCall>();
  const decisionById = new Map<string, ApprovalDecision>();
  // Run classification: an error event, or any auto/human DENY, downgrades the
  // terminal status (automations surface these as error / denied-tools).
  let hadError = false;
  let errorText: string | undefined;
  let deniedTools = false;

  const flushAssistant = (): void => {
    if (assistantText.length > 0 || pendingCalls.length > 0) {
      const message: ProviderMessage = {
        role: "assistant",
        content: assistantText,
        ...(pendingCalls.length > 0 ? { toolCalls: pendingCalls } : {}),
        ...(pendingUsage ? { usage: pendingUsage } : {}),
        ...(pendingLessons && pendingLessons.length > 0 ? { lessonsApplied: pendingLessons } : {}),
      };
      sessions.append(session, message);
    }
    assistantText = "";
    pendingCalls = [];
    pendingUsage = undefined;
  };

  try {
    for await (const raw of events) {
      // Round S1 (A2): an error's text is redacted BEFORE it is broadcast or
      // saved; every other event passes through unchanged.
      const ev: SseEvent = raw.type === "error" ? { type: "error", message: redactError(raw.message) } : raw;
      broadcast(session, ev);
      if (ev.type === "text") {
        assistantText += ev.delta;
      } else if (ev.type === "tool_call") {
        const call: ToolCall = { id: ev.id, name: ev.name, args: ev.args };
        pendingCalls.push(call);
        callById.set(ev.id, call);
      } else if (ev.type === "token_usage") {
        pendingUsage = { in: ev.in, out: ev.out, ...(ev.costUsd !== undefined ? { costUsd: ev.costUsd } : {}), ...(params.model ? { model: params.model } : {}) };
      } else if (ev.type === "lessons_applied") {
        // Item 3: remember the applied lesson ids so flushAssistant persists
        // them on the assistant turn (the UI "lessons applied" chip).
        pendingLessons = ev.ids;
      } else if (ev.type === "approval_resolved") {
        decisionById.set(ev.id, ev.decision);
        // A deny (whether the denylist blocked it or an unattended run auto-denied
        // a tool that needed a human) marks the run as denied-tools.
        if (ev.decision.decision === "deny") deniedTools = true;
      } else if (ev.type === "tool_result") {
        // Persist the assistant turn (with its tool calls) BEFORE its results so
        // a reload replays the turns in their true order.
        flushAssistant();
        const call = callById.get(ev.id);
        const decision = decisionById.get(ev.id);
        sessions.append(session, {
          role: "tool",
          content: ev.result,
          toolCallId: ev.id,
          ...(call ? { toolName: call.name, toolArgs: call.args } : {}),
          isError: ev.isError,
          ...(ev.unconfined ? { unconfined: true } : {}),
          ...(decision
            ? {
                decision: {
                  decision: decision.decision,
                  auto: decision.auto,
                  ...(decision.reason ? { reason: decision.reason } : {}),
                },
              }
            : {}),
        });
        // Learning system (item 2): capture one observation per tool round,
        // AFTER the transcript turn is persisted. Best-effort only — the hook is
        // wrapped so a throw here can never break the chat turn, and the sink is
        // itself failure-tolerant. The outcome mirrors the run classification: a
        // denied decision -> "denied", else an error result -> "err", else "ok".
        if (observe) {
          try {
            const outcome: ObservationRound["outcome"] =
              decision?.decision === "deny" ? "denied" : ev.isError ? "err" : "ok";
            observe({
              session,
              tool: call?.name ?? "(unknown tool)",
              args: call?.args ?? {},
              result: ev.result,
              outcome,
            });
          } catch {
            /* observation capture is best-effort; never break the turn */
          }
        }
      } else if (ev.type === "error") {
        hadError = true;
        errorText = ev.message;
        // Round S1 (A2): flush any partial assistant text first so the saved
        // turns replay in their true order, then save the error itself.
        flushAssistant();
        persistError(ev.message);
      } else if (ev.type === "done") {
        // Persist any trailing assistant turn (one that ended without tools).
        flushAssistant();
      }
    }
    // Safety net for a stream that ended without an explicit `done`.
    flushAssistant();
  } catch (err) {
    flushAssistant();
    const message = redactError((err as Error).message);
    broadcast(session, { type: "error", message });
    // Round S1 (A2): a thrown run error is saved in the history too.
    persistError(message);
    return { status: "error", error: message };
  }

  if (hadError) return { status: "error", ...(errorText !== undefined ? { error: errorText } : {}) };
  if (deniedTools) return { status: "denied-tools" };
  return { status: "ok" };
}
