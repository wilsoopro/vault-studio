/**
 * server/communications/outbox.ts — the optional, approval-gated email send.
 *
 *   GET  /communications/outbox              the configured send tool + whether it is ready
 *   PUT  /communications/outbox {outbox}     set it (validated) or clear it with null
 *   POST /communications/drafts/:id/send {to, subject?}   ask to send a local draft
 *   GET  /communications/sends               sends waiting for a human
 *
 * Reading (api.ts) stays read-only. This file is the ONLY way out, and it
 * mirrors the Calendar Hub's draft send (server/calendar-hub/api.ts, D14):
 *
 *  - asking to send registers an approval card and sends NOTHING by itself;
 *  - the tool runs exactly once, and only when a human approves that card
 *    through the shared waiter (POST /api/approvals/:id, auto === false).
 *    A timeout, an automatic decision or a deny sends nothing;
 *  - the tool and its argument names come from the saved outbox, never from
 *    the draft, the message being answered or the request body;
 *  - recipients are typed by the person, bounded (at most 5 plain addresses)
 *    and shown on the card. The approver may edit the message text only;
 *  - the send tool must look like a send tool (a "send" verb, no delete /
 *    forward / rule verb, not marked read-only), so a mistyped name cannot
 *    point the outbox at something destructive;
 *  - the denylist is checked before the card and again on the final args;
 *    the kill switch refuses both the card and the delivery;
 *  - a draft that was sent successfully cannot be sent twice, and a draft
 *    whose send is still running cannot be asked again until it settles;
 *  - changing ANY outbox setting while a card waits cancels that card.
 *
 * There is no scheduled, automatic or model-initiated send here.
 */
import crypto from "node:crypto";
import type { Request, Response, Router } from "express";
import { CommOutboxSchema, type CommDraft, type CommOutbox, type CommOutboxStatus, type CommPendingSend } from "../../shared/communications.js";
import type { ApprovalDecision, ToolCall } from "../../shared/types.js";
import { isDenied } from "../approval/denylist.js";
import { normaliseToolName, toolPart } from "../approval/outbound.js";
import { singleLine } from "../brief/mail.js";
import { redactString, secretList, type SecretSource } from "../redact.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";
import { JsonListStore, StoreCorruptError } from "./store.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

export const SEND_TEXT_MAX = 4000;
export const SEND_SUBJECT_MAX = 200;
export const SEND_MAX_RECIPIENTS = 5;
export const SEND_TTL_MS = 10 * 60_000;
export const SEND_TIMEOUT_MS = 60_000;

const ID16 = /^[a-f0-9]{16}$/;
/** One plain address: no display name, no angle brackets, no spaces, no control characters. */
const ADDRESS_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const SEND_DENY_FRAGMENTS: readonly string[] = ["delete", "remove", "forward", "rule", "purge", "archive", "move", "all"];

type StoredOutbox = CommOutbox & { id: "email" };
const isStoredOutbox = (v: unknown): v is StoredOutbox => {
  if (typeof v !== "object" || v === null || (v as { id?: unknown }).id !== "email") return false;
  const { id: _id, ...rest } = v as Record<string, unknown>;
  return CommOutboxSchema.safeParse(rest).success;
};

/** Why `tool` may not be the outbox's send tool, or null. */
export function commSendToolProblem(tool: string, readOnlyHint: boolean | undefined): string | null {
  const norm = normaliseToolName(toolPart(tool));
  if (!norm.includes("send")) return `tool "${tool}" does not look like a send tool (its name has no "send")`;
  const bad = SEND_DENY_FRAGMENTS.find((f) => norm.includes(f));
  if (bad) return `tool "${tool}" does more than send one message ("${bad}"); choose the plain send tool`;
  if (readOnlyHint === true) return `the server marks tool "${tool}" as read-only, so it is not a send tool`;
  return null;
}

