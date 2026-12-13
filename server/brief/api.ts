/**
 * server/brief/api.ts — the Morning brief (wave 2, #3): the run behind the
 * "Morning brief" automation template, GET /api/brief, and "Send to Slack"
 * through a human approval card.
 *
 *   GET  /brief[?date=]   the day's brief (default: the newest), or the
 *                         optional brief.file note; 404 reason no-brief
 *   GET  /brief/dates     dates with a stored brief, newest first
 *   POST /brief/send      {date, itemId, text?} -> 202 {pending, approvalId, toolCall}
 *   GET  /brief/sends     sends waiting for their approval card
 *   (the card is answered on the existing POST /api/approvals/:id)
 *
 * How a run reads mail — security decisions:
 *  - ONLY through the MCP server + list tool named in brief.mail, and only
 *    when that server is ENABLED (Settings > MCP) and connected. The server
 *    calls that one tool itself with the configured args; the model never
 *    chooses what to call.
 *  - That read goes through the automations' (yolo-free) approval engine
 *    under the JOB's approval mode, as a read-only call: `trust-reads`
 *    approves it (and audits it), `ask` cannot (nobody is there), so the run
 *    ends "denied-tools". The mail tool must pass an ALLOWLIST (review
 *    MAJOR 3, server/approval/outbound.ts isReadOnlyMailTool): the server's
 *    readOnlyHint, or a list_/get_/search_/read_/fetch_ name with no write
 *    verb — at save time and again here against the connected server.
 *  - The mail is then handed to the model fenced as data (triage.ts) with NO
 *    tools offered. If the model emits a tool call anyway it is NOT run; the
 *    brief says so in a banner. Only plain API provider types may triage
 *    (TRIAGE_PROVIDER_TYPES): an agent CLI runs its own tools, so it is never
 *    given mail at all.
 *  - The run's chat session gets only mail-free text and is LOCKED (review
 *    MAJOR 1): it cannot be continued or forked and feeds no learning.
 *
 * How a draft is sent — security decisions:
 *  - Never automatically. POST /brief/send only creates a pending approval
 *    card; the MCP send tool runs after a human approves THAT card on
 *    POST /api/approvals/:id. The approval engine is not consulted for an
 *    auto-approval at all, so no mode — not trust, not an active YOLO grant,
 *    not "approve for session" — can skip the card.
 *  - The channel comes from config, never from mail or model text; an
 *    approver's edit may change the text only.
 *  - One send per draft: a second request while one waits, or after it was
 *    sent, is a 409. An unanswered card is denied after SEND_TTL_MS.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Router } from "express";
import {
  BRIEF_STREAM,
  type ApprovalDecision,
  type BriefHold,
  type BriefListView,
  type BriefPendingSend,
  type BriefRecord,
  type Config,
  type SseEvent,
  type ToolCall,
  type UnattendedApprovalMode,
} from "../../shared/types.js";
import type { ApprovalEngine } from "../approval/engine.js";
import { isDenied } from "../approval/denylist.js";
import { isReadOnlyMailTool } from "../approval/outbound.js";
import type { Provider } from "../providers/base.js";
import { resolveProviderName, providerConfigOf } from "../providers/registry.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";
import { redactString, secretList, type SecretSource } from "../redact.js";
import { isIsoDate, todayInZone, MAX_NOTE_BYTES } from "../notes.js";
import { isWithin, realpathOrUndefined } from "../fs-guard.js";
import { parseMailList, singleLine, isAutomatedSender } from "./mail.js";
import { buildDraftPrompt, buildTriagePrompt, decisionsForChunk, newNonce, parseTriageReply, renderBriefMarkdown, triageItems, triageReplyIssue, type TriageDecision } from "./triage.js";
import { BriefStore } from "./store.js";
import { extrasSignIn, renderDailyExtras, type DailyExtras, type DailySources } from "./daily.js";
import { parseAction, Tracker, TrackerError } from "./tracker.js";
import { digestText, HoldStore, PROBE_EVERY_MS, reminderDue, reminderText, signInFix, withSignInHint } from "./notify.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

/** An unanswered send card is denied after this long. */
export const SEND_TTL_MS = 15 * 60 * 1000;
/** Budget for the mail read and the triage model call. */
const READ_TIMEOUT_MS = 60_000;
const TRIAGE_TIMEOUT_MS = 120_000;
const SEND_TEXT_MAX = 4000;
/** Review MINOR 6: at most this many model-chosen tool names are logged, each at most this long. */
const MAX_LOGGED_TOOLS = 3;
const TOOL_NAME_LOG_MAX = 64;

