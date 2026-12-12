/**
 * server/communications/api.ts — the read-only communications inbox.
 *
 *   GET    /communications/connectors        registered MCP servers/tools + whether each is a safe read
 *   GET|PUT /communications/sources          configured sources (validated on save)
 *   GET|PUT /communications/rules            local triage rules (validated; local only)
 *   GET    /communications/status            per-source state + transport notice
 *   GET    /communications/inbox?source=ID   read one source (bounded)
 *   POST   /communications/preview {source}  read + local triage; stored DRY-RUN report
 *   GET    /communications/previews          stored reports, newest first
 *   GET    /communications/drafts            local drafts
 *   POST   /communications/drafts {itemId, text}   save a LOCAL draft
 *   DELETE /communications/drafts/:id        delete a local draft
 *
 * This file deliberately has NO send route, no reply route and no route that
 * changes a rule or label anywhere. A draft is a local note. The only way a
 * draft leaves this machine is the optional outbox (outbox.ts): one saved
 * send tool, and a human approval card for every single message.
 *
 * Security decisions:
 *  - sources (communications-sources.json, written only by PUT
 *    /communications/sources) name an MCP server and ONE read tool each. The
 *    tool is checked on save (saveSources) and again at every read against the connected tool (guard.ts: write verbs
 *    refuse it whatever readOnlyHint says);
 *  - the server must be ENABLED (if managed) and connected; otherwise an
 *    explicit state (not-configured / disabled / disconnected / blocked)
 *    is returned. There is no mock or sample fallback;
 *  - args are bounded, output size-capped, 30 s timeout, one read per source
 *    at a time (429) and a short minimum gap between reads;
 *  - the read tool's error text is redacted and capped;
 *  - Slack/Teams content is untrusted data. The Slack/Teams transport is not
 *    an execution sandbox (TRANSPORT_NOTICE).
 */
import crypto from "node:crypto";
import type { Request, Response, Router } from "express";
import {
  TRANSPORT_NOTICE,
  type CommDraft,
  type CommInbox,
  type CommItem,
  type CommSource,
  type CommSourceStatus,
  type CommStatus,
  CommSourceSchema,
  CommunicationsConfigSchema,
  type TriagePreview,
  type TriageRule,
} from "../../shared/communications.js";
import type { ToolCall } from "../../shared/types.js";
import { isDenied } from "../approval/denylist.js";
import type { ServerState } from "../brief/api.js";
import { singleLine } from "../brief/mail.js";
import { redactString, secretList, type SecretSource } from "../redact.js";
import type { ToolContext, ToolRegistry } from "../tools/registry.js";
import { commArgsProblem, commLimitArgProblem, commToolProblem } from "./guard.js";
import { parseCommReply } from "./parse.js";
import { JsonListStore, StoreCorruptError } from "./store.js";
import { RuleFileSchema, triageAll } from "./triage.js";
import { SETTINGS_PATHS as SP } from "../../shared/settings-paths.js";

const READ_TIMEOUT_MS = 30_000;
const MIN_GAP_MS = 2_000;
const DRAFT_MAX = 4000;
const MAX_PREVIEWS = 20;
const MAX_DRAFTS = 100;
const ID16 = /^[a-f0-9]{16}$/;
const SOURCE_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_REMEMBERED = 1000;

export const DATA_NOTE =
  "Reading calls only the one tool you configured on that MCP server, sending it your fixed filter arguments. That server may be a remote service, so its provider sees the request; its reply is shown here. " +
  "Nothing here is sent to a model, and reading never sends, replies to or changes anything in any account. A draft is sent only if you set a send tool and approve that message yourself.";

export interface CreateCommunicationsDeps {
  registry: ToolRegistry;
  serverState: (id: string) => ServerState;
  toolCtx: ToolContext;
  secrets: SecretSource;
  files: { sources: string; rules: string; previews: string; drafts: string };
  log?: (msg: string) => void;
  now?: () => number;
}

