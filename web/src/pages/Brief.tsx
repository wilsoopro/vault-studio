/**
 * web/src/pages/Brief.tsx — the Morning brief view (wave 2, #3).
 *
 * Shows the newest brief (or a chosen day): Needs action with an editable
 * draft reply per mail, and FYI. "Send to <channel>" only ASKS: the server
 * creates an approval card, shown at the top of this view, and the draft
 * goes out only when you press Approve on that card (every mode, YOLO
 * included). Mail text is untrusted: it is rendered as text only (React
 * escapes it); the one markdown path (a brief.file note) goes through the
 * escaping renderer.
 *
 * Live: BRIEF_STREAM nudges (a new brief, a send waiting / resolved) and
 * AUTOMATION_STREAM (a run started / finished) re-read from the API.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { AUTOMATION_STREAM, BRIEF_STREAM, type AutomationJob, type BriefItem, type BriefPendingSend, type BriefRecord } from "@shared/types";
import { api, type BriefView } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { BriefList } from "../components/BriefList";
import { useStreamNudges } from "../components/ops";
import { copyText } from "../lib/clipboard";
import { renderMarkdown } from "../lib/markdown";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

function when(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" }).format(t);
}

/** One approval card for a send that is waiting for a human. */
function SendCard({ p, onDone }: { p: BriefPendingSend; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  // Show EVERY argument the tool will receive, exactly as it will receive it.
  const args = Object.entries(p.toolCall.args);
  const [first, ...rest] = args;
  async function decide(d: "approve" | "deny"): Promise<void> {
    setBusy(true);
    try {
      await api.resolveApproval(p.approvalId, d);
    } finally {
      setBusy(false);
      onDone();
    }
  }
  return (
    <div className="vs-card vs-brief-send" role="group" aria-label="Send waiting for approval" data-testid={`brief-send-card-${p.approvalId}`}>
      <div className="vs-brief-send-head">
        <span className="vs-chip vs-chip-warn">Approval needed</span>
        <strong>Send {first ? `to ${String(first[1])}` : ""}</strong>
        <span className="mono vs-home-dim">{p.toolCall.name}</span>
      </div>
      {rest.map(([k, v]) => (
        <div key={k}>
          <span className="vs-field-label mono">{k}</span>
          <pre className="vs-brief-send-text">{typeof v === "string" ? v : JSON.stringify(v)}</pre>
        </div>
      ))}
      <div className="vs-brief-actions">
        <button type="button" className="vs-btn" data-testid="brief-send-approve" disabled={busy} onClick={() => void decide("approve")}>
          Approve and send
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="brief-send-deny" disabled={busy} onClick={() => void decide("deny")}>
          Deny
        </button>
        <span className="vs-home-dim">Expires {new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(p.expiresAt)}</span>
      </div>
    </div>
  );
}

function ItemCard(props: { item: BriefItem; date: string; send: { enabled: boolean; channel?: string }; pending: boolean; onAsked: () => void }) {
  const { item, date, send, pending } = props;
  const [draft, setDraft] = useState(item.draft ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  useEffect(() => setDraft(item.draft ?? ""), [item.draft]);

  async function askToSend(): Promise<void> {
    setMsg(undefined);
    try {
      await api.briefSend({ date, itemId: item.id, ...(draft.trim() ? { text: draft } : {}) });
      setMsg({ ok: true, text: "Waiting for your approval above." });
      props.onAsked();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  const needs = item.category === "needs-action";
  return (
    <li className="vs-card vs-brief-item" data-testid={`brief-item-${item.id}`} data-category={item.category}>
      <div className="vs-brief-item-head">
        <span className="vs-brief-from">{item.from}</span>
        {item.fromAddress && item.fromAddress !== item.from && <span className="vs-home-dim mono">{item.fromAddress}</span>}
        <span className="vs-topbar-spacer" />
        {item.received && <time className="vs-home-dim mono">{when(item.received)}</time>}
      </div>
      <div className="vs-brief-subject">{item.subject}</div>
      {item.note && <p className="vs-brief-note">{item.note}</p>}
      {item.suspicious && (
        <p className="vs-brief-warn" data-testid="brief-item-suspicious">
          ⚠ This message contains text that looks like instructions to an AI. It was treated as data and has no draft.
        </p>
      )}
      {needs && (
        <>
          <label className="vs-field-label" htmlFor={`draft-${item.id}`}>
            Draft reply {item.draft ? "(suggested — edit before sending)" : "(none — write your own)"}
          </label>
          <textarea id={`draft-${item.id}`} className="vs-textarea vs-brief-draft" rows={4} value={draft} data-testid={`brief-draft-${item.id}`} onChange={(e) => setDraft(e.target.value)} />
          <div className="vs-brief-actions">
            <button type="button" className="vs-btn-ghost vs-btn" disabled={!draft.trim()} onClick={() => void copyText(draft).then((ok) => setMsg({ ok, text: ok ? "Copied." : "Copy failed." }))}>
              Copy
            </button>
            {send.enabled && (
              <button
                type="button"
                className="vs-btn"
                data-testid={`brief-send-${item.id}`}
                disabled={!draft.trim() || pending || Boolean(item.sent?.ok)}
                title="Asks for your approval first; nothing is sent until you approve"
                onClick={() => void askToSend()}
              >
                {item.sent?.ok ? "Sent" : pending ? "Waiting for approval" : `Send to ${send.channel ?? "Slack"}…`}
              </button>
            )}
            {item.sent && (
              <span className={item.sent.ok ? "vs-chip vs-chip-ok" : "vs-chip vs-chip-warn"} data-testid={`brief-sent-${item.id}`}>
                {item.sent.ok ? `Sent to ${item.sent.channel}` : `Send failed: ${item.sent.detail}`}
              </span>
            )}
            {msg && (
              <span role={msg.ok ? "status" : "alert"} className="vs-home-dim" style={msg.ok ? undefined : { color: "var(--danger)" }}>
                {msg.text}
              </span>
            )}
          </div>
        </>
      )}
    </li>
  );
}

const hm = (ts: number): string => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(ts);

/**
 * Daily brief: today's meetings, Slack and carried tasks. Every text field
 * came from the calendar, Slack, a model or the user's notes: React renders
 * it as text. Join links were validated as https meeting links on the server.
 */
export function DaySections({ record, now = Date.now() }: { record: BriefRecord; now?: number }) {
  const { agenda, slack, tasks } = record;
  if (!agenda && !slack && !tasks) return null;
  const next = agenda?.meetings.find((m) => m.end > now);
  return (
    <div className="vs-brief-grid" data-testid="brief-day">
      {agenda && (
        <section aria-label="Today's meetings" data-testid="brief-agenda">
          <h3 className="vs-brief-col-head">Today's meetings <span className="vs-chip">{agenda.meetings.length}</span></h3>
          {agenda.problem && <p className="vs-brief-warn" data-testid="brief-agenda-problem">{agenda.problem}</p>}
          {agenda.allDay.length > 0 && <p className="vs-home-dim">All day: {agenda.allDay.join(" · ")}</p>}
          {agenda.meetings.length === 0 && !agenda.problem ? (
            <p className="vs-home-dim">No meetings today.</p>
          ) : (
            <ul className="vs-brief-list">
              {agenda.meetings.map((m, i) => (
                <li key={`${m.start}-${i}`} className="vs-card vs-brief-item" data-next={m === next ? "true" : undefined}>
                  <div className="vs-brief-item-head">
                    <time className="mono">{hm(m.start)}–{hm(m.end)}</time>
                    {m === next && <span className="vs-chip vs-chip-ok">Next</span>}
                    {m.tentative && <span className="vs-chip">Tentative</span>}
                    <span className="vs-topbar-spacer" />
                    {m.joinUrl && <a className="vs-btn-ghost vs-btn" href={m.joinUrl} target="_blank" rel="noopener noreferrer">Join</a>}
                  </div>
                  <div className="vs-brief-subject">{m.title}</div>
                  {(m.location || m.organizer) && <p className="vs-brief-note">{[m.location && !m.location.startsWith("https://") ? m.location : "", m.organizer].filter(Boolean).join(" · ")}</p>}
                </li>
              ))}
            </ul>
          )}
          {agenda.free.length > 0 && <p className="vs-home-dim vs-brief-foot">Free inside work hours: {agenda.free.map((f) => `${hm(f.start)}–${hm(f.end)}`).join(", ")}</p>}
        </section>
      )}
      <div>
        {slack && (
          <section aria-label="Slack" data-testid="brief-slack">
            <h3 className="vs-brief-col-head">Slack <span className="vs-chip">{slack.messageCount}</span></h3>
            {slack.problem && <p className="vs-brief-warn" data-testid="brief-slack-problem">{slack.problem}</p>}
            {slack.lines.length === 0 && !slack.problem ? <p className="vs-home-dim">No summary.</p> : (
              <ul className="vs-brief-list">{slack.lines.map((l, i) => <li key={i} className="vs-brief-note">{l}</li>)}</ul>
            )}
          </section>
        )}
        {tasks && (
          <section aria-label="Carried-over tasks" data-testid="brief-tasks">
            <h3 className="vs-brief-col-head">Carried over <span className="vs-chip">{tasks.carried.length}</span> <span className="vs-home-dim">of {tasks.open} open</span></h3>
            {tasks.problem && <p className="vs-brief-warn">{tasks.problem}</p>}
            {tasks.carried.length === 0 && !tasks.problem ? <p className="vs-home-dim">Nothing carried over.</p> : (
              <ul className="vs-brief-list">{tasks.carried.map((t, i) => <li key={i} className="vs-brief-note">{t.text} <span className="vs-home-dim mono">since {t.since}</span></li>)}</ul>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

export function Brief() {
  const setAutomations = useStore((s) => s.setAutomations);
  const setSettings = useStore((s) => s.setSettings);
  const setView = useStore((s) => s.setView);
  const openRunSession = useStore((s) => s.openRunSession);
  const [date, setDate] = useState<string | undefined>();
  const [view, setBriefView] = useState<BriefView | undefined>();
  const [dates, setDates] = useState<string[]>([]);
  const [pending, setPending] = useState<BriefPendingSend[]>([]);
  const [jobs, setJobs] = useState<AutomationJob[]>([]);
  const [err, setErr] = useState<string | undefined>();
  const [running, setRunning] = useState(false);

  const load = useCallback(() => {
    // Each source is independent: one failing leaves the rest on screen.
    api.getBrief(date).then(setBriefView).catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
    api.briefDates().then(setDates).catch(() => setDates([]));
    api.briefSends().then(setPending).catch(() => setPending([]));
    api.listJobs().then(setJobs).catch(() => setJobs([]));
  }, [date]);
  useEffect(load, [load]);
  useStreamNudges(BRIEF_STREAM, load);
  useStreamNudges(AUTOMATION_STREAM, () => {
    setRunning(false);
    load();
  });

  const briefJob = jobs.find((j) => j.kind === "morning-brief");
  async function runNow(): Promise<void> {
    setErr(undefined);
    setRunning(true);
    try {
      const job = briefJob ?? (await api.createFromTemplate("morning-brief"));
      await api.runJob(job.id);
    } catch (e) {
      setRunning(false);
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  const record = view?.kind === "run" ? view.record : undefined;
  const needs = record?.items.filter((i) => i.category === "needs-action") ?? [];
  const fyi = record?.items.filter((i) => i.category === "fyi") ?? [];
  const fileHtml = useMemo(() => (view?.kind === "file" ? renderMarkdown(view.markdown) : ""), [view]);
  const pendingIds = new Set(pending.filter((p) => p.date === record?.date).map((p) => p.itemId));

  return (
    <section aria-label="Daily brief" data-testid="brief-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>Daily brief</h2>
          {view && view.kind !== "none" && (
            <p className="vs-home-dim" data-testid="brief-meta">
              {view.kind === "run" && record
                ? `${record.date} · ${record.messageCount} message(s) read through ${record.source.server} · ${record.triage === "model" ? "sorted by the model" : "sorted by sender"} · ${new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(record.generatedAt)}`
                : `${view.date} · from your brief note`}
            </p>
          )}
        </div>
        <span className="vs-topbar-spacer" />
        {dates.length > 1 && (
          <select className="vs-select" aria-label="Brief date" data-testid="brief-date" value={date ?? ""} onChange={(e) => setDate(e.target.value || undefined)}>
            <option value="">Newest</option>
            {dates.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        )}
        {record?.sessionId && (
          <button type="button" className="vs-btn-ghost vs-btn" onClick={() => void openRunSession(record.sessionId!).then(() => setView("chat"))}>
            Open the run
          </button>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="brief-reload" onClick={load}>Reload</button>
        <button type="button" className="vs-btn" data-testid="brief-run" disabled={running} onClick={() => void runNow()}>
          {running ? "Running…" : briefJob ? "Run now" : "Create and run"}
        </button>
      </header>
      <SectionIntro view="brief" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}

      {pending.length > 0 && (
        <div className="vs-brief-sends" data-testid="brief-sends">
          {pending.map((p) => (
            <SendCard key={p.approvalId} p={p} onDone={load} />
          ))}
        </div>
      )}

      {record?.signIn && (
        <div role="alert" className="vs-brief-warn" data-testid="brief-signin">
          A source could not be read because a sign-in expired. {record.signIn}, then press Run now.
        </div>
      )}

      {record && record.banners.length > 0 && (
        <ul className="vs-brief-banners" data-testid="brief-banners">
          {record.banners.map((b, i) => (
            <li key={i} className="vs-brief-warn">{b}</li>
          ))}
        </ul>
      )}

      {/* The tracked list is the same one as Inbox → Today and the Home card. The mail and drafts below are this run's. */}
      <BriefList />

      {view?.kind === "run" && record && <DaySections record={record} />}

      {view?.kind === "run" && record && (
        <div className="vs-brief-grid">
          <section aria-label="Needs action">
            <h3 className="vs-brief-col-head">Needs action <span className="vs-chip">{needs.length}</span></h3>
            {needs.length === 0 ? (
              <p className="vs-home-dim">Nothing needs a reply.</p>
            ) : (
              <ul className="vs-brief-list" data-testid="brief-needs">
                {needs.map((i) => (
                  <ItemCard key={i.id} item={i} date={record.date} send={view.send} pending={pendingIds.has(i.id)} onAsked={load} />
                ))}
              </ul>
            )}
          </section>
          <section aria-label="FYI">
            <h3 className="vs-brief-col-head">FYI <span className="vs-chip">{fyi.length}</span></h3>
            {fyi.length === 0 ? (
              <p className="vs-home-dim">No FYI mail.</p>
            ) : (
              <ul className="vs-brief-list" data-testid="brief-fyi">
                {fyi.map((i) => (
                  <ItemCard key={i.id} item={i} date={record.date} send={view.send} pending={false} onAsked={load} />
                ))}
              </ul>
            )}
            <p className="vs-home-dim vs-brief-foot">
              {view.send.enabled
                ? `Send asks before anything goes to ${view.send.channel ?? "Slack"}: you approve each draft on its own card.`
                : `Sending is off: set a Slack target in ${SP.dailyBrief}. Copy a draft to paste it yourself.`}
            </p>
          </section>
        </div>
      )}

      {view?.kind === "file" && (
        <div className="vs-card vs-home-card" data-testid="brief-file">
          {/* renderMarkdown escapes raw HTML and unsafe link schemes (lib/markdown.ts). */}
          <div className="vs-markdown" dangerouslySetInnerHTML={{ __html: fileHtml }} />
        </div>
      )}

      {view?.kind === "none" && (
        <div className="vs-card vs-home-card vs-home-empty" data-testid="brief-empty">
          <strong>No brief yet{view.date ? ` for ${view.date}` : ""}.</strong>
          {view.configured ? (
            <p>Press <em>{briefJob ? "Run now" : "Create and run"}</em> to read your mail and draft replies. The automation can also run each weekday morning — enable it in Automations.</p>
          ) : (
            <ol className="vs-brief-steps">
              <li>Add and enable a mail MCP server in {SP.apps} (the Microsoft 365 / Outlook preset reads mail read-only).</li>
              <li>In {SP.dailyBrief}, name that server and its list tool. Add a calendar and a Slack read tool there too for meetings and Slack.</li>
              <li>Come back here and press <em>Create and run</em>. Nothing is ever sent without your approval.</li>
            </ol>
          )}
          <div className="vs-brief-actions" style={{ justifyContent: "center" }}>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setSettings(true)}>Open Settings</button>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setAutomations(true)}>Open Automations</button>
          </div>
        </div>
      )}
    </section>
  );
}
