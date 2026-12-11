/**
 * web/src/pages/CiEngine.tsx — the CI Engine view (wave 3, #10b): capture
 * plus mining, "learning from you".
 *
 * Top: what capture is, whether it is on, and the consent switch (OFF until
 * the user turns it on here; the browser sensor asks again on its own). The
 * privacy contract is spelled out next to the switch. Then stat tiles
 * (events kept, sites, candidates, sensor installs), and the candidates
 * ranked by minutes a day. Each candidate shows its steps and evidence, and
 * offers:
 *   - "Add to backlog" (pick a build project): a QUEUED backlog item only,
 *     never a build;
 *   - "Dismiss" / "Restore";
 *   - "Mark live" then "Check before/after": the ROI note.
 *   - "What does this mean?": plain words for the pattern and the kind of
 *     tool that would fix it (built-in rules, or the user's own model when
 *     one is set; the model is given no tools).
 * A setup checklist shows until the recorder is fully working (on, a sensor
 * installed, first events in, a build project to send patterns to), because
 * a recorder that is silently half set up looks exactly like one that found
 * nothing. "Starting to show" lists patterns below the candidate thresholds
 * (information only). The desktop sensor is an optional download.
 * Data controls: revoke every sensor install, purge stored events.
 * Overhaul W2-D: Import (a capture export .json, this one's or the older
 * CI dashboard's ci_events envelope) and Export (every stored event).
 * All captured text (sites, routes) is rendered as text, never HTML.
 */
import { CaptureRules } from "../components/CaptureRules";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { BuildProject, CaptureCandidate, CaptureStatus } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { SensorInstallLink } from "../components/SensorInstallLink";
import { formatMinutes, installState, kindLabel, splitStep } from "../lib/capture";

/** A sensor that has said nothing for this long counts as quiet. */
const QUIET_MS = 24 * 60 * 60 * 1000;

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function Stat({ label, value, hint, accent = false }: { label: string; value: string | number; hint?: string; accent?: boolean }) {
  return (
    <div className={accent ? "vs-brain-stat vs-brain-stat-accent" : "vs-brain-stat"}>
      <span className="vs-ring-stat-label">{label}</span>
      <span className="vs-brain-stat-value">{value}</span>
      {hint && <span className="vs-home-dim vs-cie-hint">{hint}</span>}
    </div>
  );
}

function Steps({ c }: { c: CaptureCandidate }) {
  if (c.kind === "loop") {
    return (
      <p className="vs-cie-loop">
        <span className="mono">{c.steps[0]}</span> <span aria-hidden="true">⇄</span><span className="vs-sr-only"> and </span> <span className="mono">{c.steps[1]}</span>
      </p>
    );
  }
  return (
    <ol className="vs-cie-steps">
      {c.steps.map((s, i) => {
        const p = splitStep(s);
        return (
          <li key={`${i}-${s}`}>
            {p.action && <span className="vs-chip vs-cie-action">{p.action.replace("_", " ")}</span>}
            <span className="mono vs-cie-route">{p.route}</span>
            {p.control && <span className="vs-chip">{p.control}</span>}
            <span className="vs-home-dim vs-cie-tool">{p.tool}</span>
          </li>
        );
      })}
    </ol>
  );
}

type Explanation = Awaited<ReturnType<typeof api.explainCandidate>>;

const BUILD_LABEL: Record<Explanation["build"], string> = {
  userscript: "Browser userscript (runs in the page)",
  "desktop-script": "Desktop script (runs on this computer)",
  shortcut: "Shortcut or saved link",
  none: "Probably not worth building",
};

/** One line of the setup checklist. */
function SetupStep({ n, done, title, children, id }: { n: number; done: boolean; title: string; children?: ReactNode; id: string }) {
  return (
    <li className="vs-cie-setup-step" data-testid={`capture-setup-${id}`} data-done={done}>
      <span className="vs-cie-setup-mark" aria-hidden="true">{done ? "✓" : n}</span>
      <div>
        <strong>{title}</strong>
        <span className="vs-sr-only">{done ? " (done)" : " (to do)"}</span>
        {!done && children && <div className="vs-cie-setup-body">{children}</div>}
      </div>
    </li>
  );
}

