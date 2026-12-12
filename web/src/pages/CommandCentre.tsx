/**
 * web/src/pages/CommandCentre.tsx — the Command Centre top-level view (phase 3,
 * item 6): one operating picture for everything that runs.
 *
 * Cards: the KILL SWITCH (pause all automations + builds, with a confirm), a
 * New build form (project, engine, task), the build queue + last 5 runs,
 * build engines (readiness checked ON DEMAND — the Strands check is a real
 * model call, so it never runs just because the view opened), projects (S3:
 * Add / Edit / Remove for any of the user's own repositories, and still
 * registering "Vault Studio itself" from its template), the self-build backlog (add, prioritise,
 * remove) and automations with their next fire (incl. creating a DISABLED
 * self-build job).
 *
 * Package F (§7 fix 3): the Providers, Agent CLIs, Lessons and Usage cards
 * repeated Settings, the CLI view and the Lessons/Usage overlays, so they are
 * one compact Status strip of links to those real pages. Fix 4: every style
 * lives in styles.css (.vs-cc-*), so spacing is tuned in one place.
 *
 * Live: build changes arrive as nudges on BUILD_STREAM and automation runs on
 * AUTOMATION_STREAM, both over the tab's single shared SSE stream; the view
 * re-reads the API on each nudge (the nudge carries no content).
 *
 * Rendered in place of the chat workspace (not a modal), so it has no close
 * button. Every control has a visible or programmatic label.
 *
 * Wave 4 (#6): the OLD Command Centre's operating picture (summary tiles,
 * domain cards, saved commands) is merged in at the top (OperatingPicture);
 * the build controls above stay below it, unchanged.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  AUTOMATION_STREAM,
  BUILD_RUNNING_STATES,
  BUILD_STREAM,
  type AutomationJob,
  type BacklogItem,
  type Build,
  type BuildProject,
  type EnginePreflight,
  type ProjectTemplate,
} from "@shared/types";
import { nextRun } from "@shared/cron";
import { api } from "../api/client";
import { useStore } from "../store";
import { activeProjectOf, preselectedProjectId } from "../lib/projects";
import { QuickLaunchDock } from "../components/QuickLaunchDock";
import { SectionIntro } from "../components/SectionIntro";
import { ConfirmDialog, Field, OpsCard, StatusChip, useStreamNudges } from "../components/ops";
import { OperatingPicture } from "../components/OperatingPicture";
import { ProjectManager } from "../components/ProjectEditor";

type Engine = { id: string; label: string; preflight?: EnginePreflight };

/** Status text class: dim when fine, danger when not. */
const tone = (ok: boolean): string => (ok ? "vs-cc-muted" : "vs-cc-err");

/** Error text for the UI, with the server's remedy when it sent one. */
function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/* ------------------------------ kill switch ------------------------------ */

