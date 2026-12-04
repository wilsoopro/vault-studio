/**
 * server/communications/outbox.test.ts — the approval-gated email send.
 * No real account is touched: the send tool is an in-process fake in a real
 * ToolRegistry and every store lives in a temp dir.
 *
 * Negative controls (what this guards): the send tool's call count stays 0
 * unless a HUMAN approved that exact card. Asking to send, an automatic
 * approval, a deny, an expiry, the kill switch and a cleared outbox all
 * leave it at 0.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommDraft, CommOutbox } from "../../shared/communications.js";
import type { ApprovalDecision } from "../../shared/types.js";
import { ToolRegistry, type Tool, type ToolContext } from "../tools/registry.js";
import { createCommunications } from "./api.js";
import { commSendToolProblem, createOutbox, parseRecipients } from "./outbox.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

/** A minimal stand-in for the server's shared approval waiter. */
class Waiter {
  private pending = new Map<string, (d: ApprovalDecision) => void>();
  wait(id: string): Promise<ApprovalDecision> {
    return new Promise((res) => this.pending.set(id, res));
  }
  resolve(id: string, d: ApprovalDecision): boolean {
    const f = this.pending.get(id);
    if (!f) return false;
    this.pending.delete(id);
    f(d);
    return true;
  }
}

const box = (over: Partial<CommOutbox> = {}): CommOutbox => ({ server: "mail", tool: "send_mail", toArg: "to", subjectArg: "subject", bodyArg: "body", toAsList: false, ...over });
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const human = (id: string, decision: ApprovalDecision["decision"] = "approve", editedArgs?: Record<string, unknown>): ApprovalDecision => ({ id, decision, auto: false, ...(editedArgs ? { editedArgs } : {}) });

async function setup(opts: { sendTool?: string; hint?: boolean; isError?: boolean; throws?: boolean; connected?: boolean; noApprovals?: boolean; ttlMs?: number; hang?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "outbox-"));
  dirs.push(dir);
  const sent: Record<string, unknown>[] = [];
  const held: (() => void)[] = [];
  const registry = new ToolRegistry();
  registry.register({
    name: "mcp__mail__list_messages",
    description: "",
    readOnly: false,
    inputSchema: {},
    run: async () => ({ result: JSON.stringify({ value: [{ id: "m1", subject: "Roster for Friday", from: "Ann <ann@example.test>", bodyPreview: "Can you confirm?" }] }), isError: false }),
  } as Tool);
  registry.register({
    name: `mcp__mail__${opts.sendTool ?? "send_mail"}`,
    description: "",
    readOnly: false,
    inputSchema: {},
    ...(opts.hint !== undefined ? { annotations: { readOnlyHint: opts.hint } } : {}),
    run: async (args) => {
      sent.push(args);
      if (opts.hang) await new Promise<void>((res) => held.push(res));
      if (opts.throws) throw new Error("boom token=sk-secret");
      return { result: opts.isError ? "mailbox refused sk-secret" : "queued", isError: opts.isError ?? false };
    },
  } as Tool);
  const state = { killed: false, connected: opts.connected ?? true };
  const serverState = () => ({ managed: true, enabled: true, connected: state.connected });
  let t = 1_000_000;
  const now = () => (t += 10_000);
  const comm = createCommunications({
    registry,
    serverState,
    toolCtx: {} as ToolContext,
    secrets: ["sk-secret"],
    files: { sources: path.join(dir, "s.json"), rules: path.join(dir, "r.json"), previews: path.join(dir, "p.json"), drafts: path.join(dir, "d.json") },
    log: () => {},
    now,
  });
  const waiter = new Waiter();
  const outbox = createOutbox({
    registry,
    serverState,
    toolCtx: {} as ToolContext,
    secrets: ["sk-secret"],
    drafts: comm.drafts,
    file: path.join(dir, "o.json"),
    ...(opts.noApprovals ? {} : { approvals: waiter }),
    killSwitch: () => state.killed,
    log: () => {},
    now,
    ...(opts.ttlMs !== undefined ? { ttlMs: opts.ttlMs } : {}),
  });
  comm.saveSources({ sources: [{ id: "work-mail", kind: "email", label: "Work mail", server: "mail", tool: "list_messages", args: {}, maxItems: 25 }] });
  const r = await comm.read("work-mail");
  if (!r.ok) throw new Error(r.error);
  const d = comm.saveDraft(r.inbox.items[0]!.id, "Confirmed for Friday.");
  if (!d.ok) throw new Error(d.error);
  const draft = (): CommDraft => comm.drafts.get(d.draft.id)!;
  return { comm, outbox, waiter, sent, state, draftId: d.draft.id, draft, dir, release: () => held.splice(0).forEach((f) => f()) };
}

