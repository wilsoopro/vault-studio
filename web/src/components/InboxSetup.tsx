/**
 * web/src/components/InboxSetup.tsx — the Inbox's Set up tab: two steps (the notes vault and the
 * Daily brief's schedule), each with where it stands and the one button it needs
 * (server/inbox-setup.ts does the work).
 *
 * Studio never signs in or installs anything. Every step's text comes from the server.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { InboxSetupView, SetupAction, SetupStep, SetupStepId } from "@shared/inbox-setup";
import { api } from "../api/client";
import { STATE_LABEL, WEEKDAYS, progress, toggleDay } from "../lib/inbox-setup";

const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const BADGE: Record<SetupStep["state"], string> = { done: "\u2713", todo: "", blocked: "!", error: "!" };

interface Note {
  step: SetupStepId;
  ok: boolean;
  text: string;
}

export function InboxSetup({ onView }: { onView?: (v: InboxSetupView) => void }) {
  const [view, setView] = useState<InboxSetupView | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [busy, setBusy] = useState<SetupAction | "check" | undefined>();
  const [note, setNote] = useState<Note | undefined>();
  const [time, setTime] = useState<string | undefined>();
  const [days, setDays] = useState<number[] | undefined>();
  const ids = useId();
  // Kept in a ref so a new callback from the parent never reloads the list.
  const onViewRef = useRef(onView);
  onViewRef.current = onView;

  const show = useCallback((v: InboxSetupView) => {
    setView(v);
    onViewRef.current?.(v);
  }, []);

  const load = useCallback(async () => {
    setBusy("check");
    try {
      show(await api.inboxSetup());
      setErr(undefined);
    } catch (e) {
      setErr(msg(e));
    } finally {
      setBusy(undefined);
    }
  }, [show]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(step: SetupStepId, action: SetupAction, body: Record<string, unknown> = {}): Promise<void> {
    setBusy(action);
    setNote(undefined);
    try {
      const r = await api.inboxSetupAction(action, body);
      show(r.view);
      setNote({ step, ok: r.ok, text: r.message });
    } catch (e) {
      setNote({ step, ok: false, text: msg(e) });
    } finally {
      setBusy(undefined);
    }
  }

  if (!view) {
    return (
      <section aria-label="Inbox set up" className="vs-isetup" data-testid="isetup">
        {err ? (
          <div role="alert" className="vs-brief-warn">
            Could not load set up: {err}{" "}
            <button type="button" className="vs-btn" onClick={() => void load()}>
              Retry
            </button>
          </div>
        ) : (
          <p className="vs-home-dim">Checking this computer…</p>
        )}
      </section>
    );
  }

  const p = progress(view);
  const local = view.fromThisComputer;
  const timeValue = time ?? view.schedule.time;
  const daysValue = days ?? view.schedule.days;

  function actionButton(s: SetupStep): ReactNode {
    if (!s.action) return null;
    const a = s.action;
    let body: Record<string, unknown> = {};
    let ready = true;
    if (a.id === "schedule") {
      body = { time: timeValue, days: daysValue };
      ready = /^([01]\d|2[0-3]):[0-5]\d$/.test(timeValue) && daysValue.length > 0;
    }
    const working = busy === a.id;
    return (
      <button type="button" className="vs-btn" data-testid={`isetup-action-${a.id}`} disabled={!local || busy !== undefined || !ready} onClick={() => void run(s.id, a.id, body)}>
        {working ? "Working…" : a.label}
      </button>
    );
  }

  function extras(s: SetupStep): ReactNode {
    if (s.id === "schedule" && s.action?.id === "schedule") {
      return (
        <div className="vs-isetup-field">
          <label htmlFor={`${ids}-time`} className="vs-field-label">
            Time
          </label>
          <input id={`${ids}-time`} type="time" className="vs-input vs-isetup-time" data-testid="isetup-time" value={timeValue} onChange={(e) => setTime(e.target.value)} />
          <div role="group" aria-label="Days" className="vs-isetup-days">
            {WEEKDAYS.map((d) => (
              <label key={d.iso}>
                <input type="checkbox" data-testid={`isetup-day-${d.iso}`} checked={daysValue.includes(d.iso)} onChange={() => setDays(toggleDay(daysValue, d.iso))} />
                {d.short}
              </label>
            ))}
          </div>
        </div>
      );
    }
    return null;
  }

  return (
    <section aria-label="Inbox set up" className="vs-isetup" data-testid="isetup">
      <div className="vs-isetup-head">
        <div>
          <h3>Set up your Inbox</h3>
          <p className="vs-home-dim" data-testid="isetup-progress">
            {p.text} Each step is one click. Studio never signs in for you or installs anything.
          </p>
        </div>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="isetup-check" disabled={busy !== undefined} onClick={() => void load()}>
          {busy === "check" ? "Checking…" : "Check again"}
        </button>
      </div>
      <div className="vs-isetup-meter" aria-hidden="true">
        <span style={{ width: `${p.pct}%` }} />
      </div>
      {!local && (
        <div role="note" className="vs-brief-warn" data-testid="isetup-not-this-computer">
          Set up works only in Studio on the computer that runs it. This device can see where each step stands but can't change anything.
        </div>
      )}
      <ol className="vs-isetup-steps">
        {view.steps.map((s, i) => (
          <li key={s.id} className="vs-card vs-isetup-step" data-state={s.state} data-testid={`isetup-step-${s.id}`}>
            <span className={`vs-isetup-badge vs-isetup-badge-${s.state}`} aria-hidden="true">
              {BADGE[s.state] || String(i + 1)}
            </span>
            <div className="vs-isetup-body">
              <div className="vs-isetup-title">
                <strong>{s.title}</strong>
                <span className={`vs-chip vs-isetup-chip-${s.state}`}>{STATE_LABEL[s.state]}</span>
              </div>
              <p className="vs-isetup-detail">{s.detail}</p>
              {s.facts.length > 0 && (
                <ul className="vs-isetup-facts">
                  {s.facts.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              )}
              {extras(s)}
              <div className="vs-isetup-actions">{actionButton(s)}</div>
              {note?.step === s.id && (
                <p role="status" className={note.ok ? "vs-isetup-note" : "vs-isetup-note vs-isetup-note-bad"} data-testid={`isetup-note-${s.id}`}>
                  {note.text}
                </p>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