function KillSwitchCard({ engaged, onChange }: { engaged: boolean; onChange: (v: boolean) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function apply() {
    setConfirming(false);
    try {
      onChange(await api.setKillSwitch(!engaged));
      setErr(undefined);
    } catch (e) {
      setErr(errMessage(e));
    }
  }
  return (
    <section
      aria-label="Kill switch"
      data-testid="cc-kill-switch"
      data-engaged={engaged ? "true" : "false"}
      className="vs-card vs-cc-kill"
    >
      <div className="vs-cc-grow">
        <strong data-testid="cc-kill-state">{engaged ? "Everything is paused" : "Automations and builds are running normally"}</strong>
        <div className="vs-cc-muted">
          {engaged
            ? "Scheduled jobs, webhooks, self-build and new builds are refused until you resume. A build that was running when you paused was cancelled."
            : "The kill switch pauses every automation (including self-build) and refuses new builds."}
        </div>
        {err && <div role="alert" className="vs-cc-err">{err}</div>}
      </div>
      <button
        type="button"
        className={engaged ? "vs-btn vs-cc-kill-toggle" : "vs-btn-danger vs-btn vs-cc-kill-toggle"}
        data-testid="cc-kill-toggle"
        aria-pressed={engaged}
        onClick={() => setConfirming(true)}
      >
        {engaged ? "Resume everything" : "Pause everything"}
      </button>
      <ConfirmDialog
        open={confirming}
        testId="cc-kill-confirm"
        title={engaged ? "Resume automations and builds?" : "Pause all automations and builds?"}
        confirmLabel={engaged ? "Resume" : "Pause everything"}
        tone={engaged ? "normal" : "danger"}
        onConfirm={() => void apply()}
        onCancel={() => setConfirming(false)}
      >
        {engaged
          ? "Scheduled jobs start firing again at their next time (missed fires are not caught up), and new builds can be queued."
          : "No scheduled job, webhook or self-build will run, new builds are refused, and a build that is running now is cancelled (its branch is kept)."}
      </ConfirmDialog>
    </section>
  );
}

/* ------------------------------- new build ------------------------------- */

function NewBuildCard({ projects, engines, onQueued }: { projects: BuildProject[]; engines: Engine[]; onQueued: () => void }) {
  const ids = { project: useId(), engine: useId(), title: useId(), desc: useId() };
  const openBuild = useStore((s) => s.openBuild);
  const [projectId, setProjectId] = useState("");
  const [engine, setEngine] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; buildId?: string } | undefined>();

  // The active project (left menu) is the one a new build starts in, when builds are set up for it.
  const activeBuildId = useStore((s) => activeProjectOf(s.projects ?? [], s.activeProjectKey)?.build?.id);

  // Default the selects once data arrives (project's own engine preferred).
  // The active project is applied once each time it arrives or changes, so
  // a later choice in the select stays when the lists are read again.
  const appliedActive = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (activeBuildId === undefined) appliedActive.current = undefined;
    const follow = activeBuildId !== appliedActive.current && projects.some((p) => p.id === activeBuildId);
    if (follow) appliedActive.current = activeBuildId;
    setProjectId((current) => (follow ? activeBuildId! : current || preselectedProjectId(projects, activeBuildId)));
  }, [projects, activeBuildId]);
  useEffect(() => {
    const preferred = projects.find((p) => p.id === projectId)?.engine;
    if (preferred && engines.some((e) => e.id === preferred)) setEngine(preferred);
    else if (!engine && engines[0]) setEngine(engines[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, engines]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!projectId || !title.trim()) {
      setResult({ ok: false, text: "Choose a project and describe the task." });
      return;
    }
    setBusy(true);
    let queued: Build | undefined;
    try {
      queued = await api.queueBuild({ projectId, title: title.trim(), ...(description.trim() ? { description: description.trim() } : {}), ...(engine ? { engine } : {}) });
      await api.runBuild(queued.id);
      setResult({ ok: true, text: `Build ${queued.id} started.`, buildId: queued.id });
      setTitle("");
      setDescription("");
    } catch (err) {
      // A refused start leaves the build queued; say so in plain words.
      const base = errMessage(err);
      setResult({ ok: false, text: queued ? `Queued ${queued.id}, but it did not start: ${base}` : base, ...(queued ? { buildId: queued.id } : {}) });
    } finally {
      setBusy(false);
      onQueued();
    }
  }

  return (
    <OpsCard title="New build" testId="cc-new-build">
      {projects.length === 0 ? (
        <p className="vs-cc-muted">Register a project first (see Projects).</p>
      ) : (
        <form onSubmit={(e) => void submit(e)} aria-label="New build">
          <div className="vs-cc-pair">
            <Field label="Project" htmlFor={ids.project}>
              <select id={ids.project} className="vs-select" data-testid="cc-new-build-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Engine" htmlFor={ids.engine}>
              <select id={ids.engine} className="vs-select" data-testid="cc-new-build-engine" value={engine} onChange={(e) => setEngine(e.target.value)}>
                {engines.map((en) => (
                  <option key={en.id} value={en.id}>{en.label}</option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Task" htmlFor={ids.title}>
            <input id={ids.title} className="vs-input" data-testid="cc-new-build-title" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Add a dark mode switch to Settings" />
          </Field>
          <Field label="Details (optional)" htmlFor={ids.desc}>
            <textarea id={ids.desc} className="vs-textarea" rows={2} data-testid="cc-new-build-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="vs-cc-row-actions">
            <button type="submit" className="vs-btn" data-testid="cc-new-build-submit" disabled={busy}>
              {busy ? "Starting…" : "Queue and run"}
            </button>
            {result && (
              <span role="status" data-testid="cc-new-build-result" className={tone(result.ok)}>
                {result.text}
              </span>
            )}
            {result?.buildId && (
              <button type="button" className="vs-link vs-cc-linkbtn" data-testid="cc-new-build-open" onClick={() => openBuild(result.buildId)}>
                Open in Projects
              </button>
            )}
          </div>
        </form>
      )}
    </OpsCard>
  );
}

/* ------------------------------ build queue ------------------------------ */

function BuildRow({ b, projects }: { b: Build; projects: BuildProject[] }) {
  const openBuild = useStore((s) => s.openBuild);
  const projectName = projects.find((p) => p.id === b.projectId)?.name ?? b.projectId;
  return (
    <li data-testid="cc-build-row" data-build-id={b.id} className="vs-cc-build-row">
      <StatusChip status={b.status} testId={`cc-build-status-${b.id}`} />
      <button
        type="button"
        className="vs-link vs-cc-linkbtn vs-cc-build-link"
        aria-label={`Open build ${b.title} (${b.status}) in Projects`}
        onClick={() => openBuild(b.id)}
      >
        {b.title}
      </button>
      <span className="vs-cc-note">{projectName} · {b.engine}</span>
    </li>
  );
}

function BuildsCard({ builds, projects }: { builds: Build[]; projects: BuildProject[] }) {
  const active = builds.filter((b) => b.status === "queued" || BUILD_RUNNING_STATES.includes(b.status));
  const recent = builds.filter((b) => !active.includes(b)).slice(0, 5);
  return (
    <OpsCard title="Builds" testId="cc-builds">
      <h4 className="vs-cc-subhead">Queue ({active.length})</h4>
      {active.length === 0 ? <p className="vs-cc-muted vs-cc-gap-below">Nothing queued or running. Use New build above to start one.</p> : (
        <ul className="vs-cc-list" data-testid="cc-build-queue">{active.map((b) => <BuildRow key={b.id} b={b} projects={projects} />)}</ul>
      )}
      <h4 className="vs-cc-subhead vs-cc-subhead-gap">Last runs</h4>
      {recent.length === 0 ? <p className="vs-cc-muted">No finished builds yet. They show here once a build ends.</p> : (
        <ul className="vs-cc-list" data-testid="cc-build-recent">{recent.map((b) => <BuildRow key={b.id} b={b} projects={projects} />)}</ul>
      )}
    </OpsCard>
  );
}

/* ------------------------------- status strip ----------------------------- */

/**
 * Package F (§7 fix 3): one quiet line in place of the Providers, Agent CLIs,
 * Lessons and Usage cards, each of which repeated a real page. The provider
 * count comes from the loaded config; everything else is a link.
 */
function StatusStrip() {
  const config = useStore((s) => s.config);
  const setSettings = useStore((s) => s.setSettings);
  const setView = useStore((s) => s.setView);
  const setLessons = useStore((s) => s.setLessons);
  const setUsage = useStore((s) => s.setUsage);
  const providers = Object.keys(config?.providers ?? {}).length;
  const links: { id: string; label: string; detail?: string; onClick: () => void }[] = [
    { id: "providers", label: "Providers", detail: providers === 0 ? "none configured" : `${providers} configured${config?.defaultProvider ? ` · default ${config.defaultProvider}` : ""}`, onClick: () => setSettings(true) },
    { id: "clis", label: "Agent CLIs", onClick: () => setView("cli") },
    { id: "lessons", label: "Lessons", onClick: () => setLessons(true) },
    { id: "usage", label: "Usage", onClick: () => setUsage(true) },
  ];
  return (
    <nav aria-label="Status" className="vs-cc-status" data-testid="cc-status-strip">
      <span className="vs-eyebrow">Status</span>
      {links.map((l) => (
        <span key={l.id} className="vs-cc-status-item">
          <button type="button" className="vs-link vs-cc-linkbtn" data-testid={`cc-status-${l.id}`} onClick={l.onClick}>
            {l.label}
          </button>
          {l.detail && <span className="vs-cc-note">{l.detail}</span>}
        </span>
      ))}
    </nav>
  );
}

/* ------------------------------ build engines ---------------------------- */

function EnginesCard({ engines }: { engines: Engine[] }) {
  const [checked, setChecked] = useState<Engine[] | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function check() {
    setBusy(true);
    setErr(undefined);
    try {
      setChecked(await api.listEngines(true));
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const rows = checked ?? engines;
  return (
    <OpsCard
      title="Build engines"
      testId="cc-engines"
      actions={<button type="button" className="vs-btn-ghost vs-btn" data-testid="cc-engines-check" disabled={busy} onClick={() => void check()}>{busy ? "Checking…" : "Check readiness"}</button>}
    >
      {!checked && <p className="vs-cc-muted vs-flush-top">Readiness is checked on demand (some checks make a real model call).</p>}
      {err && <div role="alert" className="vs-cc-err">{err}</div>}
      <ul className="vs-cc-list">
        {rows.map((e) => (
          <li key={e.id} data-testid={`cc-engine-${e.id}`} className="vs-cc-item">
            <div className="vs-cc-item-head">
              <strong>{e.label}</strong>
              <span className="vs-chip mono">{e.id}</span>
              {checked && e.preflight && <span className="vs-chip" data-testid={`cc-engine-ready-${e.id}`}>{e.preflight.ok ? "ready" : "not ready"}</span>}
            </div>
            {checked && e.preflight && !e.preflight.ok && (
              <div className="vs-cc-note">
                {e.preflight.reason}
                {e.preflight.remedy ? ` — ${e.preflight.remedy}` : ""}
              </div>
            )}
          </li>
        ))}
      </ul>
    </OpsCard>
  );
}

/* -------------------------------- projects ------------------------------- */

function ProjectsCard({ projects, engines, onChanged }: { projects: BuildProject[]; engines: Engine[]; onChanged: () => void }) {
  const ids = { repo: useId(), branch: useId(), engine: useId() };
  const [templates, setTemplates] = useState<ProjectTemplate[]>([]);
  const [repoPath, setRepoPath] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [engine, setEngine] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  useEffect(() => {
    api.listProjectTemplates().then(setTemplates).catch(() => setTemplates([]));
  }, []);
  const template = templates[0];

  async function register(e: FormEvent) {
    e.preventDefault();
    if (!template) return;
    try {
      const r = await api.registerTemplate(template.id, {
        repoPath: repoPath.trim(),
        ...(baseBranch.trim() ? { baseBranch: baseBranch.trim() } : {}),
        ...(engine ? { engine } : {}),
      });
      setMsg({ ok: true, text: `Registered "${r.project.name}"; ${r.items.length} starter backlog item(s) added.` });
      onChanged();
    } catch (err) {
      setMsg({ ok: false, text: errMessage(err) });
    }
  }

  return (
    <OpsCard title="Projects" testId="cc-projects">
      {/* S3: any of the user's own repositories, with Edit / Remove on each row. */}
      <ProjectManager projects={projects} engines={engines} prefix="cc" onChanged={onChanged} />
      {/* Fix round F1 (n3): say plainly what the command check is — and is not. */}
      <p className="vs-cc-note vs-cc-typo-note" data-testid="cc-typo-guard-note">
        The check on setup/verify commands is a typo guard, not a security boundary: it stops obvious mistakes (shell -c, sudo, git push), not
        code that the tests themselves run.
      </p>
      {template && (
        <form onSubmit={(e) => void register(e)} aria-label={`Register ${template.name}`} className="vs-cc-template-form">
          <div className="vs-cc-template-lede">
            Or register <strong>{template.name}</strong>: {template.description}
          </div>
          <Field label="Path to your checkout (absolute, under a workspace root)" htmlFor={ids.repo}>
            <input id={ids.repo} className="vs-input mono" data-testid="cc-template-repo" value={repoPath} onChange={(e) => setRepoPath(e.target.value)} />
          </Field>
          <div className="vs-cc-pair">
            <Field label={`Base branch (default ${template.defaults.baseBranch})`} htmlFor={ids.branch}>
              <input id={ids.branch} className="vs-input mono" value={baseBranch} onChange={(e) => setBaseBranch(e.target.value)} />
            </Field>
            <Field label="Engine" htmlFor={ids.engine}>
              <select id={ids.engine} className="vs-select" value={engine} onChange={(e) => setEngine(e.target.value)}>
                <option value="">default ({template.defaults.engine})</option>
                {engines.map((en) => <option key={en.id} value={en.id}>{en.label}</option>)}
              </select>
            </Field>
          </div>
          <button type="submit" className="vs-btn-ghost vs-btn" data-testid="cc-template-register" disabled={!repoPath.trim()}>
            Register project
          </button>
          {msg && <div role="status" className={tone(msg.ok)}>{msg.text}</div>}
        </form>
      )}
    </OpsCard>
  );
}

/* --------------------------------- backlog ------------------------------- */

function BacklogCard({ projects }: { projects: BuildProject[] }) {
  const ids = { project: useId(), title: useId(), priority: useId() };
  const [projectId, setProjectId] = useState("");
  const [items, setItems] = useState<BacklogItem[]>([]);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(50);
  const [err, setErr] = useState<string | undefined>();
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(projects[0].id);
  }, [projects, projectId]);
  const load = useCallback(() => {
    if (!projectId) return;
    api.listBacklog(projectId).then(setItems).catch((e) => setErr(errMessage(e)));
  }, [projectId]);
  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      setErr(undefined);
    } catch (e) {
      setErr(errMessage(e));
    }
    load();
  }

  if (projects.length === 0) {
    return (
      <OpsCard title="Self-build backlog" testId="cc-backlog">
        <p className="vs-cc-muted">Register a project to keep a backlog for it.</p>
      </OpsCard>
    );
  }
  return (
    <OpsCard title="Self-build backlog" testId="cc-backlog">
      <Field label="Project" htmlFor={ids.project}>
        <select id={ids.project} className="vs-select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </Field>
      <form
        aria-label="Add backlog item"
        className="vs-cc-inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          void act(() => api.createBacklogItem({ projectId, title: title.trim(), priority })).then(() => setTitle(""));
        }}
      >
        <div className="vs-cc-grow">
          <Field label="New item" htmlFor={ids.title}>
            <input id={ids.title} className="vs-input" data-testid="cc-backlog-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          </Field>
        </div>
        <div className="vs-cc-field-priority">
          <Field label="Priority" htmlFor={ids.priority}>
            <input id={ids.priority} type="number" min={0} max={100} className="vs-input" value={priority} onChange={(e) => setPriority(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} />
          </Field>
        </div>
        <button type="submit" className="vs-btn-ghost vs-btn vs-cc-form-btn" data-testid="cc-backlog-add">Add</button>
      </form>
      {err && <div role="alert" className="vs-cc-err">{err}</div>}
      <ol className="vs-cc-list" data-testid="cc-backlog-list" aria-label="Backlog in pick order">
        {items.map((it) => (
          <li key={it.id} data-testid="cc-backlog-item" className="vs-cc-backlog-item">
            <span className="vs-chip" title="priority">{it.priority}</span>
            <span className="vs-cc-backlog-title">{it.title}</span>
            <span className="vs-chip">{it.status}</span>
            {it.status === "queued" && (
              <>
                <button type="button" className="vs-btn-ghost vs-btn" aria-label={`Raise priority of ${it.title}`} onClick={() => void act(() => api.updateBacklogItem(it.id, { priority: Math.min(100, it.priority + 10) }))}>↑</button>
                <button type="button" className="vs-btn-ghost vs-btn" aria-label={`Lower priority of ${it.title}`} onClick={() => void act(() => api.updateBacklogItem(it.id, { priority: Math.max(0, it.priority - 10) }))}>↓</button>
              </>
            )}
            <button type="button" className="vs-btn-danger vs-btn" aria-label={`Remove ${it.title}`} onClick={() => void act(() => api.deleteBacklogItem(it.id))}>Remove</button>
          </li>
        ))}
      </ol>
      {items.length === 0 && <p className="vs-cc-muted">Backlog is empty. Click Add to write the first task.</p>}
    </OpsCard>
  );
}