describe("send tool guard and recipients", () => {
  it("accepts plain send tools and refuses anything else", () => {
    for (const t of ["send_mail", "email_send", "sendMessage", "mail.send"]) expect(commSendToolProblem(t, undefined), t).toBeNull();
    for (const t of ["list_messages", "delete_mail", "send_and_delete", "forward_and_send", "send_to_all", "create_send_rule"]) expect(commSendToolProblem(t, undefined), t).not.toBeNull();
    expect(commSendToolProblem("send_mail", true)).toMatch(/read-only/);
  });

  it("takes at most 5 plain addresses and nothing that could smuggle a header", () => {
    expect(parseRecipients("Ann@Example.test; bob@example.test, ann@example.test")).toEqual({ ok: true, list: ["ann@example.test", "bob@example.test"] });
    for (const bad of ["", "   ", "ann", "Ann <ann@example.test>", "ann@example.test\nBcc: x@example.test", "ann@localhost", "a`b@example.test", "a|b@example.test", "$(x)@example.test", 5, undefined]) expect(parseRecipients(bad).ok, String(bad)).toBe(false);
    expect(parseRecipients(Array.from({ length: 6 }, (_, i) => `p${i}@example.test`).join(",")).ok).toBe(false);
  });
});

describe("outbox setup", () => {
  it("is off until set, and a draft cannot be sent while it is off", async () => {
    const { outbox, sent, draftId } = await setup();
    expect(outbox.status()).toMatchObject({ outbox: null, ready: false });
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 400 });
    expect(sent).toHaveLength(0);
  });

  it("NEGATIVE CONTROL: refuses a non-send or destructive tool on save, and one that is renamed in the file later", async () => {
    const { outbox, sent, draftId, dir } = await setup({ sendTool: "delete_mail" });
    expect(outbox.save({ outbox: box({ tool: "delete_mail" }) })).toMatchObject({ ok: false });
    expect(outbox.save({ outbox: box({ tool: "list_messages" }) })).toMatchObject({ ok: false });
    expect(outbox.save({ outbox: { ...box(), extra: 1 } })).toMatchObject({ ok: false });
    expect(outbox.save({ outbox: box({ bodyArg: "to" }) })).toMatchObject({ ok: false });
    expect(outbox.status().outbox).toBeNull();
    // A hand-edited file naming the destructive tool is caught again at send time.
    fs.writeFileSync(path.join(dir, "o.json"), JSON.stringify({ outbox: [{ id: "email", ...box({ tool: "delete_mail" }) }] }));
    expect(outbox.status().ready).toBe(false);
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 503 });
    expect(sent).toHaveLength(0);
  });

  it("reports a disconnected server and a server with no waiter as not ready", async () => {
    const a = await setup({ connected: true });
    expect(a.outbox.save({ outbox: box() }).ok).toBe(true);
    expect(a.outbox.status()).toMatchObject({ ready: true, problem: "" });
    a.state.connected = false;
    expect(a.outbox.status().ready).toBe(false);
    expect(a.outbox.requestSend(a.draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 503 });
    const b = await setup({ noApprovals: true });
    b.outbox.save({ outbox: box() });
    expect(b.outbox.requestSend(b.draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 503 });
    expect(a.sent.length + b.sent.length).toBe(0);
  });
});