const isSource = (v: unknown): v is CommSource => CommSourceSchema.safeParse(v).success;
const isRule = (v: unknown): v is TriageRule & { id: string } => RuleFileSchema.safeParse({ rules: [v] }).success;
const isPreview = (v: unknown): v is TriagePreview => typeof v === "object" && v !== null && ID16.test((v as { id?: string }).id ?? "") && (v as { dryRun?: unknown }).dryRun === true;
const isSent = (s: unknown): boolean => s === undefined || (typeof s === "object" && s !== null && typeof (s as { at?: unknown }).at === "number" && typeof (s as { ok?: unknown }).ok === "boolean" && typeof (s as { to?: unknown }).to === "string" && typeof (s as { detail?: unknown }).detail === "string");
const isDraft = (v: unknown): v is CommDraft => typeof v === "object" && v !== null && ID16.test((v as { id?: string }).id ?? "") && (v as { status?: unknown }).status === "local" && isSent((v as { sent?: unknown }).sent);

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${what} timed out after ${ms / 1000} s`)), ms); timer.unref?.(); })]).finally(() => timer && clearTimeout(timer));
}

type ReadResult = { ok: true; inbox: CommInbox } | { ok: false; status: number; reason: string; error: string };

export function createCommunications(deps: CreateCommunicationsDeps) {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const now = deps.now ?? (() => Date.now());
  const sourceStore = new JsonListStore<CommSource>(deps.files.sources, "sources", 6, isSource);
  const ruleStore = new JsonListStore<TriageRule>(deps.files.rules, "rules", 50, isRule);
  const previews = new JsonListStore<TriagePreview>(deps.files.previews, "previews", MAX_PREVIEWS, isPreview);
  const drafts = new JsonListStore<CommDraft>(deps.files.drafts, "drafts", MAX_DRAFTS, isDraft);
  const remembered = new Map<string, CommItem>();
  const inflight = new Set<string>();
  const lastRead = new Map<string, number>();
  const redact = (s: string): string => redactString(s, { secrets: secretList(deps.secrets) });

  const sources = (): CommSource[] => sourceStore.all();

  function statusOf(s: CommSource): CommSourceStatus {
    const base = { id: s.id, kind: s.kind, label: s.label, server: s.server, tool: s.tool };
    const toolName = `mcp__${s.server}__${s.tool}`;
    const tool = deps.registry.get(toolName);
    const st = deps.serverState(s.server);
    const argP = commArgsProblem(s.args) ?? commLimitArgProblem(s.limitArg);
    if (argP) return { ...base, state: "blocked", problem: argP };
    if (st.managed && !st.enabled) return { ...base, state: "disabled", problem: `the MCP server "${s.server}" is not enabled (${SP.apps})` };
    if (!st.connected || !tool) return { ...base, state: "disconnected", problem: `the MCP server "${s.server}" is not connected or has no tool "${s.tool}"` };
    const p = commToolProblem(s.tool, tool.annotations?.readOnlyHint);
    if (p) return { ...base, state: "blocked", problem: p };
    return { ...base, state: "ready", problem: "" };
  }

  function status(): CommStatus {
    try {
      const list = sources();
      return { configured: list.length > 0, sources: list.map(statusOf), transportNotice: TRANSPORT_NOTICE, dataNote: DATA_NOTE };
    } catch (err) {
      if (!(err instanceof StoreCorruptError)) throw err;
      return { configured: false, sources: [], transportNotice: TRANSPORT_NOTICE, dataNote: DATA_NOTE, storeError: err.message };
    }
  }

  async function read(sourceId: string | undefined): Promise<ReadResult> {
    let list: CommSource[];
    try {
      list = sources();
    } catch (err) {
      if (!(err instanceof StoreCorruptError)) throw err;
      return { ok: false, status: 500, reason: "store-corrupt", error: err.message };
    }
    if (list.length === 0) return { ok: false, status: 404, reason: "not-configured", error: "no communications source is configured (Inbox → Set up sources)" };
    const s = sourceId ? list.find((x) => x.id === sourceId) : list.length === 1 ? list[0] : undefined;
    if (!s) return { ok: false, status: sourceId ? 404 : 400, reason: sourceId ? "unknown-source" : "source-required", error: sourceId ? `no source "${sourceId}"` : "choose a source" };
    const st = statusOf(s);
    if (st.state !== "ready") {
      const code = st.state === "blocked" ? 400 : 503;
      return { ok: false, status: code, reason: st.state, error: st.problem };
    }
    if (inflight.has(s.id)) return { ok: false, status: 429, reason: "busy", error: "a read of this source is already running" };
    const gap = now() - (lastRead.get(s.id) ?? 0);
    if (gap < MIN_GAP_MS) return { ok: false, status: 429, reason: "too-soon", error: "this source was read a moment ago; wait a few seconds" };
    const toolName = `mcp__${s.server}__${s.tool}`;
    const tool = deps.registry.get(toolName)!;
    const args: Record<string, unknown> = { ...s.args, ...(s.limitArg ? { [s.limitArg]: s.maxItems } : {}) };
    const call: ToolCall = { id: crypto.randomUUID(), name: toolName, args };
    const denied = isDenied(call);
    if (denied.denied) return { ok: false, status: 403, reason: "blocked", error: `blocked: ${denied.reason ?? "denylisted"}` };
    inflight.add(s.id);
    lastRead.set(s.id, now());
    // The source stays "busy" until the tool call ACTUALLY settles, not merely
    // until our timeout fires: a hung tool cannot be re-entered by repeated
    // reads. On timeout we signal ToolContext.signal, but an MCP transport may
    // ignore it: the call may still finish remotely and we do not claim it was stopped.
    const ac = new AbortController();
    const running = Promise.resolve().then(() => tool.run(args, { ...deps.toolCtx, signal: ac.signal }));
    const release = (): void => void inflight.delete(s.id);
    running.then(release, release);
    let raw: string;
    try {
      const out = await withTimeout(running, READ_TIMEOUT_MS, "the read").catch((err: Error) => {
        ac.abort();
        throw new Error(`${err.message}; the tool may still be running on its server (the abort signal is a request, not a guarantee) and this source stays busy until it finishes`);
      });
      if (out.isError) return { ok: false, status: 502, reason: "failed", error: `the tool failed: ${redact(singleLine(out.result, 300))}` };
      raw = out.result;
    } catch (err) {
      return { ok: false, status: 502, reason: "failed", error: `the tool failed: ${redact(singleLine((err as Error).message, 300))}` };
    }
    const parsed = parseCommReply(raw, s);
    if ("error" in parsed) return { ok: false, status: 502, reason: "failed", error: parsed.error };
    const items = parsed.items.map((i) => ({ ...i, subject: redact(i.subject), preview: redact(i.preview) }));
    for (const i of items) {
      remembered.delete(i.id);
      remembered.set(i.id, i);
    }
    while (remembered.size > MAX_REMEMBERED) remembered.delete(remembered.keys().next().value!);
    log(`[communications] read ${items.length} item(s) from ${s.id} through ${s.server}/${s.tool}`);
    return {
      ok: true,
      inbox: {
        source: { id: s.id, kind: s.kind, label: s.label, server: s.server, tool: s.tool },
        items,
        dropped: parsed.dropped,
        truncated: parsed.truncated,
        fetchedAt: now(),
        ...(s.kind !== "email" ? { transportNotice: TRANSPORT_NOTICE } : {}),
      },
    };
  }

  async function preview(sourceId: string | undefined): Promise<{ ok: true; preview: TriagePreview } | Extract<ReadResult, { ok: false }>> {
    const r = await read(sourceId);
    if (!r.ok) return r;
    let rules: TriageRule[];
    try {
      rules = ruleStore.all();
    } catch (err) {
      if (!(err instanceof StoreCorruptError)) throw err;
      return { ok: false, status: 500, reason: "store-corrupt", error: err.message };
    }
    const rf = { rules, problems: [] as string[] };
    const { results, counts } = triageAll(r.inbox.items, rf.rules);
    const p: TriagePreview = {
      id: crypto.randomBytes(8).toString("hex"),
      dryRun: true,
      sourceId: r.inbox.source.id,
      sourceLabel: r.inbox.source.label,
      createdAt: now(),
      rulesSource: rf.rules.length ? "built-in+file" : "built-in",
      ruleProblems: rf.problems,
      items: r.inbox.items,
      results,
      counts,
    };
    try {
      previews.put(p);
    } catch (err) {
      log(`[communications] could not save the preview: ${(err as Error).message}`);
      return { ok: false, status: 500, reason: "not-saved", error: "the triage preview was computed but could not be saved, so it is not shown as a stored report" };
    }
    return { ok: true, preview: p };
  }

  function saveDraft(itemId: unknown, text: unknown): { ok: true; draft: CommDraft } | { ok: false; status: number; error: string } {
    if (typeof itemId !== "string" || !ID16.test(itemId)) return { ok: false, status: 400, error: "expected {itemId} from an inbox read" };
    if (typeof text !== "string" || !text.trim()) return { ok: false, status: 400, error: "text is required" };
    if (text.length > DRAFT_MAX) return { ok: false, status: 400, error: `a draft is at most ${DRAFT_MAX} characters` };
    const item = remembered.get(itemId);
    if (!item) return { ok: false, status: 404, error: "no such message in the reads so far; read the source first" };
    const d: CommDraft = {
      id: crypto.randomBytes(8).toString("hex"),
      itemId,
      sourceId: item.sourceId,
      sourceLabel: item.sourceLabel,
      subject: item.subject,
      text: redact(text.trim()),
      createdAt: now(),
      status: "local",
    };
    drafts.put(d);
    return { ok: true, draft: d };
  }

  /** Connected MCP tools grouped by server, each with whether the inbox may call it. */
  function connectors(): { servers: { id: string; enabled: boolean; connected: boolean; tools: { name: string; readable: boolean; problem: string }[] }[] } {
    const by = new Map<string, { name: string; readable: boolean; problem: string }[]>();
    for (const t of deps.registry.list()) {
      if (!t.name.startsWith("mcp__")) continue;
      const rest = t.name.slice(5);
      const cut = rest.indexOf("__");
      if (cut <= 0) continue;
      const server = rest.slice(0, cut);
      const tool = rest.slice(cut + 2);
      const problem = commToolProblem(tool, t.annotations?.readOnlyHint) ?? "";
      (by.get(server) ?? by.set(server, []).get(server)!).push({ name: tool, readable: problem === "", problem });
    }
    return {
      servers: [...by.entries()].map(([id, tools]) => {
        const st = deps.serverState(id);
        return { id, enabled: !st.managed || st.enabled, connected: st.connected, tools: tools.slice(0, 200) };
      }),
    };
  }

  /** Validate and save sources. Every tool must pass the read guard; unknown servers are refused. */
  function saveSources(body: unknown): { ok: true; sources: CommSource[] } | { ok: false; error: string } {
    const parsed = CommunicationsConfigSchema.safeParse({ sources: (body as { sources?: unknown } | undefined)?.sources });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0] ? `${parsed.error.issues[0].path.join(".")}: ${parsed.error.issues[0].message}` : "invalid sources" };
    const known = new Map(connectors().servers.map((s) => [s.id, s]));
    for (const s of parsed.data.sources) {
      if (!known.has(s.server) && !deps.serverState(s.server).managed) return { ok: false, error: `source "${s.id}": no MCP server "${s.server}" is registered` };
      const hint = deps.registry.get(`mcp__${s.server}__${s.tool}`)?.annotations?.readOnlyHint;
      const p = commToolProblem(s.tool, hint) ?? commArgsProblem(s.args) ?? commLimitArgProblem(s.limitArg);
      if (p) return { ok: false, error: `source "${s.id}": ${p}` };
    }
    sourceStore.replace(parsed.data.sources);
    return { ok: true, sources: parsed.data.sources };
  }

  function saveRules(body: unknown): { ok: true; rules: TriageRule[] } | { ok: false; error: string } {
    const parsed = RuleFileSchema.safeParse({ rules: (body as { rules?: unknown } | undefined)?.rules });
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0] ? `${parsed.error.issues[0].path.join(".")}: ${parsed.error.issues[0].message}` : "invalid rules" };
    if (new Set(parsed.data.rules.map((r) => r.id)).size !== parsed.data.rules.length) return { ok: false, error: "rule ids must be unique" };
    ruleStore.replace(parsed.data.rules as TriageRule[]);
    return { ok: true, rules: parsed.data.rules as TriageRule[] };
  }

  type Handler = (req: Request, res: Response) => unknown;
  /** A corrupt store is an explicit 500 naming the file; its bytes are never overwritten. */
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
    const api = {
      get: (p: string, h: Handler) => router.get(p, guarded(h)),
      post: (p: string, h: Handler) => router.post(p, guarded(h)),
      put: (p: string, h: Handler) => router.put(p, guarded(h)),
      delete: (p: string, h: Handler) => router.delete(p, guarded(h)),
    };
    api.get("/communications/connectors", (_req, res) => void res.json(connectors()));
    api.get("/communications/sources", (_req, res) => void res.json({ sources: sources() }));
    api.put("/communications/sources", (req, res) => {
      const r = saveSources(req.body);
      if (!r.ok) return void res.status(400).json({ error: r.error });
      res.json({ sources: r.sources });
    });
    api.get("/communications/rules", (_req, res) => void res.json({ rules: ruleStore.all() }));
    api.put("/communications/rules", (req, res) => {
      const r = saveRules(req.body);
      if (!r.ok) return void res.status(400).json({ error: r.error });
      res.json({ rules: r.rules });
    });
    api.get("/communications/status", (_req, res) => void res.json(status()));
    api.get("/communications/inbox", async (req, res) => {
      const q = req.query["source"];
      if (q !== undefined && (typeof q !== "string" || !SOURCE_ID.test(q))) return void res.status(400).json({ error: "bad source" });
      const r = await read(q);
      if (!r.ok) return void res.status(r.status).json({ error: r.error, reason: r.reason });
      res.json(r.inbox);
    });
    api.post("/communications/preview", async (req, res) => {
      const s = (req.body as { source?: unknown } | undefined)?.source;
      if (s !== undefined && (typeof s !== "string" || !SOURCE_ID.test(s))) return void res.status(400).json({ error: "bad source" });
      const r = await preview(s);
      if (!r.ok) return void res.status(r.status).json({ error: r.error, reason: r.reason });
      res.json({ preview: r.preview });
    });
    api.get("/communications/previews", (_req, res) => void res.json({ previews: previews.all() }));
    api.get("/communications/drafts", (_req, res) => void res.json({ drafts: drafts.all() }));
    api.post("/communications/drafts", (req, res) => {
      const b = (req.body ?? {}) as { itemId?: unknown; text?: unknown };
      const r = saveDraft(b.itemId, b.text);
      if (!r.ok) return void res.status(r.status).json({ error: r.error });
      res.json({ draft: r.draft });
    });
    api.delete("/communications/drafts/:id", (req, res) => {
      const id: unknown = req.params["id"];
      if (typeof id !== "string" || !ID16.test(id)) return void res.status(400).json({ error: "bad id" });
      if (!drafts.remove(id)) return void res.status(404).json({ error: "no such draft" });
      res.json({ ok: true });
    });
  }

  return { status, read, preview, saveDraft, saveSources, saveRules, connectors, drafts, previews, registerApiRoutes };
}