/** Where an MCP server stands, for "is the mail server enabled?". */
export interface ServerState {
  /** True when the server is a Settings > MCP record (false: mcp.json or unknown). */
  managed: boolean;
  enabled: boolean;
  connected: boolean;
}

export interface CreateBriefDeps {
  config: Config;
  briefsDir: string;
  registry: ToolRegistry;
  serverState: (id: string) => ServerState;
  /** The automations' yolo-free engine: the unattended read is decided here. */
  engine: ApprovalEngine;
  makeProvider: (name: string) => Provider;
  /** The shared human-approval waiter behind POST /api/approvals/:id. */
  approvals: { wait: (id: string) => Promise<ApprovalDecision>; resolve: (id: string, d: ApprovalDecision) => boolean };
  broadcast: (session: string, ev: SseEvent) => void;
  toolCtx: ToolContext;
  secrets: SecretSource;
  log?: (msg: string) => void;
  now?: () => Date;
  /** Daily brief: the calendar, Slack and task sources (brief/daily.ts). Absent: mail only. */
  daily?: DailySources;
  /** The Brief page's address, for the link in the Slack summary. */
  appUrl?: () => string | undefined;
}

export interface BriefRunContext {
  approvalMode: UnattendedApprovalMode;
  provider?: string;
  model?: string;
  runId: string;
  sessionId?: string;
}

export interface BriefRunResult {
  status: "ok" | "error" | "denied-tools";
  error?: string;
  /**
   * Review MAJOR 1: the run transcript's assistant turn. MAIL-FREE by
   * construction: counts, the source names from config and a link to the
   * Brief view. Never a sender, subject, note or draft.
   */
  note?: string;
  /** A short, mail-free description of what was read (the transcript's first turn). */
  summary?: string;
  /** The brief's date (YYYY-MM-DD) on success. */
  date?: string;
}

/**
 * Review MINOR 9: provider TYPES that may triage mail — an allowlist of plain
 * API providers whose tool calls come back to us (and are never run here). An
 * agent-CLI provider runs its own tools, and any future type fails closed.
 */
export const TRIAGE_PROVIDER_TYPES: ReadonlySet<string> = new Set(["bedrock", "anthropic", "openai-compatible", "mock"]);

/** The read-only hint an MCP server declared for one of its tools (undefined: none / not connected). */
export type ReadHintLookup = (server: string, tool: string) => boolean | undefined;

/** Why the mail tool may not be read unattended, or null (review MAJOR 3: an allowlist). */
function mailToolProblem(server: string, tool: string, hintOf: ReadHintLookup): string | null {
  if (isReadOnlyMailTool(tool, hintOf(server, tool))) return null;
  return (
    `brief.mail.tool "${tool}" is not a read tool: the brief reads mail only with a tool the server marks readOnlyHint, ` +
    "or one named list_/get_/search_/read_/fetch_… with no write verb in it (e.g. list_messages)"
  );
}

/** Why brief config is not acceptable for these roots, or null. Used on save. */
export function briefConfigProblem(config: Pick<Config, "brief" | "vault" | "workspaceRoots">, hintOf: ReadHintLookup = () => undefined): string | null {
  const b = config.brief;
  if (!b) return null;
  if (b.mail) {
    const problem = mailToolProblem(b.mail.server, b.mail.tool, hintOf);
    if (problem) return problem;
  }
  if (b.file) {
    const resolved = resolveBriefFile(b.file, "2000-01-01", config);
    if ("error" in resolved) return resolved.error;
  }
  return null;
}

/** Resolve brief.file for `date` and check it sits inside workspaceRoots (lexically, then by realpath when it exists). */
function resolveBriefFile(template: string, date: string, config: Pick<Config, "vault" | "workspaceRoots">): { file: string } | { error: string } {
  if (!isIsoDate(date)) return { error: "date must be YYYY-MM-DD" };
  const filled = template.split("{date}").join(date);
  let file: string;
  if (path.isAbsolute(filled)) file = path.resolve(filled);
  else if (config.vault) file = path.resolve(config.vault.root, filled);
  else return { error: "brief.file is relative but vault.root is not set" };
  const inside = (p: string): boolean =>
    config.workspaceRoots.some((w) => {
      const ws = path.resolve(w);
      return isWithin(p, realpathOrUndefined(ws) ?? ws);
    });
  if (!inside(file)) return { error: `brief.file must be inside one of workspaceRoots (${config.workspaceRoots.join(", ")})` };
  const real = realpathOrUndefined(file);
  if (real && !inside(real)) return { error: "brief.file resolves (through a symlink) outside workspaceRoots" };
  return { file: real ?? file };
}

