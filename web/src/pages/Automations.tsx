/**
 * web/src/pages/Automations.tsx — the Automations overlay.
 *
 * Lists scheduled jobs and webhooks, with create/edit forms (a live "next 3
 * runs" schedule preview for jobs), an enable/disable toggle, "Run now",
 * delete-with-confirm, and per-owner run history whose rows link to the run's
 * session (opening it in the active pane). The webhook form shows the trigger
 * URL and a copyable curl example; the one-time secret is shown exactly once,
 * right after creation (or a rotate).
 *
 * Edition 3 (package C): a read-only "Legacy commands" section lists
 * commands.json with each entry's platform badge and a Run button.
 */
import { createContext, useContext, useEffect, useMemo, useState, useRef } from "react";
import { useModalFocus } from "../lib/modalFocus";
import type { AutomationJob, AutomationRun, SavedCommandView, Schedule, UnattendedApprovalMode, Webhook } from "@shared/types";
import { nextRuns, validateCronExpr, describeSchedule } from "@shared/cron";
import type { AutomationTemplate, JobInput, WebhookInput } from "../api/client";
import { api } from "../api/client";
import { useStore } from "../store";
import { LoadError } from "../components/LoadError";
import { browserZone, zoneNote } from "../lib/server-zone";
import { useCommandRunner } from "../components/QuickLaunchDock";
import { onlyLabel, onlyNote } from "../lib/services-view";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

const UNATTENDED_MODES: UnattendedApprovalMode[] = ["ask", "trust-reads", "trust"];

/* ------------------------------- shared bits ------------------------------- */

/**
 * Edition 3 (package C): the one-click commands the old dashboard ran, read
 * from commands.json (the server never writes it). Run goes through the same
 * route as the Command Centre's (denylist, confirm, platform rules); an entry
 * for another OS shows its badge and the reason instead of a live button.
 */
