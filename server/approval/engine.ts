/**
 * server/approval/engine.ts — the approval decision engine plus the timed YOLO
 * controller.
 *
 * Modes (tightest-first in spirit):
 *  - ask         : nothing auto-approves; every call needs a human.
 *  - trust-reads : readOnly tools auto-approve; everything else needs a human.
 *  - trust       : everything auto-approves EXCEPT shell (writes outside the
 *                  workspace roots are already impossible — the sandbox rejects
 *                  them before a tool runs).
 *  - yolo        : everything auto-approves, for a bounded duration.
 *
 * In every mode the denylist still blocks the catastrophic set, and every
 * auto-approval is audited fail-closed: if the audit line cannot be written the
 * grant is withheld and the call falls back to needing a human.
 *
 * The YOLO timer design (timed activate / renew / stop / auto-expire-to-previous
 * mode, with a fail-closed audit) is modelled on Kiro Crew's safety_override.py.
 */
import type { ApprovalMode, ToolCall } from "../../shared/types.js";
import { isDenied, type DenylistOptions } from "./denylist.js";
import { isOutboundTool } from "./outbound.js";
import { appendAudit, type AuditEntry, type AuditFn } from "./audit.js";

export type Disposition = "auto-approve" | "needs-approval" | "denied";

/** Wave 5 review (M1): the `memory` tool's write action (anything but a read). */
export function isMemoryWrite(call: ToolCall): boolean {
  if (call.name !== "memory") return false;
  const action = call.args["action"];
  return action !== "get" && action !== "list" && action !== "search";
}

export interface EngineDecision {
  disposition: Disposition;
  reason: string;
  /** The mode actually applied (yolo when a grant is active). */
  effectiveMode: ApprovalMode;
}

/** Metadata about the tool being called that the engine needs. */
export interface ToolMeta {
  readOnly: boolean;
  /**
   * True when the user chose "Approve for session" for this tool earlier in the
   * session. Such a tool auto-approves regardless of the base mode — but the
   * denylist still wins and the grant is still audited fail-closed.
   */
  sessionTrusted?: boolean;
  /**
   * A delegated (child) run: an interactive YOLO grant must not widen it, so
   * the effective mode is the base mode only.
   */
  ignoreYolo?: boolean;
}

/**
 * Timed YOLO grant. Expiry is both scheduled (a timer invokes onExpire so the
 * UI can revert and stop the countdown) and checked lazily on every isActive()
 * call, so an auto-approval can never slip through after the deadline even if
 * the timer has not fired yet.
 */
export class YoloController {
  private state?: { expiresAt: number; previousMode: ApprovalMode; timer: ReturnType<typeof setTimeout> };
  // Explicit field + assignment rather than a TS parameter property: Node's
  // strip-only type loader cannot emit the constructor assignment a parameter
  // property implies, so this file loads under any strip-only transform.
  private onExpire?: (previousMode: ApprovalMode) => void;

  constructor(onExpire?: (previousMode: ApprovalMode) => void) {
    this.onExpire = onExpire;
  }

  activate(durationSec: number, previousMode: ApprovalMode): void {
    this.clearTimer();
    const ms = durationSec * 1000;
    const timer = setTimeout(() => this.expire(), ms);
    // Do not keep the event loop alive solely for the YOLO timer.
    if (typeof timer.unref === "function") timer.unref();
    this.state = { expiresAt: Date.now() + ms, previousMode, timer };
  }

  /** Extend the current grant; keeps the original previous mode. */
  renew(durationSec: number): void {
    if (this.state) this.activate(durationSec, this.state.previousMode);
  }

  isActive(): boolean {
    return this.state !== undefined && Date.now() < this.state.expiresAt;
  }

  remainingSec(): number {
    if (!this.state) return 0;
    return Math.max(0, Math.ceil((this.state.expiresAt - Date.now()) / 1000));
  }

  previousMode(): ApprovalMode | undefined {
    return this.state?.previousMode;
  }

  /** One-click stop: cancels the grant and returns the mode to revert to. */
  stop(): ApprovalMode | undefined {
    const prev = this.state?.previousMode;
    this.clearTimer();
    this.state = undefined;
    return prev;
  }

  private expire(): void {
    const prev = this.state?.previousMode;
    this.clearTimer();
    this.state = undefined;
    if (prev !== undefined && this.onExpire) this.onExpire(prev);
  }

  private clearTimer(): void {
    if (this.state) clearTimeout(this.state.timer);
  }
}

export interface ApprovalEngineOptions {
  auditLogPath: string;
  yolo: YoloController;
  denylistOptions?: DenylistOptions;
  /** Injectable audit appender (defaults to the real file append). */
  appendAudit?: AuditFn;
  /**
   * Wave 2: exact tool names that SEND (configured send targets, e.g.
   * brief.slack). Read on every decision so a Settings edit applies at once.
   * Name-based detection (server/approval/outbound.ts) applies regardless.
   */
  outboundTools?: () => readonly string[];
}

export class ApprovalEngine {
  private auditLogPath: string;
  private yolo: YoloController;
  private denylistOptions: DenylistOptions;
  private append: AuditFn;
  private outboundTools: () => readonly string[];

