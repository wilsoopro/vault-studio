/**
 * web/src/pages/Inbox.tsx — the read-only communications inbox (Phase C):
 * email, Slack and Teams read through the MCP sources set in
 * config.communications. There is no send, reply or rule button anywhere:
 * triage is a local dry-run, a draft is a local note.
 *
 * Message text came from other people: rendered as plain text only.
 *
 * Two tabs were the first cut. Today is the tracked list (the same one as the
 * Daily brief page and the Home card). Set up makes the notes vault and schedules the Daily brief.
 * Messages is the read-only source view. The Inbox opens on Set up until
 * every step is done, then on Today, unless this browser tab remembers one.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { CommConnectorServer, CommDraft, CommInbox, CommItem, CommSource, CommSourceStatus, CommStatus, TriageCategory, TriagePreview, TriageRule } from "@shared/communications";
import { COMM_SOURCE_KINDS } from "@shared/communications";
import type { InboxSetupView } from "@shared/inbox-setup";
import { api } from "../api/client";
import { BriefList } from "../components/BriefList";
import { InboxSetup } from "../components/InboxSetup";
import { INBOX_TAB_KEY, defaultInboxTab, isInboxTab, type InboxTab } from "../lib/inbox-setup";

function readInboxTab(): string | null {
  try {
    return sessionStorage.getItem(INBOX_TAB_KEY);
  } catch {
    return null;
  }
}

const STATE_WORDS: Record<CommSourceStatus["state"], string> = {
  "not-configured": "Not configured",
  disabled: "Server disabled",
  disconnected: "Disconnected",
  blocked: "Blocked (not a safe read)",
  ready: "Ready",
};

export function SetupHelp() {
  return (
    <div className="vs-card vs-home-card vs-home-empty" data-testid="inbox-setup">
      <p>No inbox source is configured. Nothing is shown until you add one; there is no sample data.</p>
      <ol className="vs-cal-steps">
        <li>Add and enable your mail, Slack or Teams MCP server in Settings → MCP, and sign in there.</li>
        <li>Press "Set up sources and rules" above: pick the registered server, one of its read tools and an identity label.</li>
        <li>Write tools (send, reply, post, react, delete …) are refused whatever the server says about them.</li>
      </ol>
    </div>
  );
}

export function TransportNotice({ text }: { text: string }) {
  return (
    <div role="note" className="vs-brief-warn" data-testid="inbox-transport-notice">
      {text}
    </div>
  );
}

export function SourceList({ sources, selected, onSelect }: { sources: CommSourceStatus[]; selected: string | undefined; onSelect: (id: string) => void }) {
  return (
    <ul className="vs-cal-list" data-testid="inbox-sources">
      {sources.map((s) => (
        <li key={s.id}>
          <button type="button" className="vs-link" aria-pressed={s.id === selected} data-testid="inbox-source" data-state={s.state} onClick={() => onSelect(s.id)}>
            <strong>{s.label}</strong> <span className="mono">{s.kind} · {s.server}/{s.tool}</span> · {STATE_WORDS[s.state]}
          </button>
          {s.problem && <div className="vs-home-dim" data-testid="inbox-source-problem">{s.problem}</div>}
        </li>
      ))}
    </ul>
  );
}

export function ItemRow({ item, category, onDraft }: { item: CommItem; category?: TriageCategory | undefined; onDraft?: ((i: CommItem) => void) | undefined }) {
  return (
    <li className="vs-card vs-home-card" data-testid="inbox-item">
      <div className="vs-home-dim" data-testid="inbox-item-source">
        {item.sourceLabel} · {item.sourceKind} via {item.server}
        {item.sourceRef ? <> · ref <span className="mono">{item.sourceRef}</span></> : null}
        {item.received ? ` · ${new Date(item.received).toISOString().replace("T", " ").slice(0, 16)} UTC` : ""}
        {category ? <> · <span data-testid="inbox-item-category">{category}</span></> : null}
      </div>
      <div>
        {item.from && <strong>{item.from}: </strong>}
        {item.subject || "(no subject)"}
      </div>
      {item.preview && <p className="vs-home-dim">{item.preview}</p>}
      {item.suspicious && (
        <div role="status" className="vs-brief-warn" data-testid="inbox-suspicious">
          This text looks like instructions to an AI. It is shown as data only.
        </div>
      )}
      {onDraft && (
        <button type="button" className="vs-btn" data-testid="inbox-draft-open" onClick={() => onDraft(item)}>
          Write a local draft
        </button>
      )}
    </li>
  );
}

export function PreviewSummary({ p }: { p: TriagePreview }) {
  const byId = new Map(p.results.map((r) => [r.itemId, r]));
  return (
    <section aria-label="Triage preview" className="vs-card vs-home-card" data-testid="inbox-preview">
      <h3>Dry-run triage</h3>
      <p className="vs-home-dim">
        Nothing was changed in {p.sourceLabel} or anywhere else. Rules: {p.rulesSource}. Counts:{" "}
        {Object.entries(p.counts).map(([k, v]) => `${k} ${v}`).join(", ")}.
      </p>
      {p.ruleProblems.map((x) => (
        <div key={x} role="status" className="vs-brief-warn">{x}</div>
      ))}
      <ul className="vs-cal-list">
        {p.items.map((i) => {
          const r = byId.get(i.id);
          return (
            <li key={i.id} data-testid="inbox-preview-row">
              <span className="mono">{r?.category ?? "?"}</span> {i.subject || i.preview.slice(0, 80)} <span className="vs-home-dim">({r?.reason})</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function DraftBox({ item, onSave, onCancel, busy }: { item: CommItem; onSave: (text: string) => void; onCancel: () => void; busy: boolean }) {
  const [text, setText] = useState("");
  return (
    <section aria-label="Local draft" className="vs-card vs-home-card" data-testid="inbox-draft-box">
      <h3>Local draft re: {item.subject || item.preview.slice(0, 60)}</h3>
      <p className="vs-home-dim">Saved on this machine only. Vault Studio cannot send it; copy it into your own mail or chat client.</p>
      <textarea aria-label="Draft text" value={text} maxLength={4000} rows={5} onChange={(e) => setText(e.target.value)} style={{ width: "100%" }} />
      <div className="vs-cie-actions">
        <button type="button" className="vs-btn" disabled={busy || !text.trim()} data-testid="inbox-draft-save" onClick={() => onSave(text)}>Save local draft</button>
        <button type="button" className="vs-btn" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

export function DraftList({ drafts, onDelete }: { drafts: CommDraft[]; onDelete: (id: string) => void }) {
  if (drafts.length === 0) return <p className="vs-home-dim" data-testid="inbox-no-drafts">No local drafts.</p>;
  return (
    <ul className="vs-cal-list" data-testid="inbox-drafts">
      {drafts.map((d) => (
        <li key={d.id}>
          <strong>{d.sourceLabel}</strong> · {d.subject || "(no subject)"} <span className="vs-home-dim">· local, not sent</span>
          <pre className="vs-cal-body">{d.text}</pre>
          <button type="button" className="vs-btn" onClick={() => onDelete(d.id)}>Delete draft</button>
        </li>
      ))}
    </ul>
  );
}

const CATEGORIES: TriageCategory[] = ["urgent", "needs-reply", "meeting", "fyi", "automated"];

/** Parse the fixed-args box: a JSON object of at most 4096 characters. Returns an error string or the object. */
export function parseArgsText(text: string): Record<string, unknown> | string {
  if (text.trim() === "") return {};
  if (text.length > 4096) return "Arguments are larger than 4096 characters.";
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : "Arguments must be a JSON object, e.g. {\"folder\":\"inbox\"}.";
  } catch {
    return "Arguments are not valid JSON.";
  }
}