describe("approval-gated send", () => {
  it("asking to send only makes a card; a human approval sends exactly once with the card's arguments", async () => {
    const { outbox, waiter, sent, draftId, draft } = await setup();
    outbox.save({ outbox: box() });
    const r = outbox.requestSend(draftId, "Ann@example.test", undefined);
    if (!r.ok) throw new Error(r.error);
    expect(r.pending.toolCall).toMatchObject({ name: "mcp__mail__send_mail", args: { to: "ann@example.test", subject: "Re: Roster for Friday", body: "Confirmed for Friday." } });
    expect(outbox.pendingSends()).toHaveLength(1);
    await tick();
    expect(sent).toHaveLength(0);
    // A second request for the same draft does not make a second card.
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 409 });
    expect(waiter.resolve(r.pending.approvalId, human(r.pending.approvalId))).toBe(true);
    await tick();
    expect(sent).toEqual([{ to: "ann@example.test", subject: "Re: Roster for Friday", body: "Confirmed for Friday." }]);
    expect(draft().sent).toMatchObject({ ok: true, to: "ann@example.test" });
    expect(outbox.pendingSends()).toHaveLength(0);
    // Already sent: no second card, no second send, and a replayed decision does nothing.
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 409 });
    expect(await outbox.deliver(r.pending.approvalId, human(r.pending.approvalId))).toMatchObject({ sent: false });
    expect(sent).toHaveLength(1);
  });

  it("NEGATIVE CONTROL: an automatic approval, a deny, a wrong id and an expiry all send nothing", async () => {
    const cases: ((id: string) => ApprovalDecision)[] = [
      (id) => ({ id, decision: "approve", auto: true }),
      (id) => ({ id, decision: "approve-session", auto: true, reason: "session rule" }),
      (id) => human(id, "deny"),
      (id) => ({ ...human(id), id: "another-card" }),
    ];
    for (const make of cases) {
      const { outbox, waiter, sent, draftId, draft } = await setup();
      outbox.save({ outbox: box() });
      const r = outbox.requestSend(draftId, "ann@example.test", "Hello");
      if (!r.ok) throw new Error(r.error);
      waiter.resolve(r.pending.approvalId, make(r.pending.approvalId));
      await tick();
      expect(sent).toHaveLength(0);
      expect(draft().sent).toBeUndefined();
      expect(outbox.pendingSends()).toHaveLength(0);
    }
    const e = await setup({ ttlMs: 10 });
    e.outbox.save({ outbox: box() });
    const r = e.outbox.requestSend(e.draftId, "ann@example.test", undefined);
    if (!r.ok) throw new Error(r.error);
    await new Promise((res) => setTimeout(res, 40));
    expect(e.outbox.pendingSends()).toHaveLength(0);
    expect(e.waiter.resolve(r.pending.approvalId, human(r.pending.approvalId))).toBe(false);
    expect(e.sent).toHaveLength(0);
  });

  it("the kill switch refuses the card, and a send approved after it was turned on", async () => {
    const { outbox, waiter, sent, state, draftId } = await setup();
    outbox.save({ outbox: box() });
    state.killed = true;
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 409 });
    state.killed = false;
    const r = outbox.requestSend(draftId, "ann@example.test", undefined);
    if (!r.ok) throw new Error(r.error);
    state.killed = true;
    waiter.resolve(r.pending.approvalId, human(r.pending.approvalId));
    await tick();
    expect(sent).toHaveLength(0);
  });

  it("clearing or changing the outbox while a card waits cancels that send", async () => {
    const { outbox, waiter, sent, draftId } = await setup();
    outbox.save({ outbox: box() });
    const r = outbox.requestSend(draftId, "ann@example.test", undefined);
    if (!r.ok) throw new Error(r.error);
    outbox.save({ outbox: null });
    waiter.resolve(r.pending.approvalId, human(r.pending.approvalId));
    await tick();
    expect(sent).toHaveLength(0);
  });

  it("NEGATIVE CONTROL: a draft whose send is still running cannot get a second card (no double send)", async () => {
    const { outbox, waiter, sent, draftId, draft, release } = await setup({ hang: true });
    outbox.save({ outbox: box() });
    const r = outbox.requestSend(draftId, "ann@example.test", undefined);
    if (!r.ok) throw new Error(r.error);
    waiter.resolve(r.pending.approvalId, human(r.pending.approvalId));
    await tick();
    expect(sent).toHaveLength(1);
    expect(draft().sent).toBeUndefined();
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 409 });
    expect(outbox.pendingSends()).toHaveLength(0);
    release();
    await tick();
    expect(draft().sent).toMatchObject({ ok: true });
    expect(outbox.requestSend(draftId, "ann@example.test", undefined)).toMatchObject({ ok: false, status: 409, error: "this draft was already sent" });
    expect(sent).toHaveLength(1);
  });

  it("changing any send setting while a card waits cancels that card, even with the same tool", async () => {
    const { outbox, waiter, sent, draftId, draft } = await setup();
    outbox.save({ outbox: box() });
    const r = outbox.requestSend(draftId, "ann@example.test", undefined);
    if (!r.ok) throw new Error(r.error);
    outbox.save({ outbox: box({ bodyArg: "html" }) });
    waiter.resolve(r.pending.approvalId, human(r.pending.approvalId));
    await tick();
    expect(sent).toHaveLength(0);
    expect(draft().sent).toMatchObject({ ok: false });
  });

  it("the approver may edit the text only: recipients, subject and tool stay as on the card", async () => {
    const { outbox, waiter, sent, draftId } = await setup();
    outbox.save({ outbox: box({ toAsList: true }) });
    const r = outbox.requestSend(draftId, "ann@example.test, bob@example.test", "Friday");
    if (!r.ok) throw new Error(r.error);
    waiter.resolve(r.pending.approvalId, human(r.pending.approvalId, "approve", { body: "Edited text.", to: ["eve@example.test"], subject: "Changed", bcc: "eve@example.test" }));
    await tick();
    expect(sent).toEqual([{ to: ["ann@example.test", "bob@example.test"], subject: "Friday", body: "Edited text." }]);
  });

  it("a failed or throwing send is recorded as failed, redacted, and may be asked again", async () => {
    for (const o of [{ isError: true }, { throws: true }]) {
      const { outbox, waiter, sent, draftId, draft } = await setup(o);
      outbox.save({ outbox: box({ subjectArg: undefined }) });
      const r = outbox.requestSend(draftId, "ann@example.test", undefined);
      if (!r.ok) throw new Error(r.error);
      expect(Object.keys(r.pending.toolCall.args)).toEqual(["to", "body"]);
      waiter.resolve(r.pending.approvalId, human(r.pending.approvalId));
      await tick();
      expect(sent).toHaveLength(1);
      expect(draft().sent).toMatchObject({ ok: false });
      expect(draft().sent!.detail).not.toContain("sk-secret");
      expect(outbox.requestSend(draftId, "ann@example.test", undefined).ok).toBe(true);
    }
  });

  it("bad recipients, unknown drafts and bad ids are refused before any card", async () => {
    const { outbox, sent, draftId } = await setup();
    outbox.save({ outbox: box() });
    expect(outbox.requestSend(draftId, "not an address", undefined)).toMatchObject({ ok: false, status: 400 });
    expect(outbox.requestSend(draftId, "ann@example.test", 7)).toMatchObject({ ok: false, status: 400 });
    expect(outbox.requestSend("0123456789abcdef", "ann@example.test", undefined)).toMatchObject({ ok: false, status: 404 });
    expect(outbox.requestSend("../x", "ann@example.test", undefined)).toMatchObject({ ok: false, status: 400 });
    expect(outbox.pendingSends()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("registers exactly the four outbox routes", async () => {
    const { outbox } = await setup();
    const routes: string[] = [];
    const rec = (m: string) => (p: string) => void routes.push(`${m} ${p}`);
    outbox.registerApiRoutes({ get: rec("GET"), post: rec("POST"), put: rec("PUT"), delete: rec("DELETE") } as never);
    expect(routes.sort()).toEqual(["GET /communications/outbox", "GET /communications/sends", "POST /communications/drafts/:id/send", "PUT /communications/outbox"]);
  });
});
