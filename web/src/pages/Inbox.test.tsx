/**
 * web/src/pages/Inbox.test.tsx — Inbox and Calendar presentation, rendered
 * with react-dom/server (node). Negative controls: the old Calendar privacy
 * sentence claimed "nothing is sent anywhere"; a join link must be https only.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommDraft, CommItem, CommPendingSend, CommSourceStatus, TriagePreview } from "@shared/communications";
import { TRANSPORT_NOTICE } from "@shared/communications";
import { CommSendCard, DraftList, draftState, ItemRow, PreviewSummary, SetupHelp, SourceEditorRow, SourceList, TransportNotice, parseArgsText, newSource, latestOnly, emptyReadView, readViewReducer, canRead } from "./Inbox";
import { JoinLink, briefPrivacyCopy } from "./Calendar";

const item = (o: Partial<CommItem> = {}): CommItem => ({ id: "a".repeat(16), sourceId: "s", sourceKind: "slack", sourceLabel: "Team Slack", server: "slack", sourceRef: "1760.0001", from: "Ann", subject: "<img src=x onerror=alert(1)>", preview: "hi", suspicious: false, ...o });

describe("Inbox", () => {
  it("not-configured shows setup help and no items or sample data", () => {
    const html = renderToStaticMarkup(<SetupHelp />);
    expect(html).toContain("No inbox source is configured");
    expect(html).toContain("no sample data");
  });
  it("shows explicit source states with the server/tool identity", () => {
    const s = (state: CommSourceStatus["state"], problem: string): CommSourceStatus => ({ id: state, kind: "email", label: `L-${state}`, server: "mail", tool: "list_messages", state, problem });
    const html = renderToStaticMarkup(<SourceList selected={undefined} onSelect={() => {}} sources={[s("disconnected", "the MCP server is not connected"), s("disabled", "not enabled"), s("blocked", "not a read"), s("ready", "")]} />);
    for (const w of ["Disconnected", "Server disabled", "Blocked (not a safe read)", "Ready", "mail/list_messages", "not enabled"]) expect(html).toContain(w);
  });
  it("renders message text as escaped text with source identity and no send control", () => {
    const html = renderToStaticMarkup(<ul><ItemRow item={item()} onDraft={() => {}} /></ul>);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("Team Slack");
    expect(html).toContain("1760.0001");
    expect(html).toContain("Write a local draft");
    expect(html).not.toMatch(/>\s*(Send|Reply|Forward|Post)\b/);
  });
  it("NEGATIVE CONTROL: a draft shows no send control unless a send tool is ready, and never once it is sent or waiting", () => {
    const d = (o: Partial<CommDraft> = {}): CommDraft => ({ id: "b".repeat(16), itemId: "a".repeat(16), sourceId: "s", sourceLabel: "Work mail", subject: "Roster", text: "Confirmed.", createdAt: 1, status: "local", ...o });
    const p: CommPendingSend = { approvalId: "ap-1", draftId: "b".repeat(16), subject: "Re: Roster", to: "ann@example.test", toolCall: { id: "ap-1", name: "mcp__mail__send_mail", args: { to: "ann@example.test", subject: "Re: Roster", body: "<b>Confirmed.</b>" } }, createdAt: 1, expiresAt: 2 };
    const off = renderToStaticMarkup(<DraftList drafts={[d()]} onDelete={() => {}} />);
    expect(off).not.toContain("Ask to send");
    expect(off).toContain("local, not sent");
    const noHandler = renderToStaticMarkup(<DraftList drafts={[d()]} canSend onDelete={() => {}} />);
    expect(noHandler).not.toContain("Ask to send");
    const on = renderToStaticMarkup(<DraftList drafts={[d()]} canSend onSend={() => {}} onDelete={() => {}} />);
    expect(on).toContain("Ask to send");
    const waiting = renderToStaticMarkup(<DraftList drafts={[d()]} pending={[p]} canSend onSend={() => {}} onDelete={() => {}} />);
    expect(waiting).not.toContain("Ask to send");
    expect(waiting).toContain("waiting for your approval");
    const done = renderToStaticMarkup(<DraftList drafts={[d({ sent: { at: 2, ok: true, to: "ann@example.test", detail: "queued" } })]} canSend onSend={() => {}} onDelete={() => {}} />);
    expect(done).not.toContain("Ask to send");
    expect(done).toContain("sent to ann@example.test");
    expect(draftState(d({ sent: { at: 2, ok: false, to: "ann@example.test", detail: "refused" } }), false)).toBe("send failed: refused");
    // The card shows every argument, escaped, with both decisions.
    const card = renderToStaticMarkup(<CommSendCard p={p} busy={false} onDecide={() => {}} />);
    for (const w of ["Approval needed", "mcp__mail__send_mail", "ann@example.test", "Re: Roster", "&lt;b&gt;Confirmed.&lt;/b&gt;", "Approve and send", "Deny"]) expect(card).toContain(w);
    expect(card).not.toContain("<b>Confirmed");
  });
  it("flags instruction-like text", () => {
    expect(renderToStaticMarkup(<ul><ItemRow item={item({ suspicious: true })} /></ul>)).toContain("instructions to an AI");
  });
  it("states Slack/Teams is not an execution sandbox", () => {
    const html = renderToStaticMarkup(<TransportNotice text={TRANSPORT_NOTICE} />);
    expect(html).toContain("not an execution sandbox");
  });
  it("dry-run preview says nothing was changed", () => {
    const p: TriagePreview = { id: "b".repeat(16), dryRun: true, sourceId: "s", sourceLabel: "Work mail", createdAt: 1, rulesSource: "built-in", ruleProblems: [], items: [item({ sourceKind: "email" })], results: [{ itemId: "a".repeat(16), category: "urgent", ruleId: "builtin-urgent", reason: "x" }], counts: { urgent: 1, "needs-reply": 0, meeting: 0, fyi: 0, automated: 0 } };
    const html = renderToStaticMarkup(<PreviewSummary p={p} />);
    expect(html).toContain("Nothing was changed in Work mail");
    expect(html).toContain("urgent 1");
  });
  it("source editor offers only readable tools of the chosen registered server", () => {
    const connectors = [{ id: "mail", enabled: true, connected: true, tools: [{ name: "list_messages", readable: true, problem: "" }, { name: "send_mail", readable: false, problem: "write" }] }];
    const html = renderToStaticMarkup(<SourceEditorRow s={newSource(connectors, 1)} connectors={connectors} onChange={() => {}} onRemove={() => {}} />);
    expect(html).toContain("list_messages");
    expect(html).not.toContain("send_mail");
  });
  it("parseArgsText bounds and validates", () => {
    expect(parseArgsText("")).toEqual({});
    expect(parseArgsText('{"folder":"inbox"}')).toEqual({ folder: "inbox" });
    expect(typeof parseArgsText("[1]")).toBe("string");
    expect(typeof parseArgsText("{bad")).toBe("string");
    expect(typeof parseArgsText(`{"a":"${"x".repeat(5000)}"}`)).toBe("string");
  });
});

describe("Calendar copy and Join link", () => {
  it("NEGATIVE CONTROL: never claims nothing is sent when a remote provider is selected", () => {
    const cfg = { defaultProvider: "anthropic-main", defaultModel: "claude-x", providers: { "anthropic-main": { type: "anthropic" } } };
    const t = briefPrivacyCopy(cfg);
    expect(t).not.toContain("nothing is sent anywhere");
    expect(t).toContain('provider "anthropic-main"');
    expect(t).toContain("claude-x");
    expect(t).toContain("notes");
  });
  it("mock stays local, CLI is refused, no provider says so", () => {
    expect(briefPrivacyCopy({ defaultProvider: "m", providers: { m: { type: "mock" } } })).toContain("stays on this machine");
    expect(briefPrivacyCopy({ defaultProvider: "c", providers: { c: { type: "cli" } } })).toContain("refused");
    expect(briefPrivacyCopy(undefined)).toContain("No model provider");
  });
  it("Join link renders only for https, with noopener", () => {
    const ok = renderToStaticMarkup(<JoinLink url="https://teams.microsoft.com/l/meetup-join/x" />);
    expect(ok).toContain('href="https://teams.microsoft.com/l/meetup-join/x"');
    expect(ok).toContain("noopener noreferrer");
    expect(renderToStaticMarkup(<JoinLink url="javascript:alert(1)" />)).toBe("");
    expect(renderToStaticMarkup(<JoinLink url="http://zoom.us/j/1" />)).toBe("");
    expect(renderToStaticMarkup(<JoinLink url={undefined} />)).toBe("");
  });
});

describe("stale state guards", () => {
  it("only the newest request token is current; cancel drops all in flight", () => {
    const l = latestOnly();
    const a = l.next();
    const b = l.next();
    expect(l.isCurrent(a)).toBe(false);
    expect(l.isCurrent(b)).toBe(true);
    l.cancel();
    expect(l.isCurrent(b)).toBe(false);
  });
  it("a failed read or dry-run drops the previous inbox/report (fail-before: old handling kept them)", () => {
    const shown = readViewReducer(emptyReadView(), { t: "inbox", v: { items: [item()] } as never });
    expect(shown.inbox).toBeDefined();
    const oldFail = { ...shown, err: "boom" };
    expect(oldFail.inbox).toBeDefined();
    const failed = readViewReducer(shown, { t: "fail", e: "boom" });
    expect(failed).toEqual({ err: "boom" });
    const rep = readViewReducer(emptyReadView(), { t: "preview", v: { total: 1 } as never });
    expect(readViewReducer(rep, { t: "start" })).toEqual({});
    expect(readViewReducer(rep, { t: "fail", e: "x" }).preview).toBeUndefined();
    expect(readViewReducer(rep, { t: "reset" })).toEqual({});
  });
  it("local draft failures and clears keep the shown results", () => {
    const shown = readViewReducer(emptyReadView(), { t: "inbox", v: { items: [item()] } as never });
    const f = readViewReducer(shown, { t: "sideFail", e: "nope" });
    expect(f.inbox).toBeDefined();
    const cleared = readViewReducer(f, { t: "clearErr" });
    expect(cleared.err).toBeUndefined();
    expect(cleared.inbox).toBeDefined();
  });
});

describe("read gating on stale status", () => {
  it("reads are disabled while the last status load failed (fail-before: only state/busy were checked)", () => {
    expect(canRead("ready", false, undefined)).toBe(true);
    expect(canRead("ready", false, "offline")).toBe(false);
    expect(canRead("ready", true, undefined)).toBe(false);
    expect(canRead("disconnected", false, undefined)).toBe(false);
    expect(canRead(undefined, false, undefined)).toBe(false);
  });
});