function CandidateCard({ c, projects, onChanged }: { c: CaptureCandidate; projects: BuildProject[]; onChanged: (msg?: string) => void }) {
  const selectId = useId();
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [why, setWhy] = useState<Explanation | undefined>();
  const [asking, setAsking] = useState(false);

  async function explain(): Promise<void> {
    setAsking(true);
    setErr(undefined);
    try {
      setWhy(await api.explainCandidate(c.id));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setAsking(false);
    }
  }
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(projects[0].id);
  }, [projects, projectId]);

  async function run(fn: () => Promise<unknown>, ok?: string): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      await fn();
      onChanged(ok);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const v = c.verification;
  return (
    <li className="vs-card vs-cie-cand" data-testid="capture-candidate" data-candidate-id={c.id} data-kind={c.kind} data-status={c.status}>
      <div className="vs-cie-cand-head">
        <span className="vs-chip vs-chip-kind">{kindLabel(c.kind)}</span>
        <strong className="vs-cie-title">{c.title}</strong>
        <span className="vs-cie-minutes" data-testid="capture-candidate-minutes" title="Estimated minutes a day this costs">
          {formatMinutes(c.minutesPerDay)}<span className="vs-home-dim">/day</span>
        </span>
      </div>
      <p className="vs-home-dim vs-cie-evidence">
        {c.occurrencesPerDay}× a day · {c.sessions} session{c.sessions === 1 ? "" : "s"} · {c.daysObserved} observed day{c.daysObserved === 1 ? "" : "s"}
        {c.kind === "sequence" ? ` · about ${formatMinutes(c.minutesPerOccurrence)} each time` : ""}
      </p>
      <Steps c={c} />
      {why && (
        <div className="vs-cie-why" data-testid="capture-explanation" data-ai={why.ai} role="status">
          <p>{why.summary}</p>
          <p><strong>What would help:</strong> {why.idea}</p>
          <p className="vs-home-dim">
            <span className="vs-chip">{BUILD_LABEL[why.build]}</span> {why.ai ? "Written by your model from the counts above; check it against what you actually do." : "Built-in reading of the counts above."}
          </p>
        </div>
      )}
      {v && (
        <div className={v.ok ? "vs-cie-roi" : "vs-brief-warn"} data-testid="capture-verification" role="status">
          {v.ok ? v.summary : v.error}
        </div>
      )}
      {c.status === "queued" && <p className="vs-home-dim vs-cie-note">In the backlog. A build only starts when you run one or enable a self-build job.</p>}
      <div className="vs-cie-actions">
        {!why && (
          <button type="button" className="vs-btn-ghost vs-btn" disabled={asking} data-testid="capture-explain" onClick={() => void explain()}>
            {asking ? "Reading…" : "What does this mean?"}
          </button>
        )}
        {c.status === "new" && (
          <>
            {projects.length > 0 ? (
              <span className="vs-cie-backlog">
                <label htmlFor={selectId} className="vs-sr-only">Build project</label>
                <select id={selectId} className="vs-select" value={projectId} onChange={(e) => setProjectId(e.target.value)} data-testid="capture-project">
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <button type="button" className="vs-btn" disabled={busy || !projectId} data-testid="capture-add-backlog" onClick={() => void run(() => api.backlogFromCapture(c.id, projectId), "Added to the backlog. Nothing is built until you start it.")}>
                  Add to backlog
                </button>
              </span>
            ) : (
              <span className="vs-home-dim">Add a build project in the Command Centre to send this to a backlog.</span>
            )}
            <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="capture-dismiss" onClick={() => void run(() => api.candidateAction(c.id, "dismiss"))}>
              Dismiss
            </button>
          </>
        )}
        {c.status === "dismissed" && (
          <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="capture-restore" onClick={() => void run(() => api.candidateAction(c.id, "restore"))}>
            Restore
          </button>
        )}
        {(c.status === "queued" || c.status === "live") && (
          <>
            {c.status !== "live" && (
              <button type="button" className="vs-btn-ghost vs-btn" disabled={busy} data-testid="capture-live" onClick={() => void run(() => api.candidateAction(c.id, "live"), "Marked live. Check before/after once you have used it for a while.")}>
                Mark live
              </button>
            )}
            {c.status === "live" && (
              <button type="button" className="vs-btn" disabled={busy} data-testid="capture-verify" onClick={() => void run(() => api.candidateAction(c.id, "verify"))}>
                Check before/after
              </button>
            )}
          </>
        )}
      </div>
      {err && <p role="alert" className="vs-cie-err">{err}</p>}
    </li>
  );
}

