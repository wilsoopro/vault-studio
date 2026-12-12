/**
 * web/src/components/HomeInbox.tsx — wave 2 Home cards.
 *
 *  - InboxCard (#4): today's follow-ups from the daily note and the Morning
 *    brief as typed rows (email: sender + subject; Slack: channel, unread,
 *    mentions; tasks: due + project), with filter chips, dismiss and undo.
 *  - BriefCard (#3): the newest brief at a glance — Needs action / FYI /
 *    drafts — with a link into the Brief view.
 *
 * All row text is the user's own notes or (for brief rows) mail headers;
 * React renders it as text.
 */
import { useCallback, useEffect, useState } from "react";
import { BRIEF_STREAM, type BriefListView, type BriefRecord, type InboxItem, type InboxSource } from "@shared/types";
import { api, type BriefView } from "../api/client";
import { BriefList } from "./BriefList";
import { useStore } from "../store";
import { useStreamNudges } from "./ops";
import { INBOX_TAB_KEY } from "../lib/inbox-setup";
import { INBOX_FILTERS, INBOX_FILTER_LABELS, briefSummary, filterInbox, inboxCounts, type InboxFilter } from "../lib/inbox";
import type { AppView } from "../lib/views";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

function openInboxToday(setView: (view: AppView) => void): void {
  try {
    sessionStorage.setItem(INBOX_TAB_KEY, "today");
  } catch {
    /* not remembered */
  }
  setView("inbox");
}

const SOURCE_LABEL: Record<InboxSource, string> = { email: "Email", slack: "Slack", asana: "Task", other: "Other" };

function Row({ item, onDismiss }: { item: InboxItem; onDismiss?: () => void }) {
  return (
    <li className="vs-inbox-row" data-testid="inbox-row" data-source={item.source}>
      <span className={`vs-chip vs-src vs-src-${item.source}`}>{SOURCE_LABEL[item.source]}</span>
      <span className="vs-inbox-main">
        {item.source === "email" && item.sender ? (
          <>
            <strong>{item.sender}</strong> <span className="vs-home-dim">re:</span> {item.subject}
          </>
        ) : item.source === "slack" && item.channel ? (
          <>
            <strong>#{item.channel}</strong>{" "}
            <span className="vs-home-dim">
              {item.unread ?? 0} unread{(item.mentions ?? 0) > 0 ? ` · ${item.mentions} mention${item.mentions === 1 ? "" : "s"}` : ""}
            </span>
            {item.title.includes(": ") && <span className="vs-inbox-preview"> — {item.title.slice(item.title.indexOf(": ") + 2)}</span>}
          </>
        ) : (
          <>
            {item.title}
            {item.due && <span className="vs-chip vs-inbox-due">due {item.due}</span>}
            {item.project && <span className="vs-home-dim"> · {item.project}</span>}
          </>
        )}
        {item.origin === "brief" && <span className="vs-home-dim"> · from the brief</span>}
      </span>
      {onDismiss && (
        <button type="button" className="vs-btn-ghost vs-btn vs-inbox-x" aria-label={`Dismiss: ${item.title}`} title="Dismiss for today" data-testid={`inbox-dismiss-${item.id}`} onClick={onDismiss}>
          ×
        </button>
      )}
    </li>
  );
}