/** Parse what the person typed into at most 5 plain addresses, or say why not. */
export function parseRecipients(to: unknown): { ok: true; list: string[] } | { ok: false; error: string } {
  if (typeof to !== "string" || !to.trim()) return { ok: false, error: "a recipient address is required" };
  if (to.length > 1500) return { ok: false, error: "the recipient list is too long" };
  const list = [...new Set(to.split(/[,;]/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  if (list.length === 0) return { ok: false, error: "a recipient address is required" };
  if (list.length > SEND_MAX_RECIPIENTS) return { ok: false, error: `at most ${SEND_MAX_RECIPIENTS} recipients per send` };
  const bad = list.find((a) => a.length > 254 || !ADDRESS_RE.test(a));
  if (bad !== undefined) return { ok: false, error: `"${singleLine(bad, 80)}" is not a plain email address (name@example.com)` };
  return { ok: true, list };
}

export interface CreateOutboxDeps {
  registry: Pick<ToolRegistry, "get" | "has">;
  serverState: (id: string) => { managed: boolean; enabled: boolean; connected: boolean };
  toolCtx: ToolContext;
  secrets: SecretSource;
  /** The same store the inbox writes local drafts into. */
  drafts: JsonListStore<CommDraft>;
  file: string;
  /** The shared human-approval waiter behind POST /api/approvals/:id. Unset = nothing can be sent. */
  approvals?: { wait: (id: string) => Promise<ApprovalDecision>; resolve: (id: string, d: ApprovalDecision) => boolean };
  killSwitch?: () => boolean;
  log?: (msg: string) => void;
  now?: () => number;
  /** Test seam: how long a card waits for a human. */
  ttlMs?: number;
}

interface SendCard {
  p: CommPendingSend;
  bodyArg: string;
  /** The saved outbox when the card was made: delivery needs it unchanged. */
  outboxJson: string;
}

type Fail = { ok: false; status: number; error: string };

export function createOutbox(deps: CreateOutboxDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => Date.now());
  const ttl = deps.ttlMs ?? SEND_TTL_MS;
  const store = new JsonListStore<StoredOutbox>(deps.file, "outbox", 1, isStoredOutbox);
  const cards = new Map<string, SendCard>();
  /** Drafts whose approved send is running: no new card until the tool call really settles. */
  const sending = new Set<string>();
  const redact = (s: string): string => redactString(s, { secrets: secretList(deps.secrets) });
  const killed = (): boolean => deps.killSwitch?.() === true;

  function current(): CommOutbox | null {
    const s = store.all()[0];
    if (!s) return null;
    const { id: _id, ...rest } = s;
    return rest;
  }

  /** The registry name of the send tool, after the name guard and an enabled + connected check. */
  function liveTool(o: CommOutbox): { name: string } | { error: string } {
    const name = `mcp__${o.server}__${o.tool}`;
    const st = deps.serverState(o.server);
    if (st.managed && !st.enabled) return { error: `the MCP server "${o.server}" is not enabled (${SP.apps})` };
    if (!st.connected || !deps.registry.has(name)) return { error: `the MCP server "${o.server}" is not connected or has no tool "${o.tool}"` };
    const p = commSendToolProblem(o.tool, deps.registry.get(name)?.annotations?.readOnlyHint);
    if (p) return { error: p };
    return { name };
  }

  function status(): CommOutboxStatus {
    const o = current();
    if (!o) return { outbox: null, ready: false, problem: "no send tool is set, so drafts stay on this machine" };
    if (!deps.approvals) return { outbox: o, ready: false, problem: "sending is not available in this server" };
    const live = liveTool(o);
    if ("error" in live) return { outbox: o, ready: false, problem: live.error };
    return { outbox: o, ready: true, problem: "" };
  }

  /** Set the outbox, or clear it with null. The tool name is checked here and again at every send. */
  function save(body: unknown): { ok: true; outbox: CommOutbox | null } | { ok: false; error: string } {
    const raw = (body as { outbox?: unknown } | undefined)?.outbox;
    if (raw === null) {
      store.replace([]);
      log("[communications] the email outbox was cleared: drafts cannot be sent");
      return { ok: true, outbox: null };
    }
    const parsed = CommOutboxSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0] ? `${parsed.error.issues[0].path.join(".") || "outbox"}: ${parsed.error.issues[0].message}` : "invalid outbox" };
    const o = parsed.data;
    const p = commSendToolProblem(o.tool, deps.registry.get(`mcp__${o.server}__${o.tool}`)?.annotations?.readOnlyHint);
    if (p) return { ok: false, error: p };
    store.replace([{ id: "email", ...o }]);
    log(`[communications] the email outbox is now ${o.server}/${o.tool}; every send still needs a human approval`);
    return { ok: true, outbox: o };
  }

  const pendingSends = (): CommPendingSend[] => [...cards.values()].map((c) => c.p);

  /** Ask to send a local draft: registers an approval card and waits for a human on it. Sends nothing by itself. */
  function requestSend(draftId: unknown, to: unknown, subject: unknown): { ok: true; pending: CommPendingSend } | Fail {
    if (typeof draftId !== "string" || !ID16.test(draftId)) return { ok: false, status: 400, error: "bad draft id" };
    const o = current();
    if (!o) return { ok: false, status: 400, error: "no send tool is set (Inbox → Messages → Set up sources and rules → Sending)" };
    if (!deps.approvals) return { ok: false, status: 503, error: "sending is not available in this server" };
    if (killed()) return { ok: false, status: 409, error: "the kill switch is on: sending is paused" };
    const rec = deps.drafts.get(draftId);
    if (!rec) return { ok: false, status: 404, error: "no such draft" };
    if (rec.sent?.ok) return { ok: false, status: 409, error: "this draft was already sent" };
    if (pendingSends().some((p) => p.draftId === draftId)) return { ok: false, status: 409, error: "a send for this draft is already waiting for approval" };
    if (sending.has(draftId)) return { ok: false, status: 409, error: "this draft is being sent right now; wait for it to finish" };
    const r = parseRecipients(to);
    if (!r.ok) return { ok: false, status: 400, error: r.error };
    if (subject !== undefined && typeof subject !== "string") return { ok: false, status: 400, error: "subject must be text" };
    const subj = singleLine((subject ?? "").trim() || (rec.subject ? `Re: ${rec.subject.replace(/^(re:\s*)+/i, "")}` : "(no subject)"), SEND_SUBJECT_MAX);
    const message = rec.text.trim();
    if (!message) return { ok: false, status: 400, error: "nothing to send: the draft is empty" };
    if (message.length > SEND_TEXT_MAX) return { ok: false, status: 400, error: `the draft is longer than ${SEND_TEXT_MAX} characters` };
    const live = liveTool(o);
    if ("error" in live) return { ok: false, status: 503, error: live.error };
    const approvalId = crypto.randomUUID();
    const toText = r.list.join(", ");
    const toolCall: ToolCall = {
      id: approvalId,
      name: live.name,
      args: { [o.toArg]: o.toAsList ? r.list : toText, ...(o.subjectArg ? { [o.subjectArg]: subj } : {}), [o.bodyArg]: message },
    };
    // The denylist still applies (it would block before a human is asked).
    const denied = isDenied(toolCall);
    if (denied.denied) return { ok: false, status: 403, error: `blocked: ${denied.reason ?? "denylisted"}` };
    const createdAt = now();
    const p: CommPendingSend = { approvalId, draftId, subject: subj, to: toText, toolCall, createdAt, expiresAt: createdAt + ttl };
    cards.set(approvalId, { p, bodyArg: o.bodyArg, outboxJson: JSON.stringify(o) });
    log(`[communications] send ${approvalId} of draft ${draftId} is waiting for a human approval (${live.name})`);
    void awaitSend(approvalId);
    return { ok: true, pending: p };
  }

  async function awaitSend(approvalId: string): Promise<void> {
    const approvals = deps.approvals;
    if (!approvals) return;
    const timer = setTimeout(() => {
      approvals.resolve(approvalId, { id: approvalId, decision: "deny", auto: true, reason: "the send card expired unanswered" });
    }, ttl);
    timer.unref?.();
    let decision: ApprovalDecision;
    try {
      decision = await approvals.wait(approvalId);
    } catch (err) {
      decision = { id: approvalId, decision: "deny", auto: true, reason: `the wait failed: ${(err as Error).message.slice(0, 100)}` };
    } finally {
      clearTimeout(timer);
    }
    await deliver(approvalId, decision);
  }

  /**
   * Run the send of one card: the tool is called exactly once, and only when
   * that card is still pending AND the decision is an exact approve /
   * approve-session made by a human (auto === false). The card is consumed by
   * the first decision either way. Never throws.
   */
  async function deliver(approvalId: string, decision: ApprovalDecision): Promise<{ sent: boolean; ok?: boolean; reason: string }> {
    const card = cards.get(approvalId);
    if (!card) {
      log(`[communications] send refused: no pending approval card ${singleLine(String(approvalId), 40)}`);
      return { sent: false, reason: "no pending approval card" };
    }
    cards.delete(approvalId);
    const human = decision.auto === false && decision.id === approvalId;
    if (!human || (decision.decision !== "approve" && decision.decision !== "approve-session")) {
      const why = !human ? `not a human decision${decision.reason ? ` (${singleLine(decision.reason, 80)})` : ""}` : "denied by the user";
      log(`[communications] send ${approvalId} refused: ${why}`);
      return { sent: false, reason: why };
    }
    if (killed()) {
      log(`[communications] send ${approvalId} refused: the kill switch is on`);
      return { sent: false, reason: "the kill switch is on" };
    }
    // The approver may edit the message TEXT only; the tool, recipients and subject stay as on the card.
    const edited = decision.editedArgs?.[card.bodyArg];
    const args = { ...card.p.toolCall.args, ...(typeof edited === "string" && edited.trim() !== "" ? { [card.bodyArg]: edited.slice(0, SEND_TEXT_MAX) } : {}) };
    const final: ToolCall = { ...card.p.toolCall, args };
    const denied = isDenied(final);
    if (denied.denied) {
      log(`[communications] send ${approvalId} refused after approval: ${denied.reason ?? "denylisted"}`);
      return { sent: false, reason: `blocked: ${denied.reason ?? "denylisted"}` };
    }
    // The outbox may have been changed or cleared while the card waited: the card's tool must still be the saved one.
    let stillSet = false;
    try {
      const o = current();
      const live = o ? liveTool(o) : { error: "cleared" };
      stillSet = "name" in live && live.name === final.name && JSON.stringify(o) === card.outboxJson;
    } catch (err) {
      if (!(err instanceof StoreCorruptError)) log(`[communications] send ${approvalId}: ${redact((err as Error).message).slice(0, 200)}`);
    }
    const tool = stillSet ? deps.registry.get(final.name) : undefined;
    let running: Promise<{ result: string; isError?: boolean }> | undefined;
    let ok = false;
    let detail = "";
    if (!tool) {
      detail = "the send settings changed or the tool is no longer connected; nothing was sent";
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined;
      sending.add(card.p.draftId);
      running = Promise.resolve().then(() => tool.run(args, deps.toolCtx));
      try {
        const out = await Promise.race([
          running,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`the send timed out after ${SEND_TIMEOUT_MS / 1000} s; it may still have gone out`)), SEND_TIMEOUT_MS);
            timer.unref?.();
          }),
        ]);
        ok = !out.isError;
        detail = redact(singleLine(out.result, 500));
      } catch (err) {
        detail = redact(singleLine((err as Error).message, 500));
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    try {
      const rec = deps.drafts.get(card.p.draftId);
      if (rec) deps.drafts.put({ ...rec, sent: { at: now(), ok, to: card.p.to, detail } });
    } catch (err) {
      log(`[communications] the send result of draft ${card.p.draftId} could not be recorded: ${redact((err as Error).message).slice(0, 200)}`);
    }
    // Free the draft only once the result is recorded AND the tool call has really settled (a timed-out call may still be running).
    const release = (): void => void sending.delete(card.p.draftId);
    if (running) running.then(release, release);
    log(`[communications] send ${approvalId} approved by the user: ${ok ? "sent" : "failed"}`);
    return { sent: tool !== undefined, ok, reason: ok ? "sent" : detail };
  }

  type Handler = (req: Request, res: Response) => unknown;
  const guarded = (h: Handler) => async (req: Request, res: Response): Promise<void> => {
    try {
      await h(req, res);
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof StoreCorruptError) res.status(500).json({ error: err.message, reason: "store-corrupt" });
      else res.status(500).json({ error: redact(singleLine((err as Error).message, 200)), reason: "failed" });
    }
  };

  function registerApiRoutes(router: Router): void {
    router.get("/communications/outbox", guarded((_req, res) => void res.json(status())));
    router.put("/communications/outbox", guarded((req, res) => {
      const r = save(req.body);
      if (!r.ok) return void res.status(400).json({ error: r.error });
      res.json(status());
    }));
    router.get("/communications/sends", guarded((_req, res) => void res.json({ pending: pendingSends() })));
    router.post("/communications/drafts/:id/send", guarded((req, res) => {
      const b = (req.body ?? {}) as { to?: unknown; subject?: unknown };
      const r = requestSend(req.params["id"], b.to, b.subject);
      if (!r.ok) return void res.status(r.status).json({ error: r.error });
      res.status(202).json({ pending: r.pending });
    }));
  }

  return { status, save, requestSend, deliver, pendingSends, registerApiRoutes };
}