/** Room for a 25-message triage JSON (categories, notes and short drafts). */
const TRIAGE_MAX_TOKENS = 8192;

/** Collect a provider's text with a hard time limit; tool calls are COUNTED, never run. */
async function runTriageModel(provider: Provider, model: string, system: string, user: string): Promise<{ text: string; toolCalls: string[]; error?: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TRIAGE_TIMEOUT_MS);
  timer.unref?.();
  let text = "";
  const toolCalls: string[] = [];
  let error: string | undefined;
  try {
    // tools: [] — the triage model is offered nothing it could call.
    for await (const ev of provider.stream({ model, system, messages: [{ role: "user", content: user }], tools: [], signal: ac.signal, maxTokens: TRIAGE_MAX_TOKENS })) {
      if (ev.type === "text") text += ev.delta;
      else if (ev.type === "tool_call") toolCalls.push(ev.name);
      else if (ev.type === "error") error = ev.message;
    }
  } catch (err) {
    error = ac.signal.aborted ? `timed out after ${TRIAGE_TIMEOUT_MS / 1000} s` : (err as Error).message;
  } finally {
    clearTimeout(timer);
  }
  return { text, toolCalls, ...(error !== undefined ? { error } : {}) };
}

/** Run `p` with a time limit. */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000} s`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => timer && clearTimeout(timer));
}

export function createBrief(deps: CreateBriefDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => new Date());
  const store = new BriefStore(deps.briefsDir, log);
  const tracker = new Tracker(deps.briefsDir, log);
  const holds = new HoldStore(deps.briefsDir);
  const pending = new Map<string, BriefPendingSend>();
  let lastManualDigest = 0;
  const redact = (s: string): string => redactString(s, { secrets: secretList(deps.secrets) });
  const nudge = (what: "updated" | "send"): void => {
    try {
      deps.broadcast(BRIEF_STREAM, { type: "brief", what });
    } catch {
      /* a nudge is cosmetic */
    }
  };

  /** The registry name of a server's tool, after checking the server is enabled + connected. */
  function liveTool(server: string, tool: string): { name: string } | { error: string } {
    const st = deps.serverState(server);
    if (st.managed && !st.enabled) return { error: `the MCP server "${server}" is not enabled (${SP.apps})` };
    const name = `mcp__${server}__${tool}`;
    if (!st.connected || !deps.registry.has(name)) return { error: `the MCP server "${server}" is not connected or has no tool "${tool}"` };
    return { name };
  }

  const clockIn = (ts: number): string =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...(deps.config.timezone ? { timeZone: deps.config.timezone } : {}) }).format(ts);
  const appUrl = (): string | undefined => deps.appUrl?.();

  /** Whether the self-DM summary can be posted, or why not. */
  function digestTarget(): { ok: true; name: string; channel: string; channelArg: string; textArg: string } | { ok: false; problem: string } {
    const b = deps.config.brief;
    if (!b?.digest) return { ok: false, problem: `no self-DM is set (${SP.dailyBrief})` };
    if (!b.slack) return { ok: false, problem: `no Slack send tool is set (${SP.dailyBrief} > Slack server and send tool)` };
    const live = liveTool(b.slack.server, b.slack.tool);
    if ("error" in live) return { ok: false, problem: live.error };
    return { ok: true, name: live.name, channel: b.digest.channel, channelArg: b.slack.channelArg, textArg: b.slack.textArg };
  }

  /**
   * Post text to YOUR OWN Slack DM (brief.digest.channel). The only post that
   * skips the approval card: the channel comes from config (a `D…` id only,
   * checked by the schema), never from mail or a model, and the denylist
   * still applies. Never throws.
   */
  async function postToSelfDm(text: string): Promise<{ at: number; ok: boolean; detail: string }> {
    const at = Date.now();
    const t = digestTarget();
    if (!t.ok) return { at, ok: false, detail: t.problem };
    const call: ToolCall = { id: crypto.randomUUID(), name: t.name, args: { [t.channelArg]: t.channel, [t.textArg]: text } };
    const denied = isDenied(call);
    if (denied.denied) return { at, ok: false, detail: `blocked: ${denied.reason ?? "denylisted"}` };
    const tool = deps.registry.get(t.name);
    if (!tool) return { at, ok: false, detail: `no tool ${t.name}` };
    try {
      const out = await withTimeout(tool.run(call.args, deps.toolCtx), READ_TIMEOUT_MS, "the Slack post");
      const detail = withSignInHint(redact(singleLine(out.result, 300)));
      log(`[brief] self-DM post ${out.isError ? "failed" : "sent"} through ${t.name}`);
      return { at, ok: !out.isError, detail: out.isError ? detail : "" };
    } catch (err) {
      return { at, ok: false, detail: withSignInHint(redact((err as Error).message).slice(0, 300)) };
    }
  }

  async function postSummary(record: BriefRecord, note?: string): Promise<{ at: number; ok: boolean; detail: string }> {
    const nowMs = now().getTime();
    const list = tracker.view(record.date, nowMs);
    const url = appUrl();
    return postToSelfDm(
      digestText({ date: record.date, list, ...(record.agenda ? { agenda: record.agenda } : {}), ...(record.tasks ? { tasks: record.tasks } : {}), ...(deps.config.timezone ? { tz: deps.config.timezone } : {}), now: nowMs, ...(url ? { url } : {}), ...(note ? { note } : {}) }),
    );
  }

  /**
   * The mail read failed. On an expired sign-in the day's summary is HELD:
   * the hold is recorded (the keeper re-tries), and a reminder goes to your
   * DM when one is due. Any other failure is an ordinary error.
   */
  async function mailFailed(date: string, rawError: string): Promise<BriefRunResult> {
    // Classified on the RAW text: redaction can blank a whole error that
    // carries a token-like string, which would hide the sign-in signal. Only
    // the fixed command leaves this check; the shown error is redacted.
    const fix = signInFix(rawError);
    const shown = `the mail tool failed: ${redact(rawError).slice(0, 400)}`;
    const hinted = fix ? `${shown} — this looks like an expired sign-in: sign in to that connector again, then run the brief again.` : shown;
    if (!fix) return { status: "error", error: hinted };
    const at = now().getTime();
    const prev = holds.get(date);
    const hold: BriefHold = prev
      ? { ...prev, problem: hinted, attempts: prev.attempts + 1, lastAttemptAt: at }
      : { date, since: at, problem: hinted, fix, attempts: 1, lastAttemptAt: at, reminders: [] };
    if (reminderDue(hold, at)) {
      const sent = deps.config.brief?.digest?.enabled ? await postToSelfDm(reminderText(hold, appUrl())) : undefined;
      // A Slack connector may share the expired sign-in, so the reminder often has to wait for Studio.
      hold.reminders.push(sent?.ok ? { at, via: "slack", ok: true } : { at, via: "studio", ok: true });
    }
    try {
      holds.put(hold);
    } catch (err) {
      log(`[brief] could not save the sign-in hold: ${(err as Error).message}`);
    }
    nudge("updated");
    return { status: "error", error: `${hinted} Today's summary is held; Vault Studio tries again every ${PROBE_EVERY_MS / 60_000} minutes.` };
  }

  /** One Morning brief run (the automation job kind "morning-brief"). Never throws. */
  async function run(ctx: BriefRunContext): Promise<BriefRunResult> {
    const cfg = deps.config.brief?.mail;
    if (!cfg) return { status: "error", error: `brief.mail is not set: choose the mail MCP server and its list tool in ${SP.dailyBrief}` };
    const live = liveTool(cfg.server, cfg.tool);
    if ("error" in live) return { status: "error", error: live.error };
    const tool = deps.registry.get(live.name);
    if (!tool) return { status: "error", error: `no tool ${live.name}` };
    // Review MAJOR 3: re-checked at run time against what the CONNECTED server
    // declares (config.json can be hand-edited past the save check).
    const problem = mailToolProblem(cfg.server, cfg.tool, () => tool.annotations?.readOnlyHint);
    if (problem) return { status: "error", error: problem };

    // The read: decided by the yolo-free engine under the JOB's mode, as a
    // read-only call ONLY because the allowlist above just said so (never
    // forced: a tool that fails it never reaches this point).
    const call: ToolCall = { id: crypto.randomUUID(), name: live.name, args: { ...cfg.args } };
    const decision = deps.engine.decide(call, ctx.approvalMode, { readOnly: true });
    if (decision.disposition === "denied") return { status: "error", error: `the mail read was blocked: ${decision.reason}` };
    if (decision.disposition === "needs-approval") {
      return { status: "denied-tools", error: `reading mail needs approval in "${ctx.approvalMode}" mode and nobody is here to approve it (use trust-reads for the Morning brief)` };
    }
    const date = todayInZone(now(), deps.config.timezone);
    let raw: string;
    try {
      const out = await withTimeout(tool.run(call.args, deps.toolCtx), READ_TIMEOUT_MS, "the mail read");
      if (out.isError) return await mailFailed(date, out.result);
      raw = out.result;
    } catch (err) {
      return await mailFailed(date, (err as Error).message);
    }
    const messages = parseMailList(raw, cfg.maxMessages);
    if ("error" in messages) return { status: "error", error: messages.error };
    // Daily brief: calendar, Slack and tasks are read while the mail is triaged.
    const extrasP: Promise<DailyExtras> = deps.daily
      ? deps.daily.gather(date, { approvalMode: ctx.approvalMode, runId: ctx.runId, ...(ctx.provider ? { provider: ctx.provider } : {}), ...(ctx.model ? { model: ctx.model } : {}) }).catch(() => ({ banners: [] }))
      : Promise.resolve({ banners: [] });

    const banners: string[] = [];
    let decisions: ReturnType<typeof parseTriageReply>;
    if (messages.length > 0) {
      const providerName = resolveProviderName(deps.config, ctx.provider);
      const model = ctx.model ?? deps.config.defaultModel ?? "";
      const pc = providerConfigOf(deps.config, providerName);
      if (!pc || !model) {
        banners.push("No model is configured, so the mail is sorted by sender and has no drafts.");
      } else if (!TRIAGE_PROVIDER_TYPES.has(pc.type)) {
        // Security decision (review MINOR 9: an allowlist): an agent-CLI
        // provider (claude / antigravity / codex / kiro) runs ITS OWN tools under
        // its own permission mode, so `tools: []` does not disarm it, and a
        // provider type added later is unknown here. Neither is handed mail;
        // the brief falls back to the sender rule.
        banners.push(`The provider "${providerName}" is an agent CLI that runs its own tools (or not a plain API provider), so it is not given your mail. Mail is sorted by sender with no drafts; pick an API provider for the Morning brief job to get drafts.`);
      } else {
        // One call for the whole inbox made the model answer with a short
        // question and no JSON. Smaller batches stay inside the reply format.
        const provider = deps.makeProvider(providerName);
        const merged = new Map<string, TriageDecision>();
        const issues: string[] = [];
        const CHUNK = 8;
        for (let i = 0; i < messages.length; i += CHUNK) {
          const chunk = messages.slice(i, i + CHUNK);
          const prompt = buildTriagePrompt(chunk, newNonce());
          let res: Awaited<ReturnType<typeof runTriageModel>>;
          try {
            res = await runTriageModel(provider, model, prompt.system, prompt.user);
          } catch (err) {
            res = { text: "", toolCalls: [], error: (err as Error).message };
          }
          if (res.toolCalls.length > 0) {
            const names = [...new Set(res.toolCalls)].slice(0, MAX_LOGGED_TOOLS).map((n) => redact(singleLine(n, 200)).slice(0, TOOL_NAME_LOG_MAX));
            const more = new Set(res.toolCalls).size > MAX_LOGGED_TOOLS ? ` and ${new Set(res.toolCalls).size - MAX_LOGGED_TOOLS} more` : "";
            log(`[brief] the triage model asked to use a tool (${names.join(", ")}${more}); ignored — the brief has no tools`);
            banners.push(`The model asked to use a tool (${names.join(", ")}${more}) while reading your mail. Nothing was run: the Morning brief has no tools.`);
          }
          if (res.error) {
            issues.push(redact(res.error).slice(0, 200));
            continue;
          }
          const part = decisionsForChunk(res.text, chunk);
          if (!part) issues.push(triageReplyIssue(res.text, chunk));
          else for (const [ref, decision] of part) merged.set(ref, decision);
        }
        const needDrafts = messages.filter((m) => {
          const d = merged.get(m.ref);
          if (d?.category === "fyi" || d?.draft) return false;
          if (!d && isAutomatedSender(m.from, m.fromAddress)) return false;
          return true;
        });
        for (let i = 0; i < needDrafts.length; i += CHUNK) {
          const chunk = needDrafts.slice(i, i + CHUNK);
          const prompt = buildDraftPrompt(chunk, newNonce());
          let res: Awaited<ReturnType<typeof runTriageModel>>;
          try {
            res = await runTriageModel(provider, model, prompt.system, prompt.user);
          } catch (err) {
            res = { text: "", toolCalls: [], error: (err as Error).message };
          }
          if (res.error) {
            issues.push(redact(res.error).slice(0, 200));
            continue;
          }
          const part = decisionsForChunk(res.text, chunk);
          if (!part) {
            issues.push(triageReplyIssue(res.text, chunk));
            continue;
          }
          for (const [ref, decision] of part) {
            if (!decision.draft) continue;
            const prev = merged.get(ref);
            merged.set(ref, { category: prev?.category === "fyi" ? "fyi" : "needs-action", note: prev?.note || decision.note, draft: decision.draft });
          }
        }
        decisions = merged.size > 0 ? merged : undefined;
        if (!decisions) {
          const why = issues[0] ?? "no reply";
          banners.push(`The model's answer could not be read (${why}), so it is sorted by sender and has no drafts.`);
        } else if (issues.length > 0) {
          banners.push(`${issues.length} batch(es) could not be read (${issues[0]}), so those messages are sorted by sender.`);
        }
      }
    }
    const { items, triage } = triageItems(messages, decisions);
    const suspicious = items.filter((i) => i.suspicious).length;
    if (suspicious > 0) banners.push(`${suspicious} message(s) contain text that looks like instructions to an AI. They were treated as data and have no draft.`);

    const extras = await extrasP;
    banners.push(...extras.banners);
    // A re-run the same day keeps what was already sent, so nothing is sent twice.
    const before = store.get(date);
    for (const it of items) {
      const prev = before?.items.find((p) => p.id === it.id);
      if (prev?.sent) it.sent = prev.sent;
    }
    const generatedAt = now().getTime();
    const source = { server: cfg.server, tool: cfg.tool };
    const extrasMd = renderDailyExtras(extras, deps.config.timezone);
    const markdown = renderBriefMarkdown({ date, generatedAt, items, banners, source, messageCount: messages.length }) + (extrasMd ? `\n${extrasMd.trimEnd()}\n` : "");
    const signIn = extrasSignIn(extras);
    const record: BriefRecord = {
      date,
      generatedAt,
      runId: ctx.runId,
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      source,
      triage,
      messageCount: messages.length,
      items,
      banners,
      markdown,
      ...(extras.agenda ? { agenda: extras.agenda } : {}),
      ...(extras.slack ? { slack: extras.slack } : {}),
      ...(extras.tasks ? { tasks: extras.tasks } : {}),
      ...(signIn ? { signIn } : {}),
      ...(before?.digest ? { digest: before.digest } : {}),
    };
    // The tracked list: every mail item stays until you close it.
    try {
      tracker.merge([...items, ...(extras.slackItems ?? [])], date, generatedAt);
    } catch (err) {
      banners.push(`Your tracked list could not be updated (${redact((err as Error).message).slice(0, 200)}).`);
    }
    // The mail worked, so a summary held on a sign-in is released.
    const wasHeld = holds.get(date);
    if (wasHeld) holds.clear();
    // Once per day: the summary to your own Slack DM (off unless you turned it on).
    if (deps.config.brief?.digest?.enabled && !record.digest?.ok) {
      record.digest = await postSummary(record, wasHeld ? `Held since ${clockIn(wasHeld.since)} on a sign-in; it works again now.` : undefined);
    }
    try {
      store.put(record);
    } catch (err) {
      return { status: "error", error: `could not save the brief: ${(err as Error).message}` };
    }
    nudge("updated");
    const needs = items.filter((i) => i.category === "needs-action").length;
    const drafts = items.filter((i) => i.draft).length;
    // Review MAJOR 1: counts and a link only — nothing that came from the mail, calendar or Slack.
    const more = [
      extras.agenda ? `${extras.agenda.meetings.length} meeting(s)` : "",
      extras.slack ? `${extras.slack.messageCount} Slack message(s)` : "",
      extras.tasks ? `${extras.tasks.carried.length} carried task(s)` : "",
    ].filter(Boolean);
    return {
      status: "ok",
      date,
      note: `The Daily brief for ${date} is ready: ${needs} need action, ${items.length - needs} FYI, ${drafts} draft(s)${more.length ? `; ${more.join(", ")}` : ""}. Nothing has been sent.${signIn ? " A source could not be read because its sign-in expired: sign in to that connector again." : ""} [Open the brief](/?view=brief&date=${date})`,
      summary: `Daily brief for ${date}: read ${messages.length} message(s) through ${cfg.server}/${cfg.tool}; ${needs} need action, ${items.length - needs} FYI.`,
    };
  }

  /** brief.file for a date, read under the same rules as a daily note. */
  function readBriefFile(date: string): { ok: true; file: string; markdown: string } | { ok: false; status: number; reason: string; error: string } {
    const template = deps.config.brief?.file;
    if (!template) return { ok: false, status: 404, reason: "no-brief", error: "no brief for that date" };
    const r = resolveBriefFile(template, date, deps.config);
    if ("error" in r) return { ok: false, status: 403, reason: "outside", error: r.error };
    let st: fs.Stats;
    try {
      st = fs.statSync(r.file);
    } catch {
      return { ok: false, status: 404, reason: "no-brief", error: `no brief note for ${date}` };
    }
    if (!st.isFile()) return { ok: false, status: 404, reason: "no-brief", error: `no brief note for ${date}` };
    if (st.size > MAX_NOTE_BYTES) return { ok: false, status: 413, reason: "too-large", error: "the brief note is larger than 1 MiB" };
    return { ok: true, file: r.file, markdown: fs.readFileSync(r.file, "utf8") };
  }

  /** Wait for the human on one send card, then (only on approve) call the send tool once. */
  async function awaitSend(p: BriefPendingSend, textArg: string, channel: string): Promise<void> {
    const timer = setTimeout(() => {
      deps.approvals.resolve(p.approvalId, { id: p.approvalId, decision: "deny", auto: true, reason: "the send card expired unanswered" });
    }, SEND_TTL_MS);
    timer.unref?.();
    let decision: ApprovalDecision;
    try {
      decision = await deps.approvals.wait(p.approvalId);
    } finally {
      clearTimeout(timer);
    }
    try {
      // Review MAJOR 4: fail closed — only an exact approve / approve-session sends.
      if (decision.decision !== "approve" && decision.decision !== "approve-session") {
        log(`[brief] send ${p.approvalId} not approved${decision.auto ? ` (${decision.reason ?? "auto"})` : " by the user"}`);
        return;
      }
      // The approver may edit the TEXT only; the channel stays as configured.
      const edited = decision.editedArgs?.[textArg];
      const args = { ...p.toolCall.args, ...(typeof edited === "string" && edited.trim() !== "" ? { [textArg]: edited.slice(0, SEND_TEXT_MAX) } : {}) };
      const rec = store.get(p.date);
      const item = rec?.items.find((i) => i.id === p.itemId);
      if (!item || item.sent?.ok) {
        log(`[brief] send ${p.approvalId} skipped: the draft is gone or already sent`);
        return;
      }
      const tool = deps.registry.get(p.toolCall.name);
      if (!tool) {
        store.markSent(p.date, p.itemId, { at: Date.now(), ok: false, channel, detail: "the send tool is no longer connected" });
        return;
      }
      let ok = false;
      let detail = "";
      try {
        const out = await withTimeout(tool.run(args, deps.toolCtx), READ_TIMEOUT_MS, "the send");
        ok = !out.isError;
        detail = redact(out.result).slice(0, 500);
      } catch (err) {
        detail = redact((err as Error).message).slice(0, 500);
      }
      store.markSent(p.date, p.itemId, { at: Date.now(), ok, channel, detail });
      log(`[brief] send ${p.approvalId} approved by the user: ${ok ? "sent" : "failed"}`);
    } finally {
      pending.delete(p.approvalId);
      nudge("send");
    }
  }

  function registerApiRoutes(api: Router): void {
    api.get("/brief", (req, res) => {
      const q = req.query["date"];
      if (q !== undefined && (typeof q !== "string" || !isIsoDate(q))) {
        res.status(400).json({ ok: false, reason: "bad-date", error: "date must be YYYY-MM-DD" });
        return;
      }
      const slack = deps.config.brief?.slack;
      const send = slack ? { enabled: true, channel: slack.channel } : { enabled: false };
      const record = q ? store.get(q) : store.latest();
      if (record) {
        res.json({ ok: true, source: "run", date: record.date, markdown: record.markdown, record, send });
        return;
      }
      const date = q ?? todayInZone(now(), deps.config.timezone);
      const file = readBriefFile(date);
      if (file.ok) {
        res.json({ ok: true, source: "file", date, markdown: file.markdown, file: path.basename(file.file), send });
        return;
      }
      res.status(file.status).json({ ok: false, reason: file.reason, error: file.error, date, configured: Boolean(deps.config.brief?.mail), send });
    });

    api.get("/brief/dates", (_req, res) => res.json({ dates: store.dates() }));

    /* ---------------- Daily brief: the tracked list, profile, summary ---------------- */

    const today = (): string => todayInZone(now(), deps.config.timezone);
    const listView = (): BriefListView => {
      const t = digestTarget();
      const hold = holds.get(today());
      return {
        ...tracker.view(today(), now().getTime()),
        ...(hold ? { hold } : {}),
        digest: { enabled: Boolean(deps.config.brief?.digest?.enabled), ready: t.ok, ...(t.ok ? {} : { problem: t.problem }) },
      };
    };

    api.get("/brief/list", (_req, res) => res.json(listView()));

    // Before /brief/list/:id so "undo" is not read as an item id.
    api.post("/brief/list/undo", (_req, res) => {
      const restored = tracker.undo();
      if (!restored) {
        res.status(409).json({ error: "nothing to undo" });
        return;
      }
      nudge("updated");
      res.json({ ok: true, item: restored, list: listView() });
    });

    api.post("/brief/list/:id", (req, res) => {
      const id = req.params.id;
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        res.status(400).json({ error: "bad item id" });
        return;
      }
      const a = parseAction(req.body);
      if ("error" in a) {
        res.status(400).json({ error: a.error });
        return;
      }
      try {
        tracker.act(id, a, today(), now().getTime());
      } catch (err) {
        if (err instanceof TrackerError) {
          res.status(err.status).json({ error: err.message });
          return;
        }
        throw err;
      }
      nudge("updated");
      res.json({ ok: true, list: listView() });
    });

    api.put("/brief/profile", (req, res) => {
      try {
        tracker.setProfile(req.body);
      } catch (err) {
        res.status(400).json({ error: `profile: ${(err as Error).message.slice(0, 400)}` });
        return;
      }
      nudge("updated");
      res.json({ ok: true, list: listView() });
    });

    /** "Send summary now": your list as it stands, to your own DM. */
    api.post("/brief/digest", async (_req, res) => {
      if (Date.now() - lastManualDigest < 60_000) {
        res.status(429).json({ error: "a summary was sent less than a minute ago" });
        return;
      }
      const record = store.get(today()) ?? store.latest();
      if (!record) {
        res.status(404).json({ error: "no brief yet: run the Daily brief first" });
        return;
      }
      lastManualDigest = Date.now();
      const sent = await postSummary(record);
      if (record.date === today()) {
        try {
          store.put({ ...record, digest: sent });
        } catch {
          /* the post itself is what matters */
        }
      }
      nudge("updated");
      res.status(sent.ok ? 200 : 502).json(sent.ok ? { ok: true } : { ok: false, error: sent.detail });
    });

    api.get("/brief/sends", (_req, res) => res.json({ pending: [...pending.values()] }));

    api.post("/brief/send", (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const date = body["date"];
      const itemId = body["itemId"];
      const text = body["text"];
      if (typeof date !== "string" || !isIsoDate(date) || typeof itemId !== "string" || itemId.length > 64 || (text !== undefined && (typeof text !== "string" || text.length > SEND_TEXT_MAX))) {
        res.status(400).json({ error: "expected {date: YYYY-MM-DD, itemId, text?: string (max 4000)}" });
        return;
      }
      const slack = deps.config.brief?.slack;
      if (!slack) {
        res.status(400).json({ error: `no Slack target is set (${SP.dailyBrief})` });
        return;
      }
      const item = store.get(date)?.items.find((i) => i.id === itemId);
      if (!item) {
        res.status(404).json({ error: "no such draft" });
        return;
      }
      if (item.sent?.ok) {
        res.status(409).json({ error: "this draft was already sent" });
        return;
      }
      if ([...pending.values()].some((p) => p.date === date && p.itemId === itemId)) {
        res.status(409).json({ error: "a send for this draft is already waiting for approval" });
        return;
      }
      const message = (typeof text === "string" && text.trim() !== "" ? text : item.draft ?? "").trim();
      if (!message) {
        res.status(400).json({ error: "nothing to send: this message has no draft; type the reply first" });
        return;
      }
      const live = liveTool(slack.server, slack.tool);
      if ("error" in live) {
        res.status(503).json({ error: live.error });
        return;
      }
      const approvalId = crypto.randomUUID();
      const toolCall: ToolCall = { id: approvalId, name: live.name, args: { [slack.channelArg]: slack.channel, [slack.textArg]: message } };
      // The denylist still applies (it would block before a human is asked).
      const denied = isDenied(toolCall);
      if (denied.denied) {
        res.status(403).json({ error: `blocked: ${denied.reason ?? "denylisted"}` });
        return;
      }
      const createdAt = Date.now();
      const p: BriefPendingSend = { approvalId, date, itemId, toolCall, createdAt, expiresAt: createdAt + SEND_TTL_MS };
      pending.set(approvalId, p);
      log(`[brief] send ${approvalId} is waiting for a human approval (${live.name})`);
      void awaitSend(p, slack.textArg, slack.channel);
      nudge("send");
      res.status(202).json({ pending: true, approvalId, toolCall, expiresAt: p.expiresAt });
    });
  }

  // The Calendar Hub reuses the self-DM post (and its target check) for its optional Slack reminder.
  return { store, tracker, holds, run, registerApiRoutes, postToSelfDm, digestTarget };
}

export type Brief = ReturnType<typeof createBrief>;