export function InboxCard({ date }: { date: string }) {
  const [items, setItems] = useState<InboxItem[] | undefined>();
  const [dismissed, setDismissed] = useState<InboxItem[]>([]);
  const [note, setNote] = useState("ok");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [showDismissed, setShowDismissed] = useState(false);
  const [err, setErr] = useState<string | undefined>();

  const load = useCallback(() => {
    api
      .getInbox(date)
      .then((r) => {
        setItems(r.items);
        setDismissed(r.dismissed);
        setNote(r.note);
        setErr(undefined);
      })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, [date]);
  useEffect(load, [load]);
  useStreamNudges(BRIEF_STREAM, load);

  async function act(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
    load();
  }

  const counts = inboxCounts(items ?? []);
  const rows = filterInbox(items ?? [], filter);
  return (
    <div className="vs-card vs-home-card" data-testid="home-inbox">
      <div className="vs-inbox-chips" role="group" aria-label="Filter">
        {INBOX_FILTERS.filter((f) => f === "all" || counts[f] > 0).map((f) => (
          <button key={f} type="button" className="vs-inbox-chip" aria-pressed={filter === f} data-testid={`inbox-chip-${f}`} onClick={() => setFilter(f)}>
            {INBOX_FILTER_LABELS[f]} <span className="mono">{counts[f]}</span>
          </button>
        ))}
      </div>
      {err && <p role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{err}</p>}
      {items && items.length === 0 && (
        <p className="vs-home-dim" data-testid="inbox-empty">
          {note === "no-vault"
            ? `Nothing here yet. Connect a vault (${SP.notes}) or run the Morning brief, and follow-ups land here.`
            : "Inbox zero for today. Follow-ups from your daily note and the Morning brief land here."}
        </p>
      )}
      {rows.length > 0 && (
        <ul className="vs-inbox-list">
          {rows.map((i) => (
            <Row key={i.id} item={i} onDismiss={() => void act(() => api.dismissInbox(date, i.id))} />
          ))}
        </ul>
      )}
      {dismissed.length > 0 && (
        <div className="vs-inbox-dismissed">
          <button type="button" className="vs-link vs-inbox-toggle" aria-expanded={showDismissed} data-testid="inbox-show-dismissed" onClick={() => setShowDismissed(!showDismissed)}>
            {dismissed.length} dismissed today {showDismissed ? "▾" : "▸"}
          </button>
          {showDismissed && (
            <ul className="vs-inbox-list">
              {dismissed.map((i) => (
                <li key={i.id} className="vs-inbox-row vs-inbox-row-dim">
                  <span className={`vs-chip vs-src vs-src-${i.source}`}>{SOURCE_LABEL[i.source]}</span>
                  <span className="vs-inbox-main">{i.title}</span>
                  <button type="button" className="vs-btn-ghost vs-btn" data-testid={`inbox-undo-${i.id}`} onClick={() => void act(() => api.undoInbox(date, i.id))}>
                    Undo
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The newest Morning brief, re-read on each brief nudge. Package F: Home owns
 * this so it can leave the brief section out (and list it on the quiet
 * "Set up" line) when there is no brief yet, instead of an empty card.
 */
export function useBriefView(): BriefView | undefined {
  const [view, setBriefView] = useState<BriefView | undefined>();
  const load = useCallback(() => {
    api.getBrief().then(setBriefView).catch(() => setBriefView(undefined));
  }, []);
  useEffect(load, [load]);
  useStreamNudges(BRIEF_STREAM, load);
  return view;
}

export function BriefCard({ view }: { view: BriefView | undefined }) {
  const setView = useStore((s) => s.setView);

  if (!view) return <div className="vs-card vs-home-card vs-home-empty">Loading the brief…</div>;
  if (view.kind !== "run") {
    return (
      <div className="vs-card vs-home-card" data-testid="home-brief">
        <p className="vs-home-dim vs-flush-top">
          {view.kind === "file" ? `Your brief note for ${view.date} is ready.` : "No Daily brief yet. It reads your mail, calendar and Slack through your MCP servers and drafts replies — nothing is sent without you."}
        </p>
        <BriefList variant="card" />
        <div className="vs-brief-actions">
          <button type="button" className="vs-btn" data-testid="home-brief-open" onClick={() => setView("brief")}>
            Open the brief
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="home-brief-inbox" onClick={() => openInboxToday(setView)}>
            Open in Inbox
          </button>
        </div>
      </div>
    );
  }
  return <BriefRunCard record={view.record} />;
}

function BriefRunCard({ record }: { record: BriefRecord }) {
  const setView = useStore((s) => s.setView);
  const [list, setList] = useState<BriefListView>();
  useEffect(() => {
    let live = true;
    api.briefList().then((l) => { if (live) setList(l); }).catch(() => {});
    return () => { live = false; };
  }, [record.generatedAt]);
  const openCount = list?.sections.reduce((n, s) => n + s.items.length, 0);
  const view = { record };
  const s = briefSummary(view.record.items);
  const { agenda, tasks, signIn } = view.record;
  const now = Date.now();
  const next = agenda?.meetings.find((m) => m.end > now);
  const hm = (ts: number): string => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(ts);
  return (
    <div className="vs-card vs-home-card" data-testid="home-brief">
      {list?.hold ? (
        <p className="vs-brief-warn vs-flush-top" data-testid="home-brief-hold">
          Today's summary is held: a connector's sign-in expired. {list.hold.fix}. Vault Studio retries every 10 minutes.
        </p>
      ) : signIn ? (
        <p className="vs-brief-warn vs-flush-top" data-testid="home-brief-signin">
          A connector's sign-in expired. {signIn}, then run the brief again.
        </p>
      ) : null}
      <div className="vs-home-brief-stats">
        {openCount !== undefined && <span><strong className="vs-home-brief-n">{openCount}</strong> on your list</span>}
        <span><strong className="vs-home-brief-n">{s.needsAction}</strong> need action</span>
        <span><strong className="vs-home-brief-n">{s.fyi}</strong> FYI</span>
        <span><strong className="vs-home-brief-n">{s.drafts}</strong> drafts</span>
        {agenda && <span><strong className="vs-home-brief-n">{agenda.meetings.length}</strong> meetings</span>}
        {tasks && <span><strong className="vs-home-brief-n">{tasks.carried.length}</strong> carried</span>}
      </div>
      {next && (
        <p className="vs-home-dim" data-testid="home-brief-next">
          Next: <span className="mono">{hm(next.start)}</span> {next.title}
        </p>
      )}
      <BriefList variant="card" showHold={false} />
      <div className="vs-brief-actions">
        <button type="button" className="vs-btn" data-testid="home-brief-open" onClick={() => setView("brief")}>
          Open the brief
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="home-brief-inbox" onClick={() => openInboxToday(setView)}>
          Open in Inbox
        </button>
        <span className="vs-home-dim mono">{view.record.date}</span>
      </div>
    </div>
  );
}
