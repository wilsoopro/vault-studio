/**
 * web/src/pages/Pipeline.tsx — the Pipeline view (wave 4, #8): the learning
 * loop on one screen.
 *
 *   Capture -> Mine -> Candidates -> Decide -> Build -> Learn
 *
 * Blockers first (kill switch, a full review queue, capture off, nothing
 * queued), then the stage strip (each number is read from the store that
 * owns it, so it matches that view), the queue in pick order, and the
 * decision trace (the pick agent's choices and your accept/reject outcomes).
 *
 * "Suggest next build" runs the read-only pick agent once: it can only list
 * the queue and record a choice, which moves that item to the top. It never
 * builds anything; the self-build job you enable, or "Queue and run" in the
 * Command Centre, does that, and every build still waits for your review.
 * Candidate titles come from users and mined browsing patterns, so they are
 * rendered as plain text.
 */
import { useCallback, useEffect, useState } from "react";
import { AUTOMATION_STREAM, BUILD_STREAM, type PipelineSnapshot, type PipelineTraceLine } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { isAppView } from "../lib/views";
import { stageStrip } from "../lib/wave4";
import { SectionIntro } from "../components/SectionIntro";
import { useStreamNudges } from "../components/ops";

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const when = (ms: number) => new Date(ms).toLocaleString();

function TraceRow({ line }: { line: PipelineTraceLine }) {
  if (line.kind === "pick") {
    return (
      <li data-testid="pipeline-trace-pick">
        <span className="vs-chip">pick</span> <strong>{line.title}</strong>
        <div className="vs-cc-muted">{line.reason}</div>
        <div className="vs-cc-muted">
          {when(line.at)} · {line.provider}/{line.model} · {line.candidates} candidates · {line.turns} turn(s)
          {line.refused.length > 0 ? ` · refused: ${line.refused.join(", ")}` : ""}
        </div>
      </li>
    );
  }
  if (line.kind === "pick-failed") {
    return (
      <li data-testid="pipeline-trace-failed">
        <span className="vs-chip">no pick</span> {line.error}
        <div className="vs-cc-muted">{when(line.at)} · {line.provider}/{line.model}</div>
      </li>
    );
  }
  return (
    <li data-testid="pipeline-trace-outcome">
      <span className="vs-chip" data-outcome={line.outcome}>{line.outcome}</span> <strong>{line.title}</strong>
      <div className="vs-cc-muted">{when(line.at)}{line.picked ? " · the pick agent had chosen it" : ""}</div>
    </li>
  );
}