function LegacyCommands() {
  const [commands, setCommands] = useState<SavedCommandView[] | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const runner = useCommandRunner();
  useEffect(() => {
    let live = true;
    api
      .listCommands()
      .then((r) => {
        if (!live) return;
        setCommands(r.commands);
        setErr(r.error);
      })
      .catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, []);
  return (
    <section data-testid="legacy-commands-section" style={{ marginTop: 18 }}>
      <div style={{ display: "flex", alignItems: "center", marginBottom: 4 }}>
        <h3 style={{ fontSize: 15, margin: 0, flex: 1 }}>Legacy commands</h3>
        <span className="vs-cc-source">&lt;data home&gt;/commands.json</span>
      </div>
      <p className="vs-home-dim" style={{ margin: "0 0 8px", fontSize: 13 }}>The one-click commands your PC ran. Read-only here: edit commands.json to change them.</p>
      {err && <div role="alert" className="vs-cc-err">{err}</div>}
      {commands && commands.length === 0 && !err && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No saved commands.</div>}
      {commands && commands.length > 0 && (
        <ul className="vs-legacy-list">
          {commands.map((c, i) => {
            const res = runner.result(c.id);
            return (
              <li key={`${c.id}-${i}`} data-testid={`legacy-command-${c.id}`} data-blocked={c.platformBlocked ? "true" : "false"}>
                <div className="vs-legacy-row">
                  <div className="vs-legacy-text">
                    <strong>{c.label}</strong>
                    {c.description && <span className="vs-cc-muted"> {c.description}</span>}
                    {c.argv.length > 0 && <div className="mono vs-cc-argv">{c.argv.join(" ")}</div>}
                    {c.platformBlocked && <div className="vs-svc-only-note" data-testid={`legacy-command-note-${c.id}`}>{onlyNote(c.platforms)}</div>}
                    {c.problem && <div className="vs-cc-err">{c.problem}</div>}
                  </div>
                  {c.platformBlocked && <span className="vs-chip vs-chip-warn" data-testid={`legacy-command-only-${c.id}`}>{onlyLabel(c.platforms)}</span>}
                  {c.quickLaunch && <span className="vs-chip">on the dock</span>}
                  <button
                    type="button"
                    className="vs-btn-ghost vs-btn"
                    data-testid={`legacy-command-run-${c.id}`}
                    disabled={Boolean(c.problem) || c.platformBlocked || runner.busy(c.id)}
                    aria-label={`Run ${c.label}`}
                    onClick={() => runner.run(c)}
                  >
                    {runner.busy(c.id) ? "Running…" : "Run"}
                  </button>
                </div>
                {res && <div role="status" className={res.ok ? "vs-cc-result" : "vs-cc-result vs-cc-result-bad"}>{res.text}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {runner.dialog}
    </section>
  );
}

function StatusChip({ status, label }: { status: string; label?: string }) {
  const color =
    status === "ok" ? "var(--ok, #3fb950)" : status === "running" ? "var(--text-dim)" : status === "skipped" ? "var(--text-faint)" : "var(--danger)";
  return (
    <span className="vs-chip" data-status={status} style={{ color }}>
      {label ?? status}
    </span>
  );
}

/** Finding 3 (2026-10-24): a self-build run's "ok" means "build started"; the build's own state is shown beside it. */
export type RunRow = AutomationRun & { build?: { id: string; status: string } };
export function runChipLabel(r: Pick<RunRow, "status" | "buildId">): string | undefined {
  return r.status === "ok" && r.buildId ? "build started" : undefined;
}
export function buildChip(status: string): { label: string; tone: "ok" | "warn" | "error" | "dim" } {
  if (status === "ready") return { label: "build ready: review it", tone: "warn" };
  if (status === "accepted") return { label: "build accepted", tone: "ok" };
  if (status === "failed") return { label: "build failed", tone: "error" };
  if (status === "rejected" || status === "cancelled") return { label: `build ${status}`, tone: "dim" };
  return { label: `build ${status}`, tone: "dim" };
}

/* ------------------------------- run viewer ------------------------------- */

/** A run is "viewable" in Automations when it has a result recorded on the run itself. */
export function runHasResult(r: Pick<AutomationRun, "summary" | "note" | "outputFile" | "briefDate" | "error">): boolean {
  return Boolean(r.summary || r.note || r.outputFile || r.briefDate || r.error);
}

/** True for the error a digest/brief gives before the user has picked a vault folder. */
export function isVaultSetupError(error: string | undefined): boolean {
  return Boolean(error && /vault\.root (is not set|does not exist)/.test(error));
}

type Viewing = { run: AutomationRun; name: string };
const RunViewContext = createContext<(v: Viewing) => void>(() => {});

function RunViewer({ viewing, onBack }: { viewing: Viewing; onBack: () => void }) {
  const { run, name } = viewing;
  const setAutomations = useStore((s) => s.setAutomations);
  const setView = useStore((s) => s.setView);
  const [output, setOutput] = useState<{ file: string; markdown: string } | undefined>();
  const [outErr, setOutErr] = useState<string | undefined>();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setOutput(undefined);
    setOutErr(undefined);
    if (!run.outputFile) return;
    api
      .runOutput(run.id)
      .then((o) => live && setOutput(o))
      .catch((e: unknown) => live && setOutErr(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [run.id, run.outputFile]);

  const go = (v: "brief" | "settings") => {
    setAutomations(false);
    setView(v);
  };
  const setupNeeded = isVaultSetupError(run.error) || isVaultSetupError(outErr);

  return (
    <section data-testid="run-viewer" aria-label={`${name} run`}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="run-viewer-back" onClick={onBack}>← Back</button>
        <h3 style={{ margin: 0, fontSize: 16, flex: 1 }}>{name}</h3>
        <StatusChip status={run.status} />
        <span className="vs-home-dim" style={{ fontSize: 12 }}>{new Date(run.startedAt).toLocaleString()} · {run.trigger}</span>
      </div>

      {setupNeeded && (
        <div className="vs-card" data-testid="run-viewer-setup" style={{ padding: 14, marginBottom: 12, borderColor: "var(--warn, #e3b341)" }}>
          <strong>One step left: pick your vault folder</strong>
          <p className="vs-home-dim" style={{ margin: "6px 0 10px", fontSize: 13 }}>
            Results are saved as notes in a folder you choose, so they stay on your computer. Set it once in {SP.notes}, then press Run now again.
          </p>
          <button type="button" className="vs-btn" data-testid="run-viewer-setup-open" onClick={() => go("settings")}>Open Settings</button>
        </div>
      )}

      {run.status === "running" && <p className="vs-home-dim" data-testid="run-viewer-running">This run is still working. The result appears here when it finishes.</p>}
      {run.summary && <p style={{ margin: "0 0 6px", fontSize: 13 }} data-testid="run-viewer-summary">{run.summary}</p>}
      {run.note && <p className="vs-home-dim" style={{ margin: "0 0 10px", fontSize: 13 }} data-testid="run-viewer-note">{run.note}</p>}
      {run.error && !setupNeeded && (
        <div role="alert" className="vs-cc-err" data-testid="run-viewer-error">
          {run.error}
          {/Settings →/.test(run.error) && (
            <div style={{ marginTop: 8 }}>
              <button type="button" className="vs-btn" data-testid="run-viewer-error-settings" onClick={() => go("settings")}>Open Settings</button>
            </div>
          )}
        </div>
      )}

      {run.briefDate && (
        <div className="vs-card" style={{ padding: 14, marginBottom: 12 }} data-testid="run-viewer-brief">
          <p style={{ margin: "0 0 10px", fontSize: 13 }}>Your drafts are in the Morning brief. Read them, edit them, and approve the ones to send. Nothing goes out until you approve it.</p>
          <button type="button" className="vs-btn" data-testid="run-viewer-open-brief" onClick={() => go("brief")}>Review drafts</button>
        </div>
      )}

      {run.outputFile && (
        <div data-testid="run-viewer-output">
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <span className="mono vs-home-dim" style={{ fontSize: 12, flex: 1 }}>{run.outputFile}</span>
            {output && (
              <button
                type="button"
                className="vs-btn-ghost vs-btn"
                data-testid="run-viewer-copy"
                onClick={() => void navigator.clipboard?.writeText(output.markdown).then(() => setCopied(true))}
              >
                {copied ? "Copied" : "Copy"}
              </button>
            )}
          </div>
          {outErr && !setupNeeded && <div role="alert" className="vs-cc-err">{outErr}</div>}
          {!output && !outErr && <p className="vs-home-dim">Loading…</p>}
          {/* Plain text on purpose: the file can hold mail or Slack text, which is never rendered as markup. */}
          {output && (
            <pre className="vs-card" data-testid="run-viewer-text" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", padding: 14, fontSize: 13, maxHeight: "60vh", overflow: "auto", margin: 0 }}>
              {output.markdown}
            </pre>
          )}
        </div>
      )}

      {!runHasResult(run) && run.status !== "running" && (
        <p className="vs-home-dim">This run recorded no result{run.sessionId ? "; it ran as a chat, use Open session in History" : ""}.</p>
      )}
    </section>
  );
}

/** The newest run of every job, so a returning user sees what happened without opening each job. */
function LatestResults({ jobs }: { jobs: AutomationJob[] }) {
  const runsByOwner = useStore((s) => s.runsByOwner);
  const loadRuns = useStore((s) => s.loadRuns);
  const view = useContext(RunViewContext);
  useEffect(() => {
    for (const j of jobs) void loadRuns("job", j.id);
  }, [jobs, loadRuns]);
  const rows = jobs
    .map((j) => ({ job: j, run: (runsByOwner[`job:${j.id}`] ?? [])[0] }))
    .filter((x): x is { job: AutomationJob; run: AutomationRun } => Boolean(x.run))
    .sort((a, b) => b.run.startedAt - a.run.startedAt);
  if (jobs.length === 0) return null;
  return (
    <section data-testid="latest-results" style={{ marginBottom: 18 }}>
      <h3 style={{ fontSize: 15, margin: "0 0 4px" }}>Latest results</h3>
      <p className="vs-home-dim" style={{ margin: "0 0 8px", fontSize: 13 }}>What each automation produced last time it ran. Open one to read it.</p>
      {rows.length === 0 ? (
        <div style={{ color: "var(--text-faint)", fontSize: 13 }}>Nothing has run yet. Press Run now on a job below to try it.</div>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
          {rows.map(({ job, run }) => (
            <li key={job.id} className="vs-card" data-testid={`latest-result-${job.id}`} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px" }}>
              <strong style={{ fontSize: 13 }}>{job.name}</strong>
              <StatusChip status={run.status} />
              <span className="vs-home-dim" style={{ fontSize: 12, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {isVaultSetupError(run.error) ? "Needs a vault folder (one-time setup)" : (run.note ?? run.error ?? new Date(run.startedAt).toLocaleString())}
              </span>
              {runHasResult(run) || run.status === "running" ? (
                <button type="button" className="vs-btn" data-testid={`latest-result-open-${job.id}`} onClick={() => view({ run, name: job.name })}>Open</button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RunHistory({ ownerKind, id, name }: { ownerKind: "job" | "webhook"; id: string; name?: string }) {
  const view = useContext(RunViewContext);
  const runsByOwner = useStore((s) => s.runsByOwner);
  const loadRuns = useStore((s) => s.loadRuns);
  const openRunSession = useStore((s) => s.openRunSession);
  const openBuild = useStore((s) => s.openBuild);
  const setAutomations = useStore((s) => s.setAutomations);
  const runs: RunRow[] = (runsByOwner[`${ownerKind}:${id}`] ?? []) as RunRow[];

  useEffect(() => {
    void loadRuns(ownerKind, id);
  }, [ownerKind, id, loadRuns]);

  if (runs.length === 0) return <div style={{ color: "var(--text-faint)", fontSize: 13, padding: "4px 0" }}>No runs yet.</div>;
  return (
    <ul data-testid="run-history" style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {runs.map((r) => {
        const chipLabel = runChipLabel(r);
        return (
        <li
          key={r.id}
          data-testid="run-row"
          data-status={r.status}
          style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0", fontSize: 13 }}
        >
          <StatusChip status={r.status} {...(chipLabel ? { label: chipLabel } : {})} />
          {r.build && (() => {
            const c = buildChip(r.build.status);
            const color = c.tone === "ok" ? "var(--ok, #3fb950)" : c.tone === "warn" ? "var(--warn, #e3b341)" : c.tone === "error" ? "var(--danger)" : "var(--text-faint)";
            return (
              <button type="button" className="vs-chip" data-testid="run-build-status" data-build-status={r.build.status} style={{ color, cursor: "pointer" }} title="Open this build" onClick={() => { setAutomations(false); openBuild(r.build!.id); }}>
                {c.label}
              </button>
            );
          })()}
          <span style={{ color: "var(--text-dim)" }}>{new Date(r.startedAt).toLocaleString()}</span>
          <span className="mono" style={{ color: "var(--text-faint)" }}>{r.trigger}</span>
          {r.error && <span style={{ color: "var(--danger)" }} title={r.error}>— {r.error.slice(0, 60)}</span>}
          <div style={{ flex: 1 }} />
          {(runHasResult(r) || (!r.sessionId && r.status === "running")) && (
            <button type="button" className="vs-link" data-testid="run-view" style={{ fontSize: 12 }} onClick={() => view({ run: r, name: name ?? "Run" })}>
              View result
            </button>
          )}
          {r.sessionId && !runHasResult(r) && (
            <button type="button" className="vs-link" data-testid="run-open" style={{ fontSize: 12 }} onClick={() => void openRunSession(r.sessionId!)}>
              Open session
            </button>
          )}
        </li>
        );
      })}
    </ul>
  );
}

/** Agent / provider / model pickers shared by both forms. */
function TargetPickers(props: {
  agent: string;
  provider: string;
  model: string;
  onChange: (patch: { agent?: string; provider?: string; model?: string }) => void;
  idPrefix: string;
}) {
  const agents = useStore((s) => s.agents);
  const providers = useStore((s) => s.providers);
  const modelsByProvider = useStore((s) => s.modelsByProvider);
  const loadModels = useStore((s) => s.loadModels);
  const models = props.provider ? (modelsByProvider[props.provider] ?? []) : [];

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
      <div>
        <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Agent</label>
        <select className="vs-select" data-testid={`${props.idPrefix}-agent`} value={props.agent} onChange={(e) => props.onChange({ agent: e.target.value })}>
          {agents.map((a) => (
            <option key={a.name} value={a.name}>{a.name}</option>
          ))}
        </select>
      </div>
      <div>
        <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Provider</label>
        <select
          className="vs-select"
          data-testid={`${props.idPrefix}-provider`}
          value={props.provider}
          onChange={(e) => {
            props.onChange({ provider: e.target.value });
            void loadModels(e.target.value);
          }}
        >
          <option value="">(default)</option>
          {providers.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
      </div>
      <div>
        <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Model <span style={{ color: "var(--text-faint)" }}>(opt.)</span></label>
        <input
          className="vs-input"
          data-testid={`${props.idPrefix}-model`}
          list={`${props.idPrefix}-model-list`}
          placeholder="Blank = the usual model"
          value={props.model}
          onChange={(e) => props.onChange({ model: e.target.value })}
        />
        <datalist id={`${props.idPrefix}-model-list`}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>{m.label ?? m.id}</option>
          ))}
        </datalist>
      </div>
    </div>
  );
}

/* --------------------------------- jobs ----------------------------------- */

function JobForm({ existing, onDone }: { existing?: AutomationJob; onDone: () => void }) {
  const agents = useStore((s) => s.agents);
  const config = useStore((s) => s.config);
  const saveJob = useStore((s) => s.saveJob);

  const [name, setName] = useState(existing?.name ?? "");
  const [prompt, setPrompt] = useState(existing?.prompt ?? "");
  const [agent, setAgent] = useState(existing?.agent ?? agents[0]?.name ?? "");
  const [provider, setProvider] = useState(existing?.provider ?? "");
  const [model, setModel] = useState(existing?.model ?? "");
  const [approvalMode, setApprovalMode] = useState<UnattendedApprovalMode>(existing?.approvalMode ?? "trust-reads");
  const [scheduleKind, setScheduleKind] = useState<"cron" | "every">(existing?.schedule.kind ?? "every");
  const [cronExpr, setCronExpr] = useState(existing?.schedule.kind === "cron" ? existing.schedule.expr : "0 9 * * *");
  const [everyMin, setEveryMin] = useState(existing?.schedule.kind === "every" ? existing.schedule.minutes : 60);
  const [err, setErr] = useState<string | undefined>();
  // Overhaul W3-H: which zone cron fires in (the server's), shown under the preview.
  const [serverZone, setServerZone] = useState<string | undefined>();
  useEffect(() => {
    let live = true;
    api.getServerInfo().then((i) => live && setServerZone(i.timeZone)).catch(() => { /* the note is optional */ });
    return () => { live = false; };
  }, []);
  const tzNote = scheduleKind === "cron" ? zoneNote(serverZone, browserZone()) : null;

  const schedule: Schedule = scheduleKind === "cron" ? { kind: "cron", expr: cronExpr } : { kind: "every", minutes: Number(everyMin) || 1 };

  // Live "next 3 runs" preview (or the cron parse error).
  const preview = useMemo(() => {
    if (scheduleKind === "cron") {
      const cronErr = validateCronExpr(cronExpr);
      if (cronErr) return { error: cronErr };
    }
    try {
      return { runs: nextRuns(schedule, new Date(), 3) };
    } catch (e) {
      return { error: (e as Error).message };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleKind, cronExpr, everyMin]);

  async function save() {
    if (!name.trim()) {
      setErr("name is required");
      return;
    }
    const body: JobInput = {
      name: name.trim(),
      prompt,
      ...(agent ? { agent } : {}),
      ...(provider ? { provider } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      schedule,
      approvalMode,
    };
    try {
      await saveJob(body, existing?.id);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="vs-card" data-testid="job-form" style={{ padding: 12, marginBottom: 12 }}>
      <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Name</label>
      <input className="vs-input" data-testid="job-name" value={name} onChange={(e) => setName(e.target.value)} />

      <label style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 8, display: "block" }}>Prompt</label>
      <textarea className="vs-textarea" rows={3} data-testid="job-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      {/* Wave 7: a built-in job (Morning brief, a digest) runs no prompt; its kind decides what it does. */}
      {existing && existing.kind !== "prompt" && existing.kind !== "self-build" && (
        <div style={{ fontSize: 12, color: "var(--text-faint)" }}>This is a built-in {existing.kind === "digest" ? "digest" : "Morning brief"} job; the prompt is not used.</div>
      )}

      <div style={{ marginTop: 8 }}>
        <TargetPickers
          agent={agent}
          provider={provider}
          model={model}
          idPrefix="job"
          onChange={(p) => {
            if (p.agent !== undefined) setAgent(p.agent);
            if (p.provider !== undefined) setProvider(p.provider);
            if (p.model !== undefined) setModel(p.model);
          }}
        />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 8, alignItems: "flex-end" }}>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Schedule</label>
          <select className="vs-select" data-testid="job-schedule-kind" value={scheduleKind} onChange={(e) => setScheduleKind(e.target.value as "cron" | "every")}>
            <option value="every">every N minutes</option>
            <option value="cron">cron (5-field)</option>
          </select>
        </div>
        {scheduleKind === "cron" ? (
          <div style={{ gridColumn: "span 2" }}>
            <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Cron expression</label>
            <input className="vs-input mono" data-testid="job-cron-expr" value={cronExpr} onChange={(e) => setCronExpr(e.target.value)} placeholder="e.g. 0 9 * * 1-5  (9:00 every weekday)" />
          </div>
        ) : (
          <div>
            <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Every (minutes)</label>
            <input className="vs-input" type="number" min={1} data-testid="job-every-min" value={everyMin} onChange={(e) => setEveryMin(Number(e.target.value))} />
          </div>
        )}
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Safety level</label>
          <select className="vs-select" data-testid="job-approval" value={approvalMode} onChange={(e) => setApprovalMode(e.target.value as UnattendedApprovalMode)}>
            {UNATTENDED_MODES.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Schedule preview: the next 3 fire times (or the cron error). */}
      <div data-testid="job-preview" style={{ marginTop: 8, fontSize: 13, color: "var(--text-dim)" }}>
        {"error" in preview ? (
          <span style={{ color: "var(--danger)" }}>Invalid schedule: {preview.error}</span>
        ) : (
          <span>
            Next 3 runs:{" "}
            {preview.runs && preview.runs.length > 0 ? preview.runs.map((d) => d.toLocaleString()).join("  •  ") : "none"}
          </span>
        )}
      </div>
      {tzNote && (
        <div data-testid="job-zone-note" data-mismatch={tzNote.mismatch} style={{ marginTop: 4, fontSize: 12, color: tzNote.mismatch ? "var(--warning, var(--text-dim))" : "var(--text-faint)" }}>
          {tzNote.text}
        </div>
      )}

      {!config?.defaultModel && !model.trim() && !provider && (
        <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>
          No default model is configured; set a model above or the run will error.
        </div>
      )}
      {err && <div style={{ color: "var(--danger)", marginTop: 8 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button type="button" className="vs-btn" data-testid="job-save" onClick={() => void save()}>Save job</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="job-cancel" onClick={onDone}>Cancel</button>
      </div>
      <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>New jobs are created disabled — enable them from the list when ready.</div>
    </div>
  );
}

function JobRow({ job }: { job: AutomationJob }) {
  const toggleJob = useStore((s) => s.toggleJob);
  const runJobNow = useStore((s) => s.runJobNow);
  const viewRun = useContext(RunViewContext);
  const deleteJob = useStore((s) => s.deleteJob);
  const [editing, setEditing] = useState(false);
  const [showRuns, setShowRuns] = useState(false);
  // "Run now" can be refused (409: this job is already running; 429: the global
  // concurrency cap is full) — show why inline instead of failing silently.
  const [runErr, setRunErr] = useState<string | undefined>();
  // Fix round F1 (M3): a self-build job on a host WITHOUT an OS sandbox can
  // only be enabled after the operator ticks the plain-language warning.
  const [sandboxMode, setSandboxMode] = useState<"bwrap" | "none" | undefined>();
  // Finding 4: the "install bubblewrap" hint is Linux-only; other hosts are told it does not exist for them.
  const [isLinuxHost, setIsLinuxHost] = useState(true);
  const [ackUnsandboxed, setAckUnsandboxed] = useState(false);
  const [toggleErr, setToggleErr] = useState<string | undefined>();
  const isSelfBuild = job.kind === "self-build";
  useEffect(() => {
    if (!isSelfBuild) return;
    let live = true;
    api
      .getBuildSandbox()
      .then((s) => {
        if (live) {
          setSandboxMode(s.mode);
          if (s.platform) setIsLinuxHost(s.platform === "linux");
        }
      })
      .catch(() => {
        if (live) setSandboxMode("none");
      });
    return () => {
      live = false;
    };
  }, [isSelfBuild]);
  const needsAck = isSelfBuild && !job.enabled && sandboxMode !== "bwrap";

  if (editing) return <JobForm existing={job} onDone={() => setEditing(false)} />;

  return (
    <div className="vs-card" data-testid="job-row" data-job-id={job.id} data-enabled={job.enabled} style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ flex: 1 }}>{job.name}</strong>
        {job.kind === "digest" && (
          <span className="vs-chip" data-testid="job-digest-chip" title="Writes one file into your vault; never sends anything">
            digest
          </span>
        )}
        <span className="vs-chip" data-testid="job-schedule-label">{describeSchedule(job.schedule)}</span>
        <span className="vs-chip">{job.approvalMode}</span>
        <label style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 13 }}>
          <input
            type="checkbox"
            data-testid="job-enable-toggle"
            checked={job.enabled}
            disabled={needsAck && !ackUnsandboxed}
            onChange={(e) => {
              setToggleErr(undefined);
              toggleJob(job, e.target.checked, needsAck && ackUnsandboxed).catch((err: unknown) => setToggleErr((err as Error).message));
            }}
          />
          {job.enabled ? "enabled" : "disabled"}
        </label>
      </div>
      {needsAck && (
        <div role="note" data-testid="job-unsandboxed-warning" style={{ marginTop: 6, fontSize: 12, color: "var(--danger)" }}>
          <p style={{ margin: "0 0 4px" }}>
            This computer has no build sandbox{isLinuxHost ? " (bubblewrap is not installed)" : " (bubblewrap, the build sandbox, exists on Linux only)"}. A self-build runs the agent&apos;s setup and tests as you,
            on a schedule, with no one watching: that code can read your files (including Vault Studio&apos;s settings and keys) and use the network.
          </p>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" data-testid="job-unsandboxed-ack" checked={ackUnsandboxed} onChange={(e) => setAckUnsandboxed(e.target.checked)} />
            I understand — allow this job to run without a sandbox
          </label>
        </div>
      )}
      {toggleErr && (
        <div role="alert" data-testid="job-toggle-error" style={{ marginTop: 6, fontSize: 12, color: "var(--danger)" }}>
          {toggleErr}
        </div>
      )}
      <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
        <button
          type="button"
          className="vs-link"
          data-testid="job-run-now"
          style={{ fontSize: 12 }}
          onClick={() => {
            setRunErr(undefined);
            // Open the run straight away: it shows "still working", then the result or the fix.
            runJobNow(job.id)
              .then((run) => viewRun({ run, name: job.name }))
              .catch((e: unknown) => setRunErr((e as Error).message));
          }}
        >
          Run now
        </button>
        <button type="button" className="vs-link" data-testid="job-edit" style={{ fontSize: 12 }} onClick={() => setEditing(true)}>Edit</button>
        <button type="button" className="vs-link" data-testid="job-history" style={{ fontSize: 12 }} onClick={() => setShowRuns((v) => !v)}>{showRuns ? "Hide history" : "History"}</button>
        <button
          type="button"
          className="vs-link"
          data-testid="job-delete"
          style={{ fontSize: 12, color: "var(--danger)" }}
          onClick={() => {
            if (window.confirm(`Delete job "${job.name}"?`)) void deleteJob(job.id);
          }}
        >
          Delete
        </button>
      </div>
      {runErr && (
        <div role="alert" data-testid="job-run-error" style={{ marginTop: 6, fontSize: 12, color: "var(--danger)" }}>
          {runErr}
        </div>
      )}
      {showRuns && (
        <div style={{ marginTop: 8, borderTop: "1px solid var(--border)", paddingTop: 6 }}>
          <RunHistory ownerKind="job" id={job.id} name={job.name} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------- webhooks --------------------------------- */

function curlExample(url: string, secret: string): string {
  return [
    `curl -X POST ${url} \\`,
    `  -H "Authorization: Bearer ${secret}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"title":"hello"}'`,
  ].join("\n");
}

function WebhookForm({ existing, onDone, onSecret }: { existing?: Webhook; onDone: () => void; onSecret: (id: string, secret: string) => void }) {
  const agents = useStore((s) => s.agents);
  const saveWebhook = useStore((s) => s.saveWebhook);

  const [name, setName] = useState(existing?.name ?? "");
  const [prompt, setPrompt] = useState(existing?.prompt ?? "Handle this payload:\n{{body}}");
  const [agent, setAgent] = useState(existing?.agent ?? agents[0]?.name ?? "");
  const [provider, setProvider] = useState(existing?.provider ?? "");
  const [model, setModel] = useState(existing?.model ?? "");
  const [approvalMode, setApprovalMode] = useState<UnattendedApprovalMode>(existing?.approvalMode ?? "trust-reads");
  const [rateLimitPerMin, setRateLimitPerMin] = useState(existing?.rateLimitPerMin ?? 10);
  const [err, setErr] = useState<string | undefined>();

  async function save() {
    if (!name.trim()) {
      setErr("name is required");
      return;
    }
    const body: WebhookInput = {
      name: name.trim(),
      prompt,
      ...(agent ? { agent } : {}),
      ...(provider ? { provider } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      approvalMode,
      rateLimitPerMin: Number(rateLimitPerMin) || 10,
    };
    try {
      const secret = await saveWebhook(body, existing?.id);
      if (secret) {
        // Secret is shown once; the caller surfaces it. We don't know the new id
        // here, so refresh happened in the store — surface via onSecret with "".
        onSecret("", secret);
      }
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="vs-card" data-testid="webhook-form" style={{ padding: 12, marginBottom: 12 }}>
      <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Name</label>
      <input className="vs-input" data-testid="webhook-name" value={name} onChange={(e) => setName(e.target.value)} />

      <label style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 8, display: "block" }}>
        Prompt <span style={{ color: "var(--text-faint)" }}>— use {"{{body}}"} or {"{{body.field}}"} for the POSTed JSON</span>
      </label>
      <textarea className="vs-textarea" rows={3} data-testid="webhook-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />

      <div style={{ marginTop: 8 }}>
        <TargetPickers
          agent={agent}
          provider={provider}
          model={model}
          idPrefix="webhook"
          onChange={(p) => {
            if (p.agent !== undefined) setAgent(p.agent);
            if (p.provider !== undefined) setProvider(p.provider);
            if (p.model !== undefined) setModel(p.model);
          }}
        />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Safety level</label>
          <select className="vs-select" data-testid="webhook-approval" value={approvalMode} onChange={(e) => setApprovalMode(e.target.value as UnattendedApprovalMode)}>
            {UNATTENDED_MODES.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Rate limit (per minute)</label>
          <input className="vs-input" type="number" min={1} data-testid="webhook-ratelimit" value={rateLimitPerMin} onChange={(e) => setRateLimitPerMin(Number(e.target.value))} />
        </div>
      </div>

      {err && <div style={{ color: "var(--danger)", marginTop: 8 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button type="button" className="vs-btn" data-testid="webhook-save" onClick={() => void save()}>Save webhook</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="webhook-cancel" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function WebhookRow({ webhook, revealedSecret }: { webhook: Webhook; revealedSecret?: string }) {
  const rotateWebhookSecret = useStore((s) => s.rotateWebhookSecret);
  const deleteWebhook = useStore((s) => s.deleteWebhook);
  const [editing, setEditing] = useState(false);
  const [showRuns, setShowRuns] = useState(false);
  // The freshly-created secret arrives via the `revealedSecret` prop AFTER this
  // row has mounted (the list refreshes first), so read it from the prop; a
  // rotate produces a new one locally. Either is shown once.
  const [rotated, setRotated] = useState<string | undefined>();
  const secret = rotated ?? revealedSecret;
  const url = `${window.location.origin}/api/hooks/${webhook.id}`;

  if (editing) return <WebhookForm existing={webhook} onDone={() => setEditing(false)} onSecret={(_id, s) => setRotated(s)} />;

  return (
    <div className="vs-card" data-testid="webhook-row" data-webhook-id={webhook.id} style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ flex: 1 }}>{webhook.name}</strong>
        <span className="vs-chip">{webhook.approvalMode}</span>
        <span className="vs-chip">{webhook.rateLimitPerMin}/min</span>
        <span className="vs-chip">{webhook.enabled ? "enabled" : "disabled"}</span>
      </div>
      <div style={{ marginTop: 6, fontSize: 12 }}>
        <div style={{ color: "var(--text-dim)" }}>Trigger URL</div>
        <code className="mono" data-testid="webhook-url" style={{ wordBreak: "break-all" }}>POST {url}</code>
      </div>
      {secret && (
        <div data-testid="webhook-secret" className="vs-card" style={{ padding: 8, marginTop: 8, borderLeft: "3px solid var(--accent)" }}>
          <div style={{ fontSize: 12, color: "var(--text-dim)" }}>Secret (shown once — copy it now):</div>
          <code className="mono" style={{ wordBreak: "break-all" }}>{secret}</code>
          <div style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 6 }}>Example:</div>
          <pre data-testid="webhook-curl" className="mono" style={{ whiteSpace: "pre-wrap", margin: 0, fontSize: 12 }}>{curlExample(url, secret)}</pre>
        </div>
      )}
      <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
        <button type="button" className="vs-link" data-testid="webhook-edit" style={{ fontSize: 12 }} onClick={() => setEditing(true)}>Edit</button>
        <button type="button" className="vs-link" data-testid="webhook-history" style={{ fontSize: 12 }} onClick={() => setShowRuns((v) => !v)}>{showRuns ? "Hide history" : "History"}</button>
        <button type="button" className="vs-link" data-testid="webhook-rotate" style={{ fontSize: 12 }} onClick={() => void rotateWebhookSecret(webhook.id).then(setRotated)}>Rotate secret</button>
        <button
          type="button"
          className="vs-link"
          data-testid="webhook-delete"
          style={{ fontSize: 12, color: "var(--danger)" }}
          onClick={() => {
            if (window.confirm(`Delete webhook "${webhook.name}"?`)) void deleteWebhook(webhook.id);
          }}
        >
          Delete
        </button>
      </div>
      {showRuns && (
        <div style={{ marginTop: 8, borderTop: "1px solid var(--border)", paddingTop: 6 }}>
          <RunHistory ownerKind="webhook" id={webhook.id} name={webhook.name} />
        </div>
      )}
    </div>
  );
}

/* ------------------------------- templates -------------------------------- */

/**
 * Wave 7 (#16): the built-in templates (the Morning brief and the five
 * digests). Creating one adds an ordinary job that is always DISABLED: the
 * user reads it in the list below, changes its schedule if they like, and
 * enables it there.
 */
function TemplatesCard() {
  const refreshAutomations = useStore((s) => s.refreshAutomations);
  const [templates, setTemplates] = useState<AutomationTemplate[] | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [created, setCreated] = useState<string | undefined>();

  useEffect(() => {
    let live = true;
    api
      .listTemplates()
      .then((t) => {
        if (live) setTemplates(t);
      })
      .catch((e: unknown) => {
        if (live) setErr(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, []);

  async function create(id: string): Promise<void> {
    setErr(undefined);
    try {
      await api.createFromTemplate(id);
      setCreated(id);
      await refreshAutomations();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <section data-testid="templates-section" style={{ marginBottom: 18 }} aria-labelledby="vs-tpl-head">
      <h3 id="vs-tpl-head" style={{ fontSize: 15, margin: "0 0 4px" }}>
        Templates
      </h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>
        Each creates a job that starts <strong>disabled</strong>. None of them sends anything: digests write one file into your vault, and a draft is only sent through an approval card.
      </p>
      {err && (
        <div role="alert" style={{ color: "var(--danger)", fontSize: 13, marginBottom: 6 }}>
          {err}
        </div>
      )}
      {!templates ? (
        <div style={{ color: "var(--text-faint)", fontSize: 13 }}>Loading…</div>
      ) : (
        <div className="vs-tpl-grid">
          {templates.map((t) => (
            <div key={t.id} className="vs-card vs-tpl" data-testid={`template-${t.id}`}>
              <strong>{t.name}</strong>
              <p>{t.description}</p>
              <div className="vs-tpl-foot">
                <span className="vs-chip">{describeSchedule(t.schedule)}</span>
                <span className="vs-chip">{t.approvalMode}</span>
                <span style={{ flex: 1 }} />
                <button type="button" className="vs-btn" data-testid={`template-create-${t.id}`} onClick={() => void create(t.id)}>
                  Create (disabled)
                </button>
              </div>
              {created === t.id && (
                <div role="status" data-testid={`template-created-${t.id}`} style={{ fontSize: 12, color: "var(--text-dim)" }}>
                  Created, disabled. Review it under Scheduled jobs and enable it there.
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* --------------------------------- page ----------------------------------- */

export function Automations() {
  const open = useStore((s) => s.automationsOpen);
  const loadError = useStore((s) => s.overlayErrors.automations);
  const setAutomations = useStore((s) => s.setAutomations);
  const jobs = useStore((s) => s.jobs);
  const webhooks = useStore((s) => s.webhooks);
  const [creatingJob, setCreatingJob] = useState(false);
  const [creatingWebhook, setCreatingWebhook] = useState(false);
  // The id->secret just created, so the matching row can reveal it once.
  const [newSecret, setNewSecret] = useState<string | undefined>();
  const [viewing, setViewing] = useState<Viewing | undefined>();
  const runsByOwner = useStore((s) => s.runsByOwner);
  // Keep the open viewer on the live record, so a running run fills in when it finishes.
  const liveViewing = viewing && {
    ...viewing,
    run: (runsByOwner[`${viewing.run.ownerKind}:${viewing.run.ownerId}`] ?? []).find((r) => r.id === viewing.run.id) ?? viewing.run,
  };

  const cardRef = useRef<HTMLDivElement>(null);
  useModalFocus(cardRef, open);
  useEffect(() => {
    if (!open) setViewing(undefined);
  }, [open]);
  if (!open) return null;

  return (
    <div className="vs-modal-backdrop" role="dialog" aria-modal="true" aria-label="Automations" data-testid="automations-page" onClick={() => setAutomations(false)}>
      <div ref={cardRef} className="vs-card vs-scroll vs-modal-card" style={{ width: "min(880px, 95vw)", maxHeight: "92vh", padding: 20 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ margin: 0, flex: 1, fontSize: 18 }}>Automations</h2>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="automations-close" onClick={() => setAutomations(false)}>Close</button>
        </div>

        <LoadError message={loadError} onRetry={() => setAutomations(true)} />

        <RunViewContext.Provider value={setViewing}>
        {liveViewing && <RunViewer viewing={liveViewing} onBack={() => setViewing(undefined)} />}
        {/* Hidden, not unmounted, while a result is open, so half-filled forms survive Back. */}
        <div hidden={Boolean(liveViewing)}>
        <LatestResults jobs={jobs} />

        <TemplatesCard />

        {/* Scheduled jobs */}
        <section data-testid="jobs-section">
          <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
            <h3 style={{ fontSize: 15, margin: 0, flex: 1 }}>Scheduled jobs</h3>
            <button type="button" className="vs-btn" data-testid="job-new" onClick={() => setCreatingJob((v) => !v)}>+ New job</button>
          </div>
          {creatingJob && <JobForm onDone={() => setCreatingJob(false)} />}
          {!loadError && jobs.length === 0 && !creatingJob && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No jobs yet. Click + New job to make one. It starts switched off.</div>}
          {jobs.map((j) => (
            <JobRow key={j.id} job={j} />
          ))}
        </section>

        {/* Webhooks */}
        <section data-testid="webhooks-section" style={{ marginTop: 18 }}>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
            <h3 style={{ fontSize: 15, margin: 0, flex: 1 }}>Webhooks</h3>
            <button type="button" className="vs-btn" data-testid="webhook-new" onClick={() => setCreatingWebhook((v) => !v)}>+ New webhook</button>
          </div>
          {creatingWebhook && (
            <WebhookForm
              onDone={() => setCreatingWebhook(false)}
              onSecret={(_id, s) => setNewSecret(s)}
            />
          )}
          {!loadError && webhooks.length === 0 && !creatingWebhook && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No webhooks yet. Click + New webhook to let another program start a job here.</div>}
          {webhooks.map((w, i) => (
            // Reveal the freshly created secret on the newest webhook row once.
            <WebhookRow key={w.id} webhook={w} revealedSecret={i === webhooks.length - 1 ? newSecret : undefined} />
          ))}
        </section>

        {/* Edition 3 (package C): the old dashboard's one-click commands. */}
        <LegacyCommands />
        </div>
        </RunViewContext.Provider>
      </div>
    </div>
  );
}