export function CiEngine() {
  const setView = useStore((s) => s.setView);
  const [status, setStatus] = useState<CaptureStatus | undefined>();
  const [cands, setCands] = useState<CaptureCandidate[]>([]);
  const [early, setEarly] = useState<CaptureCandidate[]>([]);
  const [desktopHelp, setDesktopHelp] = useState(false);
  const [projects, setProjects] = useState<BuildProject[]>([]);
  const [showDismissed, setShowDismissed] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      // Projects too, so a project registered since the page opened shows in "Add to backlog".
      const [s, c, p] = await Promise.all([api.captureStatus(), api.captureCandidates(), api.listBuildProjects().catch(() => [] as BuildProject[])]);
      setStatus(s);
      setCands(c.candidates);
      setEarly(c.early ?? []);
      setProjects(p);
      setErr(undefined);
    } catch (e) {
      setErr(errMsg(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(fn: () => Promise<unknown>, msg?: string): Promise<void> {
    setBusy(true);
    try {
      await fn();
      setNote(msg);
      await load();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  // Overhaul W2-D: export every stored event as a download, and import an
  // export (this one's, or the older ci_events envelope) back in.
  async function exportEvents(): Promise<void> {
    const doc = await api.exportCapture();
    const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `vault-studio-capture-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    // Review m3: the server cut a large store to its newest events so the file imports back.
    if (doc.truncated) setNote(`Exported the newest ${doc.events.length} event(s); older events were left out so the file stays under the 8 MB import limit.`);
  }
  async function importFile(f: File): Promise<void> {
    let doc: unknown;
    try {
      doc = JSON.parse(await f.text());
    } catch {
      setErr("that file is not JSON");
      return;
    }
    let msg = "";
    await act(async () => {
      // A file over the server's 8 MB limit is sent in pieces.
      const r = await api.importCaptureFile(doc, (done, total) => { if (total > 1) setNote(`Importing part ${done} of ${total}…`); });
      const d = r.dropped;
      msg = `Imported ${r.accepted} event(s)${r.pieces > 1 ? ` in ${r.pieces} parts` : ""}; dropped ${d.duplicate} duplicate, ${d.stale} too old, ${d.invalid} invalid, ${d.denied} denied site, ${d.overCap} over the cap.`;
    });
    if (msg) setNote(msg);
  }

  // The desktop sensor: a download carrying this server's address and a new
  // secret for that copy. The user runs it; Studio never starts it.
  async function downloadDesktopSensor(): Promise<void> {
    const text = await api.desktopSensor();
    const url = URL.createObjectURL(new Blob([text], { type: "text/x-python" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "vault-desktop-sensor.py";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setDesktopHelp(true);
  }

  // "Installed" means a sensor has called Studio from a browser (it fetches
  // the rules once it is on), and "arrived" means one has DELIVERED events:
  // a downloaded copy that never ran, or imported events, count for neither.
  const sensorConnected = status !== undefined && status.installs.some((i) => i.lastUsedAt !== null || i.lastEventAt !== null);
  const received = status?.lastReceivedAt ?? null;
  const setupDone = status !== undefined && status.enabled && received !== null && projects.length > 0;
  const quiet = status !== undefined && status.enabled && setupDone && received !== null && Date.now() - received > QUIET_MS;
  const desktopApp = status?.desktopApp === true;
  const visible = cands.filter((c) => showDismissed || c.status !== "dismissed");
  const dismissed = cands.filter((c) => c.status === "dismissed").length;
  const totalMinutes = cands.filter((c) => c.status === "new").reduce((a, c) => a + c.minutesPerDay, 0);

  return (
    <section aria-label="CI Engine" data-testid="ci-engine-view" className="vs-scroll vs-page">
      <header className="vs-page-head">
        <div>
          <h2>CI Engine</h2>
          <p className="vs-home-dim">Learning from how you work: capture → mine → candidates → backlog.</p>
        </div>
        <span className="vs-topbar-spacer" />
        <input ref={importRef} type="file" accept=".json,application/json" hidden data-testid="capture-import-input" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void importFile(f); }} />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-import" disabled={busy} onClick={() => importRef.current?.click()} title="Import a capture export (.json) from Vault Studio or the older CI dashboard">
          Import
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-export" disabled={busy || !status || status.events === 0} onClick={() => void act(exportEvents)} title="Download every stored event as a .json export">
          Export
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-refresh" disabled={busy} onClick={() => void act(async () => undefined)}>
          Refresh
        </button>
      </header>
      <SectionIntro view="ci-engine" />
      {err && <div role="alert" className="vs-brief-warn">{err}</div>}
      {note && <div role="status" className="vs-cie-roi" data-testid="capture-note">{note}</div>}

      {status && !setupDone && (
        <section aria-label="Set up the recorder" className="vs-card vs-home-card vs-cie-setup" data-testid="capture-setup">
          <h3>Get the recorder working</h3>
          <p className="vs-home-dim">Four steps. Until all four are done, an empty list below means "not set up", not "nothing found".</p>
          <ol className="vs-cie-setup-list">
            <SetupStep n={1} id="on" done={status.enabled} title="Turn capture on">
              <button type="button" className="vs-btn" disabled={busy} data-testid="capture-setup-turn-on" onClick={() => void act(() => api.saveCapture({ enabled: true }), "Capture is on. Next: install the browser sensor.")}>
                Turn capture on
              </button>
            </SetupStep>
            <SetupStep n={2} id="sensor" done={sensorConnected} title="Install the sensor in the browser you work in">
              <p className="vs-home-dim">
                {desktopApp
                  ? "Not in this window: it is a private browser profile and records nothing. The link opens in your own browser, which needs a userscript manager such as Tampermonkey or Violentmonkey; the page explains each step."
                  : "In each browser you work in. It needs a userscript manager such as Tampermonkey or Violentmonkey; the page the link opens explains each step and asks for your consent."}
              </p>
              <SensorInstallLink desktopApp={desktopApp} onCreated={() => void load()} />
            </SetupStep>
            <SetupStep n={3} id="events" done={received !== null} title="See the first events arrive">
              <p className="vs-home-dim">
                Open any work site in that browser, choose "Turn on" in the box the sensor shows, click around, then press Refresh here. Events are sent about every 10 seconds.
                {status.events > 0 && received === null ? " The events already stored were imported; this step is done when a sensor sends its own." : ""}
              </p>
            </SetupStep>
            <SetupStep n={4} id="project" done={projects.length > 0} title="Add a build project">
              <p className="vs-home-dim">A pattern you like goes to that project's backlog. Without one, patterns can be read but not sent anywhere.</p>
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-setup-project" onClick={() => setView("command-centre")}>
                Open Command Centre
              </button>
            </SetupStep>
          </ol>
        </section>
      )}

      {quiet && received !== null && (
        <section aria-label="Recorder gone quiet" className="vs-card vs-home-card vs-brief-warn" data-testid="capture-quiet" role="status">
          <strong>Nothing received since {new Date(received).toLocaleString()}.</strong>
          <p>No sensor has sent events for over a day, so the candidates below come from older events and will age out. Check that the sensor is on in the browser you work in, or install it there again.</p>
          <SensorInstallLink desktopApp={desktopApp} primary={false} onCreated={() => void load()} />
        </section>
      )}

      {status && (
        <section aria-label="Capture" className="vs-card vs-home-card vs-cie-consent" data-testid="capture-consent" data-enabled={status.enabled}>
          <div className="vs-cie-consent-text">
            <h3>{status.enabled ? "Capture is on" : "Capture is off"}</h3>
            <p>
              {status.enabled
                ? "The Vault Capture userscript can send events to this Vault Studio. It still asks for its own consent in the browser before it records anything."
                : "Nothing is collected until you turn this on and install the Vault Capture userscript. You can turn it off again at any time."}
            </p>
            <ul className="vs-cie-privacy">
              <li>Recorded: the site, a route pattern such as <span className="mono">/orders/{"{id}"}</span>, clicks on known buttons, and time on page.</li>
              <li>Never recorded: page text, form values, keystrokes, search terms, ids, emails or names. The server strips them again on arrival.</li>
              <li>Banking, password, sign-in, government and health sites are always skipped; you can block more in "What gets recorded" below. Events are deleted after {status.retentionDays} days.</li>
              <li>Optional desktop sensor: which kind of program has focus (spreadsheet, mail) and for how long. You can choose to store program names too. Never window titles, file names or keys.</li>
            </ul>
            {desktopHelp && (
              <p className="vs-cie-roi" data-testid="capture-desktop-help" role="status">
                Downloaded. Run it with <span className="mono">python vault-desktop-sensor.py</span> (add <span className="mono">--once</span> to send one test event, or <span className="mono">--autostart on</span> to start it at sign-in). Windows only for now.
              </p>
            )}
          </div>
          <div className="vs-cie-consent-actions">
            <button
              type="button"
              className={status.enabled ? "vs-btn-ghost vs-btn" : "vs-btn"}
              data-testid="capture-toggle"
              aria-pressed={status.enabled}
              disabled={busy}
              onClick={() => void act(() => api.saveCapture({ enabled: !status.enabled }), status.enabled ? "Capture is off. New events are refused." : "Capture is on. Install the sensor from Userscripts.")}
            >
              {status.enabled ? "Turn capture off" : "Turn capture on"}
            </button>
            <SensorInstallLink desktopApp={desktopApp} primary={false} onCreated={() => void load()} />
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-open-userscripts" onClick={() => setView("userscripts")}>
              Userscripts
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-desktop-sensor" disabled={busy || !status.enabled} title={status.enabled ? "Download the optional desktop sensor (Windows, needs Python)" : "Turn capture on first"} onClick={() => void act(downloadDesktopSensor)}>
              Download desktop sensor
            </button>
          </div>
        </section>
      )}

      {status && <CaptureRules onChanged={() => void load()} />}

      {status && (
        <div className="vs-brain-stats" data-testid="capture-stats">
          <Stat label="Events kept" value={status.events.toLocaleString()} hint={`last ${status.retentionDays} days`} />
          <Stat label="Sites and apps" value={status.tools} />
          <Stat label="New candidates" value={cands.filter((c) => c.status === "new").length} hint={totalMinutes > 0 ? `${formatMinutes(totalMinutes)}/day in total` : undefined} accent />
          <Stat label="Sensor installs" value={status.installs.length} />
        </div>
      )}

      <section aria-label="Candidates">
        <div className="vs-cie-list-head">
          <h3 className="vs-brief-col-head">Candidates <span className="vs-home-dim mono">ranked by minutes a day</span></h3>
          {dismissed > 0 && (
            <label className="vs-cie-check">
              <input type="checkbox" checked={showDismissed} onChange={(e) => setShowDismissed(e.target.checked)} data-testid="capture-show-dismissed" /> Show {dismissed} dismissed
            </label>
          )}
        </div>
        {visible.length === 0 ? (
          <div className="vs-card vs-home-card vs-home-empty" data-testid="capture-empty">
            <strong>No candidates yet.</strong>
            <p>{status?.enabled ? "Once the sensor has seen a few days of work, repeated steps show up here." : "Turn capture on and install the sensor; candidates appear once there is enough data."}</p>
          </div>
        ) : (
          <ul className="vs-cie-cands" data-testid="capture-candidates">
            {visible.map((c) => (
              <CandidateCard key={c.id} c={c} projects={projects} onChanged={(m) => void act(async () => undefined, m)} />
            ))}
          </ul>
        )}
      </section>

      {early.length > 0 && (
        <section aria-label="Starting to show" data-testid="capture-early">
          <div className="vs-cie-list-head">
            <h3 className="vs-brief-col-head">Starting to show <span className="vs-home-dim mono">not enough repeats yet to be a candidate</span></h3>
          </div>
          <ul className="vs-cie-early">
            {early.map((c) => (
              <li key={c.id} data-testid="capture-early-item" data-kind={c.kind}>
                <span className="vs-chip vs-chip-kind">{kindLabel(c.kind)}</span>
                <span className="vs-cie-early-title">{c.title}</span>
                <span className="vs-home-dim">{c.sessions} session{c.sessions === 1 ? "" : "s"} · {c.daysObserved} day{c.daysObserved === 1 ? "" : "s"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {status && (status.events > 0 || status.installs.length > 0) && (
        <section aria-label="Your capture data" className="vs-card vs-home-card vs-cie-data">
          <h3 className="vs-brief-col-head">Your data</h3>
          <p className="vs-home-dim">
            {status.installs.length} sensor install{status.installs.length === 1 ? "" : "s"}. Each browser that installed the sensor is one install; installing again in the same browser replaces its secret.
          </p>
          {status.installs.length > 0 && (
            <ul className="vs-cie-installs" data-testid="capture-installs">
              {status.installs.map((i) => {
                const st = installState(i);
                return (
                <li key={i.id} data-testid="capture-install" data-install-id={i.id} data-state={st.tone}>
                  <span><strong>{i.label ?? "Browser"}</strong> <span className="mono vs-home-dim">{i.id}</span></span>
                  <span className={st.tone === "warn" ? "vs-cie-err" : "vs-home-dim"}>
                    added {new Date(i.createdAt).toLocaleDateString()} · {st.text}
                  </span>
                  <button
                    type="button"
                    className="vs-btn-ghost vs-btn"
                    data-testid="capture-revoke-one"
                    disabled={busy}
                    aria-label={`Revoke install ${i.id}`}
                    onClick={() => { if (window.confirm(`Revoke install ${i.id}? That copy of the sensor stops sending until it is reinstalled.`)) void act(() => api.revokeCaptureInstall(i.id), `Install ${i.id} was revoked.`); }}
                  >
                    Revoke
                  </button>
                </li>
                );
              })}
            </ul>
          )}
          <div className="vs-cie-actions">
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="capture-revoke" disabled={busy || status.installs.length === 0} onClick={() => { if (window.confirm("Revoke every sensor install? Installed copies stop sending until you reinstall.")) void act(() => api.revokeCaptureInstalls(), "Every sensor install was revoked."); }}>
              Revoke all installs
            </button>
            <button type="button" className="vs-btn-ghost vs-btn vs-btn-danger" data-testid="capture-purge" disabled={busy || status.events === 0} onClick={() => { if (window.confirm("Delete every stored capture event? This cannot be undone.")) void act(() => api.purgeCaptureEvents(), "Every stored event was deleted."); }}>
              Delete stored events
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