export function Pipeline() {
  const setView = useStore((s) => s.setView);
  const setSettings = useStore((s) => s.setSettings);
  const [snap, setSnap] = useState<PipelineSnapshot | undefined>();
  const [trace, setTrace] = useState<PipelineTraceLine[]>([]);
  const [err, setErr] = useState<string | undefined>();
  const [picking, setPicking] = useState(false);
  const [pickMsg, setPickMsg] = useState<{ ok: boolean; text: string } | undefined>();

  const load = useCallback(() => {
    api.getPipeline().then((s) => {
      setSnap(s);
      setErr(undefined);
    }).catch((e) => setErr(errMessage(e)));
    api.pipelineTrace().then(setTrace).catch(() => setTrace([]));
  }, []);
  useEffect(load, [load]);
  useStreamNudges(BUILD_STREAM, load, 400);
  useStreamNudges(AUTOMATION_STREAM, load, 400);

  const go = (view: string | undefined) => {
    if (!view) return;
    if (view === "settings") setSettings(true);
    else if (isAppView(view)) setView(view);
  };

  async function pick() {
    setPicking(true);
    setPickMsg(undefined);
    try {
      const r = await api.pipelinePick();
      setPickMsg({ ok: true, text: `Suggested next: "${r.item.title}". ${r.decision.reason}` });
    } catch (e) {
      setPickMsg({ ok: false, text: errMessage(e) });
    } finally {
      setPicking(false);
      load();
    }
  }

  return (
    <section aria-label="Pipeline" data-testid="pipeline-view" className="vs-scroll vs-page" style={{ flex: 1, minHeight: 0 }}>
      <div className="vs-pipe-head">
        <h2 style={{ margin: 0 }}>Pipeline</h2>
        <div className="vs-pipe-head-actions">
          <button type="button" className="vs-btn" data-testid="pipeline-pick" disabled={picking || (snap?.candidates.queued ?? 0) === 0} onClick={() => void pick()}>
            {picking ? "Thinking…" : "Suggest next build"}
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="pipeline-refresh" onClick={load}>Refresh</button>
        </div>
      </div>
      <SectionIntro view="pipeline" />
      {err && <div role="alert" className="vs-cc-err">Could not load the pipeline: {err}</div>}
      {pickMsg && (
        <div role="status" data-testid="pipeline-pick-result" className={pickMsg.ok ? "vs-cc-result" : "vs-cc-result vs-cc-result-bad"}>
          {pickMsg.text}
        </div>
      )}

      {snap && snap.blockers.length > 0 && (
        <div className="vs-pipe-blockers" data-testid="pipeline-blockers">
          {snap.blockers.map((b) => (
            <div key={b.id} className="vs-card vs-pipe-blocker" data-tone={b.tone} data-testid={`pipeline-blocker-${b.id}`}>
              <div className="vs-pipe-blocker-text">
                <span className="vs-chip vs-pipe-badge">{b.tone === "error" ? "blocking" : b.tone === "warn" ? "attention" : "next step"}</span>
                <strong>{b.title}</strong>
                <div className="vs-cc-muted">{b.detail}</div>
              </div>
              {b.view && (
                <button type="button" className="vs-btn-ghost vs-btn" onClick={() => go(b.view)}>
                  Open {b.view === "settings" ? "Settings" : b.view.replace(/-/g, " ")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {snap && (
        <section className="vs-card vs-pipe-strip-card" aria-label="Loop stages">
          <div className="vs-cc-source">Capture → Mine → Candidates → Decide → Build → Learn</div>
          <ol className="vs-pipe-strip" data-testid="pipeline-stages">
            {stageStrip(snap).map((s, i) => {
              const stage = snap.stages.find((x) => x.id === s.id);
              return (
                <li key={s.id} data-testid={`pipeline-stage-${s.id}`}>
                  {i > 0 && <span className="vs-pipe-arrow" aria-hidden="true">→</span>}
                  <button type="button" className="vs-pipe-stage" onClick={() => go(s.view)} aria-label={`${s.label}: ${s.value}. ${stage?.detail ?? ""}`}>
                    <span className="vs-pipe-stage-value" data-testid={`pipeline-stage-value-${s.id}`}>{s.value}</span>
                    <span className="vs-pipe-stage-label">{s.label}</span>
                    <span className="vs-pipe-stage-detail">{stage?.detail}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      <div className="vs-pipe-grid">
        <section className="vs-card vs-pipe-col" aria-labelledby="pipe-next">
          <h3 id="pipe-next">Up next (pick order)</h3>
          {!snap || snap.next.length === 0 ? (
            <p className="vs-cc-muted">Nothing queued. Add a task in Command Centre → Self-build backlog.</p>
          ) : (
            <ol className="vs-pipe-next" data-testid="pipeline-next">
              {snap.next.map((n) => (
                <li key={n.id} data-testid="pipeline-next-item" data-picked={n.pickedAt ? "true" : "false"}>
                  <span className="vs-chip" title="priority">{n.priority}</span>
                  <span className="vs-pipe-next-title">{n.title}</span>
                  <span className="vs-chip">{n.source}</span>
                  {n.pickedAt && <span className="vs-chip vs-pipe-picked">suggested</span>}
                </li>
              ))}
            </ol>
          )}
          <p className="vs-cc-muted" style={{ fontSize: 12 }}>
            The self-build job takes the top item. A suggestion only reorders the queue; changing an item's priority yourself overrides it.
          </p>
        </section>
        <section className="vs-card vs-pipe-col" aria-labelledby="pipe-trace">
          <h3 id="pipe-trace">Decisions and outcomes</h3>
          {trace.length === 0 ? (
            <p className="vs-cc-muted" data-testid="pipeline-trace-empty">No decisions yet.</p>
          ) : (
            <ul className="vs-pipe-trace" data-testid="pipeline-trace">
              {trace.slice(0, 20).map((l, i) => (
                <TraceRow key={`${l.kind}-${l.at}-${i}`} line={l} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}