  constructor(opts: ApprovalEngineOptions) {
    this.auditLogPath = opts.auditLogPath;
    this.yolo = opts.yolo;
    this.denylistOptions = opts.denylistOptions ?? {};
    this.append = opts.appendAudit ?? ((entry) => appendAudit(this.auditLogPath, entry));
    this.outboundTools = opts.outboundTools ?? (() => []);
  }

  /**
   * Wave 4 review (m4): the denylist on its own, for a caller whose approver
   * is a human click (saved commands). It never auto-approves and never
   * writes an audit row, so the caller writes the single row that names the
   * real decider. Same rules (and same options) as decide() step 1.
   */
  denylisted(call: ToolCall): { denied: boolean; reason?: string } {
    return isDenied(call, this.denylistOptions);
  }

  /**
   * Re-check a call whose arguments a human EDITED after the original decision.
   * Hard-deny rules are non-overridable, so they run again on the final args,
   * and the args that will actually execute are audited (fail-closed).
   */
  recheckEdited(call: ToolCall, effectiveMode: ApprovalMode): { allowed: boolean; reason?: string } {
    const deny = isDenied(call, this.denylistOptions);
    if (deny.denied) return { allowed: false, reason: deny.reason ?? "denylisted" };
    try {
      this.append({ ts: Date.now(), tool: call.name, args: call.args, mode: effectiveMode, reason: "human-edited args approved" });
    } catch (err) {
      return { allowed: false, reason: `audit write failed for edited args (${(err as Error).message})` };
    }
    return { allowed: true };
  }

  /** Decide how a tool call should be handled under the given base mode. */
  decide(call: ToolCall, mode: ApprovalMode, meta: ToolMeta): EngineDecision {
    // 1. The denylist wins over everything, including an active YOLO grant.
    const deny = isDenied(call, this.denylistOptions);
    if (deny.denied) {
      const effectiveMode: ApprovalMode = !meta.ignoreYolo && this.yolo.isActive() ? "yolo" : mode;
      return { disposition: "denied", reason: deny.reason ?? "denylisted", effectiveMode };
    }

    // 2. An active YOLO grant overrides the base mode.
    const effectiveMode: ApprovalMode = !meta.ignoreYolo && this.yolo.isActive() ? "yolo" : mode;

    // 2b. Wave 2 security decision: a tool that SENDS (a message, a mail, a
    // post) always needs a human, in every mode, under YOLO, and even when it
    // was "approved for session" — each send gets its own card. In an
    // unattended run this means the send is auto-denied. See outbound.ts.
    let outbound = false;
    try {
      outbound = isOutboundTool(call.name, this.outboundTools());
    } catch {
      // Fail closed: if the configured list cannot be read, treat it as a send.
      outbound = true;
    }
    if (outbound) {
      return { disposition: "needs-approval", reason: "outbound: a tool that sends always needs a human", effectiveMode };
    }

    // 2c. Wave 5 review (M1): a model writing LONG-TERM MEMORY plants text
    // that later sessions read back, so a page or a mail the model just read
    // could make it persist instructions. A memory write needs a human in
    // every mode except an explicit (interactive) YOLO, and an "approve for
    // session" grant does not skip it. In an unattended run (automations:
    // their engine's YOLO is never active) this means it is auto-denied;
    // subagents, briefs and builds are refused by their tool context too
    // (ToolContext.memoryWrites).
    if (effectiveMode !== "yolo" && isMemoryWrite(call)) {
      return { disposition: "needs-approval", reason: "memory write: saving long-term memory needs a human", effectiveMode };
    }

    // 3. Decide auto-approval by effective mode.
    let autoApprove = false;
    let reason = "";
    switch (effectiveMode) {
      case "ask":
        autoApprove = false;
        reason = "ask: manual approval";
        break;
      case "trust-reads":
        autoApprove = meta.readOnly;
        reason = meta.readOnly ? "trust-reads: readOnly tool" : "trust-reads: non-readOnly needs approval";
        break;
      case "trust":
        autoApprove = call.name !== "shell";
        reason = call.name === "shell" ? "trust: shell needs approval" : "trust: auto";
        break;
      case "yolo":
        autoApprove = true;
        reason = "yolo";
        break;
      default: {
        const _never: never = effectiveMode;
        throw new Error(`unhandled mode ${String(_never)}`);
      }
    }

    if (!autoApprove) {
      // A tool the user approved for the whole session auto-approves even in a
      // mode that would otherwise prompt. The denylist (step 1) has already run
      // and still wins; the grant below is still audited fail-closed.
      if (meta.sessionTrusted) {
        autoApprove = true;
        reason = "session-approved: trusted for this session";
      } else {
        return { disposition: "needs-approval", reason, effectiveMode };
      }
    }

    // 4. Fail-closed audit: if we cannot record the auto-approval, withhold it.
    try {
      const entry: AuditEntry = {
        ts: Date.now(),
        tool: call.name,
        args: call.args,
        mode: effectiveMode,
        reason,
      };
      this.append(entry);
    } catch (err) {
      return {
        disposition: "needs-approval",
        reason: `audit write failed; manual approval required (${(err as Error).message})`,
        effectiveMode,
      };
    }

    return { disposition: "auto-approve", reason, effectiveMode };
  }
}