/* ------------------------------ automations ------------------------------ */

function describeNext(job: AutomationJob, killed: boolean): string {
  if (!job.enabled) return "disabled";
  if (killed) return "paused (kill switch)";
  try {
    const n = nextRun(job.schedule, new Date());
    return n ? `next ${n.toLocaleString()}` : "no future fire";
  } catch {
    return "invalid schedule";
  }
}

function AutomationsCard({ jobs, projects, killed, onChanged }: { jobs: AutomationJob[]; projects: BuildProject[]; killed: boolean; onChanged: () => void }) {
  const ids = { project: useId(), every: useId() };
  const [projectId, setProjectId] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  // Finding 2 (2026-10-24): the job is created OFF; say where it is turned on and offer the way there.
  const setAutomations = useStore((s) => s.setAutomations);
  const [created, setCreated] = useState(false);
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(projects[0].id);
  }, [projects, projectId]);

  async function createSelfBuild(e: FormEvent) {
    e.preventDefault();
    const project = projects.find((p) => p.id === projectId);
    if (!project) return;
    try {
      // Jobs are always created DISABLED; the operator enables it in Automations.
      await api.createJob({
        name: `Self-build: ${project.name}`,
        prompt: "",
        kind: "self-build",
        projectId: project.id,
        schedule: { kind: "every", minutes: Math.max(1, minutes) },
        approvalMode: "trust-reads",
      });
      setMsg({ ok: true, text: "Created, switched OFF. Turn it on in Automations: on a host with no build sandbox you tick \"I understand\" first, then switch it on and press Run now." });
      setCreated(true);
      onChanged();
    } catch (err) {
      setMsg({ ok: false, text: errMessage(err) });
    }
  }

  return (
    <OpsCard title="Automations" testId="cc-automations">
      {jobs.length === 0 ? <p className="vs-cc-muted vs-flush-top">No scheduled jobs.</p> : (
        <ul className="vs-cc-list">
          {jobs.map((j) => (
            <li key={j.id} data-testid={`cc-job-${j.id}`} className="vs-cc-job">
              <strong className="vs-cc-grow">{j.name}</strong>
              <span className="vs-chip">{j.kind}</span>
              <span className="vs-chip" data-testid={`cc-job-next-${j.id}`}>{describeNext(j, killed)}</span>
            </li>
          ))}
        </ul>
      )}
      {projects.length > 0 && (
        <form onSubmit={(e) => void createSelfBuild(e)} aria-label="Create self-build job" className="vs-cc-inline-form vs-cc-inline-form-gap">
          <div className="vs-cc-grow">
            <Field label="Self-build project" htmlFor={ids.project}>
              <select id={ids.project} className="vs-select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
          </div>
          <div className="vs-cc-field-every">
            <Field label="Every (min)" htmlFor={ids.every}>
              <input id={ids.every} type="number" min={1} className="vs-input" value={minutes} onChange={(e) => setMinutes(Number(e.target.value) || 60)} />
            </Field>
          </div>
          <button type="submit" className="vs-btn-ghost vs-btn vs-cc-form-btn" data-testid="cc-selfbuild-create" title="Creates the job switched off; you turn it on in Automations">Create job (off)</button>
        </form>
      )}
      {msg && (
        <div role="status" className={tone(msg.ok)}>
          {msg.text}
          {msg.ok && created && (
            <>
              {" "}
              <button type="button" className="vs-link" data-testid="cc-selfbuild-open-automations" onClick={() => setAutomations(true)}>
                Open Automations
              </button>
            </>
          )}
        </div>
      )}
    </OpsCard>
  );
}