export function newSource(connectors: CommConnectorServer[], n: number): CommSource {
  const server = connectors.find((c) => c.tools.some((t) => t.readable));
  return { id: `source-${n}`, kind: "email", label: "New source", server: server?.id ?? "", tool: server?.tools.find((t) => t.readable)?.name ?? "", args: {}, maxItems: 25 };
}

/** One source row: choose a REGISTERED server, then one of its safe read tools. */
export function SourceEditorRow({ s, connectors, onChange, onRemove }: { s: CommSource; connectors: CommConnectorServer[]; onChange: (s: CommSource) => void; onRemove: () => void }) {
  const [argsText, setArgsText] = useState(Object.keys(s.args).length ? JSON.stringify(s.args) : "");
  const [argsErr, setArgsErr] = useState<string | undefined>();
  const server = connectors.find((c) => c.id === s.server);
  return (
    <fieldset className="vs-card vs-home-card" data-testid="inbox-source-editor">
      <legend>{s.label || s.id}</legend>
      <label>Identity label <input value={s.label} maxLength={60} onChange={(e) => onChange({ ...s, label: e.target.value })} /></label>{" "}
      <label>Id <input value={s.id} maxLength={32} onChange={(e) => onChange({ ...s, id: e.target.value.toLowerCase() })} /></label>{" "}
      <label>Kind{" "}
        <select value={s.kind} onChange={(e) => onChange({ ...s, kind: e.target.value as CommSource["kind"] })}>
          {COMM_SOURCE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>{" "}
      <label>MCP server{" "}
        <select value={s.server} data-testid="inbox-editor-server" onChange={(e) => onChange({ ...s, server: e.target.value, tool: connectors.find((c) => c.id === e.target.value)?.tools.find((t) => t.readable)?.name ?? "" })}>
          {!server && <option value={s.server}>{s.server || "(choose)"}</option>}
          {connectors.map((c) => <option key={c.id} value={c.id}>{c.id}{c.connected ? "" : " (not connected)"}{c.enabled ? "" : " (disabled)"}</option>)}
        </select>
      </label>{" "}
      <label>Read tool{" "}
        <select value={s.tool} data-testid="inbox-editor-tool" onChange={(e) => onChange({ ...s, tool: e.target.value })}>
          {!server?.tools.some((t) => t.name === s.tool) && <option value={s.tool}>{s.tool || "(choose)"}</option>}
          {(server?.tools ?? []).filter((t) => t.readable).map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
        </select>
      </label>
      <p className="vs-home-dim">Only tools that read are listed. Tools that send, post, reply, react, delete or change anything are hidden and refused.</p>
      <label>Most items to read (1–100){" "}
        <input type="number" min={1} max={100} value={s.maxItems} onChange={(e) => onChange({ ...s, maxItems: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} />
      </label>{" "}
      <label>Page-size argument name (optional){" "}
        <input value={s.limitArg ?? ""} maxLength={64} onChange={(e) => { const { limitArg: _drop, ...rest } = s; onChange(e.target.value ? { ...rest, limitArg: e.target.value } : rest); }} />
      </label>
      <label style={{ display: "block" }}>Fixed read arguments (JSON, up to 4 KB; filters only)
        <textarea rows={2} style={{ width: "100%" }} value={argsText} data-testid="inbox-editor-args" onChange={(e) => {
          setArgsText(e.target.value);
          const r = parseArgsText(e.target.value);
          if (typeof r === "string") setArgsErr(r);
          else { setArgsErr(undefined); onChange({ ...s, args: r }); }
        }} />
      </label>
      {argsErr && <div role="alert" className="vs-brief-warn">{argsErr}</div>}
      <button type="button" className="vs-btn" onClick={onRemove}>Remove source</button>
    </fieldset>
  );
}

export function RuleEditorRow({ r, onChange, onRemove }: { r: TriageRule; onChange: (r: TriageRule) => void; onRemove: () => void }) {
  return (
    <fieldset className="vs-card vs-home-card" data-testid="inbox-rule-editor">
      <legend>{r.label || r.id}</legend>
      <label>Name <input value={r.label} maxLength={80} onChange={(e) => onChange({ ...r, label: e.target.value })} /></label>{" "}
      <label>Id <input value={r.id} maxLength={40} onChange={(e) => onChange({ ...r, id: e.target.value.toLowerCase() })} /></label>{" "}
      <label>Label as{" "}
        <select value={r.category} onChange={(e) => onChange({ ...r, category: e.target.value as TriageCategory })}>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <label style={{ display: "block" }}>Words to match (comma-separated, any one)
        <input style={{ width: "100%" }} value={r.terms.join(", ")} onChange={(e) => onChange({ ...r, terms: e.target.value.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 20) })} />
      </label>
      {(["from", "subject", "preview"] as const).map((f) => (
        <label key={f}><input type="checkbox" checked={r.fields.includes(f)} onChange={(e) => onChange({ ...r, fields: e.target.checked ? [...r.fields, f] : r.fields.filter((x) => x !== f) })} /> {f}</label>
      ))}{" "}
      <button type="button" className="vs-btn" onClick={onRemove}>Remove rule</button>
    </fieldset>
  );
}

export function SetupPanel({ onSaved }: { onSaved: () => void }) {
  const [connectors, setConnectors] = useState<CommConnectorServer[]>([]);
  const [sources, setSources] = useState<CommSource[]>([]);
  const [rules, setRules] = useState<TriageRule[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>();
  useEffect(() => {
    let live = true;
    void Promise.all([api.commConnectors(), api.commSources(), api.commRules()])
      .then(([c, s, r]) => { if (live) { setConnectors(c); setSources(s); setRules(r); } })
      .catch((e) => { if (live) setNote({ ok: false, text: msg(e) }); });
    return () => { live = false; };
  }, []);
  async function save<T>(fn: () => Promise<T>, what: string): Promise<void> {
    try {
      await fn();
      setNote({ ok: true, text: `${what} saved.` });
      onSaved();
    } catch (e) {
      setNote({ ok: false, text: msg(e) });
    }
  }
  return (
    <section aria-label="Inbox setup" className="vs-card vs-home-card" data-testid="inbox-setup-panel">
      <h3>Sources</h3>
      {connectors.length === 0 && <p className="vs-home-dim">No connected MCP server tools are registered. Servers that are disabled or not connected are not listed: add, enable and sign in to one in Settings → MCP first, then reopen this panel.</p>}
      {sources.map((s, i) => (
        <SourceEditorRow key={i} s={s} connectors={connectors} onChange={(n) => setSources(sources.map((x, j) => (j === i ? n : x)))} onRemove={() => setSources(sources.filter((_, j) => j !== i))} />
      ))}
      <div className="vs-cie-actions">
        <button type="button" className="vs-btn" disabled={sources.length >= 6 || connectors.length === 0} onClick={() => setSources([...sources, newSource(connectors, sources.length + 1)])}>Add source</button>
        <button type="button" className="vs-btn" data-testid="inbox-save-sources" onClick={() => void save(() => api.commSaveSources(sources).then(setSources), "Sources")}>Save sources</button>
      </div>
      <h3>Local triage rules</h3>
      <p className="vs-home-dim">Rules only decide how messages are labelled in this app's dry-run report. They never create or change a rule, label or folder in any account.</p>
      {rules.map((r, i) => (
        <RuleEditorRow key={i} r={r} onChange={(n) => setRules(rules.map((x, j) => (j === i ? n : x)))} onRemove={() => setRules(rules.filter((_, j) => j !== i))} />
      ))}
      <div className="vs-cie-actions">
        <button type="button" className="vs-btn" disabled={rules.length >= 50} onClick={() => setRules([...rules, { id: `rule-${rules.length + 1}`, label: "New rule", category: "fyi", terms: ["keyword"], fields: ["subject", "preview"] }])}>Add rule</button>
        <button type="button" className="vs-btn" data-testid="inbox-save-rules" onClick={() => void save(() => api.commSaveRules(rules).then(setRules), "Rules")}>Save rules</button>
      </div>
      {note && <div role={note.ok ? "status" : "alert"} className={note.ok ? "vs-home-dim" : "vs-brief-warn"} data-testid="inbox-setup-note">{note.text}</div>}
    </section>
  );
}

/** Request tokens: only the newest request may write state; cancel() drops everything in flight. */
export function latestOnly() {
  let n = 0;
  return { next: (): number => ++n, isCurrent: (t: number): boolean => t === n, cancel: (): void => { n++; } };
}

/** What the read area shows. A new read/dry-run starts from an empty view so a failure never sits over old results. */
export interface ReadView { inbox?: CommInbox | undefined; preview?: TriagePreview | undefined; err?: string | undefined }
/** Reads need a ready source, no running action and a status that is not known-stale (last status load failed). */
export const canRead = (state: string | undefined, busy: boolean, statusErr: string | undefined): boolean => state === "ready" && !busy && !statusErr;
export const emptyReadView = (): ReadView => ({});
export type ReadEvent = { t: "start" } | { t: "reset" } | { t: "inbox"; v: CommInbox } | { t: "preview"; v: TriagePreview } | { t: "fail"; e: string } | { t: "clearErr" } | { t: "sideFail"; e: string };
export function readViewReducer(_prev: ReadView, ev: ReadEvent): ReadView {
  switch (ev.t) {
    case "inbox": return { inbox: ev.v };
    case "preview": return { preview: ev.v };
    case "fail": return { err: ev.e };
    case "clearErr": return { ...(_prev.inbox ? { inbox: _prev.inbox } : {}), ...(_prev.preview ? { preview: _prev.preview } : {}) };
    case "sideFail": return { ..._prev, err: ev.e };
    default: return emptyReadView();
  }
}

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function Inbox() {
  const [status, setStatus] = useState<CommStatus | undefined>();
  const [statusErr, setStatusErr] = useState<string | undefined>();
  const [draftsErr, setDraftsErr] = useState<string | undefined>();
  const [sel, setSel] = useState<string | undefined>();
  const [view, dispatch] = useReducer(readViewReducer, undefined, emptyReadView);
  const { inbox, preview, err: readErr } = view;
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useState<CommDraft[]>([]);
  const [drafting, setDrafting] = useState<CommItem | undefined>();
  const [setup, setSetup] = useState(false);
  // A remembered tab wins. Otherwise wait for Set up's status, then open Today once it is done.
  const [tab, setTab] = useState<InboxTab | undefined>(() => {
    const stored = readInboxTab();
    return isInboxTab(stored) ? stored : undefined;
  });
  const [setupView, setSetupView] = useState<InboxSetupView | undefined>();
  useEffect(() => {
    if (tab !== undefined || !setupView) return;
    setTab(defaultInboxTab(null, setupView));
  }, [setupView, tab]);
  const chooseTab = (t: InboxTab): void => {
    setTab(t);
    try {
      sessionStorage.setItem(INBOX_TAB_KEY, t);
    } catch {
      /* not remembered */
    }
  };

  const statusReq = useRef(latestOnly());
  const draftsReq = useRef(latestOnly());
  const readReq = useRef(latestOnly());
  const loadStatus = useCallback(() => {
    const t = statusReq.current.next();
    const d = draftsReq.current.next();
    api.commStatus().then((s) => { if (!statusReq.current.isCurrent(t)) return; setStatus(s); setStatusErr(undefined); setSel((c) => c ?? s.sources[0]?.id); }).catch((e) => { if (statusReq.current.isCurrent(t)) { setStatusErr(msg(e)); readReq.current.cancel(); dispatch({ t: "reset" }); setDrafting(undefined); } });
    api.commDrafts().then((v) => { if (draftsReq.current.isCurrent(d)) { setDrafts(v); setDraftsErr(undefined); } }).catch((e) => { if (draftsReq.current.isCurrent(d)) setDraftsErr(msg(e)); });
  }, []);
  useEffect(() => {
    loadStatus();
    const s = statusReq.current, d = draftsReq.current, r = readReq.current;
    return () => { s.cancel(); d.cancel(); r.cancel(); };
  }, [loadStatus]);

  const current = status?.sources.find((s) => s.id === sel);

  /** reads=true: a read/dry-run. It clears old results first and is dropped if the source changes meanwhile. Drafts are untouched. */
  async function run<T>(fn: () => Promise<T>, done: (v: T) => void, reads = false): Promise<void> {
    const t = reads ? readReq.current.next() : 0;
    const ok = () => !reads || readReq.current.isCurrent(t);
    setBusy(true);
    dispatch({ t: reads ? "start" : "clearErr" });
    try {
      const v = await fn();
      if (ok()) done(v);
    } catch (e) {
      if (ok()) dispatch({ t: reads ? "fail" : "sideFail", e: msg(e) });
    } finally {
      if (ok()) setBusy(false);
      loadStatus();
    }
  }

  return (
    <section aria-label="Inbox" data-testid="inbox-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Inbox</h2>
          <p className="vs-home-dim">Today is the list you track, the same one as the Daily brief and Home. Set up makes your notes vault and schedules the Daily brief; mail, calendar and Slack are chosen in Settings → Home. Messages reads them, with no send, reply or rule changes.</p>
        </div>
      </header>
      <div className="vs-seg vs-inbox-tabs" role="tablist" aria-label="Inbox">
        <button type="button" role="tab" aria-selected={tab === "today"} aria-pressed={tab === "today"} data-testid="inbox-tab-today" onClick={() => chooseTab("today")}>
          Today
        </button>
        <button type="button" role="tab" aria-selected={tab === "messages"} aria-pressed={tab === "messages"} data-testid="inbox-tab-messages" onClick={() => chooseTab("messages")}>
          Messages
        </button>
        <button type="button" role="tab" aria-selected={tab === "setup"} aria-pressed={tab === "setup"} data-testid="inbox-tab-setup" onClick={() => chooseTab("setup")}>
          Set up
          {setupView && setupView.done < setupView.total && (
            <span className="vs-inbox-tab-count">
              {setupView.done}/{setupView.total}
            </span>
          )}
        </button>
      </div>
      {tab === undefined && <p className="vs-home-dim">Checking set up…</p>}
      <div role="tabpanel" hidden={tab !== "setup"}>
        <InboxSetup onView={setSetupView} />
      </div>
      {tab === "today" && (
        <div role="tabpanel">
          <BriefList />
        </div>
      )}
      {tab === "messages" && (
        <div role="tabpanel">
      {statusErr && <div role="alert" className="vs-brief-warn" data-testid="inbox-status-error">Could not load inbox status: {statusErr} <button type="button" className="vs-btn" data-testid="inbox-status-retry" onClick={loadStatus}>Retry</button></div>}
      {!status && !statusErr && <p className="vs-home-dim">Checking sources…</p>}
      {status && (
        <button type="button" className="vs-btn" data-testid="inbox-setup-toggle" aria-expanded={setup} onClick={() => setSetup(!setup)}>{setup ? "Hide setup" : "Set up sources and rules"}</button>
      )}
      {setup && <SetupPanel onSaved={loadStatus} />}
      {status?.storeError && <div role="alert" className="vs-brief-warn" data-testid="inbox-store-error">{status.storeError}</div>}
      {status && !status.configured && !status.storeError && <SetupHelp />}
      {status && status.configured && (
        <>
          <TransportNotice text={status.transportNotice} />
          <p className="vs-home-dim" data-testid="inbox-data-note">{status.dataNote}</p>
          <SourceList sources={status.sources} selected={sel} onSelect={(id) => { readReq.current.cancel(); setBusy(false); setSel(id); dispatch({ t: "reset" }); }} />
          <div className="vs-cie-actions">
            <button type="button" className="vs-btn" data-testid="inbox-read" disabled={!canRead(current?.state, busy, statusErr)} onClick={() => void run(() => api.commInbox(sel), (v) => dispatch({ t: "inbox", v }), true)}>
              {busy ? "Working…" : "Read now"}
            </button>
            <button type="button" className="vs-btn" data-testid="inbox-preview-run" disabled={!canRead(current?.state, busy, statusErr)} onClick={() => void run(() => api.commPreview(sel), (v) => dispatch({ t: "preview", v }), true)}>
              Dry-run triage
            </button>
          </div>
          {readErr && <div role="alert" className="vs-brief-warn" data-testid="inbox-read-error">Read failed: {readErr}</div>}
          {inbox && (
            <>
              {inbox.transportNotice && <TransportNotice text={inbox.transportNotice} />}
              {inbox.truncated && <div role="status" className="vs-brief-warn">More messages came back than this source keeps; the rest are not shown.</div>}
              {inbox.items.length === 0 ? <p className="vs-home-dim" data-testid="inbox-empty">The source returned no messages.</p> : (
                <ul className="vs-cal-list">{inbox.items.map((i) => <ItemRow key={i.id} item={i} onDraft={setDrafting} />)}</ul>
              )}
            </>
          )}
          {preview && <PreviewSummary p={preview} />}
          {drafting && (
            <DraftBox item={drafting} busy={busy} onCancel={() => setDrafting(undefined)} onSave={(t) => void run(() => api.commSaveDraft(drafting.id, t), () => setDrafting(undefined))} />
          )}
          <h3>Local drafts</h3>
          {draftsErr && <div role="alert" className="vs-brief-warn" data-testid="inbox-drafts-error">Could not refresh drafts (showing the last loaded list): {draftsErr}</div>}
          <DraftList drafts={drafts} onDelete={(id) => void run(() => api.commDeleteDraft(id), () => undefined)} />
        </>
      )}
        </div>
      )}
    </section>
  );
}