/* ---------------------------------- view --------------------------------- */

export function CommandCentre() {
  const config = useStore((s) => s.config);
  const jobs = useStore((s) => s.jobs);
  const refreshAutomations = useStore((s) => s.refreshAutomations);
  const [killed, setKilled] = useState<boolean>(config?.killSwitch === true);
  const [builds, setBuilds] = useState<Build[]>([]);
  const [projects, setProjects] = useState<BuildProject[]>([]);
  const [engines, setEngines] = useState<Engine[]>([]);
  const [loadErr, setLoadErr] = useState<string | undefined>();
  const [automationError, setAutomationError] = useState<string | undefined>();
  const loadAutomations = useCallback(() => {
    void refreshAutomations().then(() => setAutomationError(undefined)).catch((error) => setAutomationError(errMessage(error)));
  }, [refreshAutomations]);

  const loadBuilds = useCallback(() => {
    api.listBuilds().then(setBuilds).catch((e) => setLoadErr(errMessage(e)));
  }, []);
  const loadProjects = useCallback(() => {
    api.listBuildProjects().then(setProjects).catch((e) => setLoadErr(errMessage(e)));
  }, []);
  useEffect(() => {
    loadBuilds();
    loadProjects();
    api.listEngines(false).then(setEngines).catch((e) => setLoadErr(errMessage(e)));
    api.getKillSwitch().then(setKilled).catch(() => undefined);
    loadAutomations();
  }, [loadBuilds, loadProjects, loadAutomations]);

  // Live: each build nudge re-reads the list; an automation run re-reads jobs.
  useStreamNudges(BUILD_STREAM, loadBuilds);
  useStreamNudges(AUTOMATION_STREAM, loadAutomations);

  return (
    <section aria-label="Command Centre" data-testid="command-centre-view" className="vs-scroll vs-cc-view">
      <h2 className="vs-cc-title">Command Centre</h2>
      {/* Wave 1 (#2): what this view is for. */}
      <SectionIntro view="command-centre" />
      {/* Wave 4 (#6): the operating picture and saved commands, above the build controls. */}
      <OperatingPicture />
      {/* Package F (§7 fix 3): Providers, CLIs, Lessons and Usage as links, not cards. */}
      <StatusStrip />
      <h3 className="vs-cc-build-heading">Build loop controls</h3>
      {loadErr && <div role="alert" className="vs-cc-err vs-cc-gap-below">Could not load builds: {loadErr}</div>}
      {automationError && <div role="alert" className="vs-cc-err vs-cc-gap-below">Could not load automations: {automationError}</div>}
      <KillSwitchCard engaged={killed} onChange={setKilled} />
      <div className="vs-cc-grid">
        <NewBuildCard projects={projects} engines={engines} onQueued={loadBuilds} />
        <BuildsCard builds={builds} projects={projects} />
        <EnginesCard engines={engines} />
        <ProjectsCard projects={projects} engines={engines} onChanged={loadProjects} />
        <BacklogCard projects={projects} />
        <AutomationsCard jobs={jobs} projects={projects} killed={killed} onChanged={loadAutomations} />
      </div>
      {/* Edition 3 (package C): the quick-launch dock, sticky at the foot of this view. */}
      <QuickLaunchDock />
    </section>
  );
}
