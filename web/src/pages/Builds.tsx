/**
 * web/src/pages/Builds.tsx — the Builds top-level view (phase 3, item 7).
 * Wave 3 (#10b): this was the "CI Engine" view; it is renamed "Builds" so
 * that "CI Engine" names capture + mining again (pages/CiEngine.tsx).
 *
 * Left: every build, filterable by state group, project and text. Right: the
 * selected build — status, plan, summary, the full timeline (each model /
 * tool / verify / git / review step the runner recorded), the files changed
 * with a unified diff viewer, the verify output, the reviewer's verdict and
 * any error — plus the human actions: Run / Cancel for a queued build, Accept
 * / Reject for a ready one, Re-run for a finished one. Each consequential
 * action goes through a confirm dialog. An accept the server refuses (409:
 * the base checkout is dirty or on another branch, or the merge would
 * conflict) is explained in plain words; the build stays ready.
 *
 * Live: nudges on BUILD_STREAM (the tab's shared SSE stream) re-read the list
 * and, when it is the selected build, its detail + diff. Rendered in place of
 * the chat workspace (not a modal).
 *
 * S3: a Projects card above the list registers any of the user's own git
 * repositories (components/ProjectEditor.tsx), with Edit / Remove per row.
 */
import { Fragment, useCallback, useEffect, useId, useMemo, useState } from "react";
import { BUILD_RUNNING_STATES, BUILD_STREAM, type Build, type BuildEvent, type BuildProject, type BuildStatus } from "@shared/types";
import { api, ApiError } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { ConfirmDialog, Field, OpsCard, StatusChip, useStreamNudges } from "../components/ops";
import { ProjectManager } from "../components/ProjectEditor";

const muted = { color: "var(--text-dim)", fontSize: 13 } as const;
const errText = { color: "var(--danger)", fontSize: 13 } as const;
const pre = {
  background: "var(--bg-inset)",
  border: "1px solid var(--border)",
  borderRadius: 6,
  padding: "8px 10px",
  margin: 0,
  maxHeight: 320,
  overflow: "auto",
  fontSize: 12.5,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
} as const;

type Filter = "all" | "active" | "ready" | "finished";
const FILTERS: { id: Filter; label: string; match: (s: BuildStatus) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "active", label: "Queued / running", match: (s) => s === "queued" || BUILD_RUNNING_STATES.includes(s) },
  { id: "ready", label: "Ready for review", match: (s) => s === "ready" },
  { id: "finished", label: "Finished", match: (s) => ["accepted", "rejected", "failed", "cancelled"].includes(s) },
];
const FINISHED: BuildStatus[] = ["accepted", "rejected", "failed", "cancelled"];

/* ------------------------------ diff parsing ----------------------------- */

export interface FileDiff {
  path: string;
  lines: string[];
  added: number;
  removed: number;
}

/** Split a `git diff` into one section per file (path from the `+++ b/` / `diff --git` header). */
export function splitDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      // "diff --git a/x b/x" — take the b/ side; refined by "+++ b/" below.
      const m = / b\/(.+)$/.exec(line);
      cur = { path: m?.[1] ?? line.slice(11), lines: [line], added: 0, removed: 0 };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("+++ b/")) cur.path = line.slice(6);
    else if (line.startsWith("+") && !line.startsWith("+++")) cur.added++;
    else if (line.startsWith("-") && !line.startsWith("---")) cur.removed++;
    cur.lines.push(line);
  }
  return files;
}

function lineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@") || line.startsWith("diff --git") || line.startsWith("index ") || line.startsWith("new file") || line.startsWith("deleted file")) return "meta";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "";
}

function DiffViewer({ diff }: { diff: string }) {
  const files = useMemo(() => splitDiff(diff), [diff]);
  if (!diff.trim()) return <p style={muted}>No committed changes to show.</p>;
  return (
    <div data-testid="ci-diff">
      <ul style={{ listStyle: "none", margin: "0 0 8px", padding: 0 }} aria-label="Files changed">
        {files.map((f) => (
          <li key={f.path} style={{ fontSize: 13 }}>
            <a href={`#ci-file-${encodeURIComponent(f.path)}`} className="mono">{f.path}</a>{" "}
            <span style={{ color: "var(--ok)" }} aria-label={`${f.added} lines added`}>+{f.added}</span>{" "}
            <span style={{ color: "var(--danger)" }} aria-label={`${f.removed} lines removed`}>−{f.removed}</span>
          </li>
        ))}
      </ul>
      {files.map((f) => (
        <details key={f.path} open id={`ci-file-${encodeURIComponent(f.path)}`} data-testid="ci-diff-file" data-path={f.path} className="vs-card" style={{ marginBottom: 8, padding: "6px 10px" }}>
          <summary className="mono" style={{ cursor: "pointer", fontSize: 13 }}>{f.path}</summary>
          {/* Lines keep their +/- prefix so the change is readable without colour. */}
          <div className="vs-diff" role="region" aria-label={`Diff of ${f.path}`} style={{ marginTop: 6, overflowX: "auto" }}>
            {f.lines.map((l, i) => (
              <div key={i} className={lineClass(l)}>{l || "\u00a0"}</div>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}

/* -------------------------------- timeline ------------------------------- */

const KIND_LABEL: Record<BuildEvent["kind"], string> = {
  state: "state",
  engine: "model",
  tool: "tool",
  verify: "verify",
  git: "git",
  review: "review",
  error: "error",
  note: "note",
};

function Timeline({ events }: { events: BuildEvent[] }) {
  if (events.length === 0) return <p style={muted}>No events yet.</p>;
  return (
    <ol data-testid="ci-timeline" style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Build timeline">
      {events.map((e, i) => (
        <li key={i} data-kind={e.kind} style={{ display: "grid", gridTemplateColumns: "84px 64px 1fr", gap: 8, padding: "3px 0", borderBottom: "1px solid var(--border)", fontSize: 13 }}>
          <time dateTime={e.at} style={{ color: "var(--text-faint)" }} className="mono">{new Date(e.at).toLocaleTimeString()}</time>
          <span className="vs-chip" style={{ justifySelf: "start", color: e.kind === "error" ? "var(--danger)" : undefined }}>{KIND_LABEL[e.kind]}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{e.message}</div>
            {e.data !== undefined && (
              <details>
                <summary style={{ cursor: "pointer", color: "var(--text-dim)", fontSize: 12 }}>details</summary>
                <pre style={{ ...pre, maxHeight: 200 }}>{typeof e.data === "string" ? e.data : JSON.stringify(e.data, null, 2)}</pre>
              </details>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/* --------------------------------- actions ------------------------------- */

type Action = "run" | "cancel" | "accept" | "reject" | "rerun";

const CONFIRM: Record<Action, { title: string; body: (b: Build) => string; label: string; tone: "danger" | "normal" }> = {
  run: { title: "Start this build?", body: (b) => `The ${b.engine} engine runs in a fresh worktree on ${b.branch}.`, label: "Start", tone: "normal" },
  cancel: { title: "Cancel this build?", body: () => "A running engine is stopped; the build ends as cancelled.", label: "Cancel build", tone: "danger" },
  accept: {
    title: "Accept and merge?",
    body: (b) => `${b.branch} is merged into ${b.baseBranch} in your checkout, only if that checkout is clean. Nothing is pushed.`,
    label: "Accept and merge",
    tone: "normal",
  },
  reject: { title: "Reject this build?", body: (b) => `The worktree is removed. The branch ${b.branch} is kept as a record; nothing is merged.`, label: "Reject", tone: "danger" },
  rerun: { title: "Re-run this build?", body: (b) => `A new build with the same task runs on ${b.engine}. This one stays as history.`, label: "Re-run", tone: "normal" },
};

/**
 * Turn a refused action into plain words. A 409 on accept means the server
 * would not merge into the base checkout (dirty, wrong branch, or a conflict);
 * the build is still ready and its branch untouched.
 */
export function plainActionError(action: Action, err: unknown): string {
  const status = err instanceof ApiError ? err.status : 0;
  const msg = err instanceof Error ? err.message : String(err);
  if (action === "accept" && status === 409) {
    if (/uncommitted changes/.test(msg)) {
      return "Not merged: your project checkout has uncommitted changes. Commit or stash them, then Accept again. The build is still ready and its branch is untouched.";
    }
    if (/is on branch/.test(msg)) {
      const m = /on branch (\S+), not (\S+?)[;,]/.exec(msg);
      return `Not merged: your project checkout is on branch ${m?.[1] ?? "another branch"}, not ${m?.[2] ?? "the base branch"}. Switch back, then Accept again. The build is still ready.`;
    }
    if (/did not apply cleanly/.test(msg)) {
      return "Not merged: the change conflicts with the base branch, so the merge was undone and your checkout is unchanged. Merge the build branch by hand, or re-run the build.";
    }
    if (/not ready/.test(msg)) return "This build is no longer ready (it was already accepted, rejected or expired).";
  }
  if (status === 423) return "Paused: the kill switch is on. Resume everything in the Command Centre first.";
  if (status === 503) return `The engine is not ready: ${msg}`;
  if (status === 409) return `Not possible right now: ${msg}`;
  return msg;
}

function availableActions(b: Build): Action[] {
  if (b.status === "queued") return ["run", "cancel"];
  if (BUILD_RUNNING_STATES.includes(b.status)) return ["cancel"];
  if (b.status === "ready") return ["accept", "reject", "rerun"];
  if (FINISHED.includes(b.status)) return ["rerun"];
  return [];
}

const ACTION_LABEL: Record<Action, string> = { run: "Run", cancel: "Cancel", accept: "Accept", reject: "Reject", rerun: "Re-run" };

/* --------------------------------- detail -------------------------------- */

function BuildDetail({ id, projects, onChanged }: { id: string; projects: BuildProject[]; onChanged: () => void }) {
  const openBuild = useStore((s) => s.openBuild);
  const [build, setBuild] = useState<Build | undefined>();
  const [timeline, setTimeline] = useState<BuildEvent[]>([]);
  const [diff, setDiff] = useState<string>("");
  // Review M1: the build's *.user.js files, with what each may do, shown before Accept.
  const [scripts, setScripts] = useState<Awaited<ReturnType<typeof api.buildUserscripts>>>([]);
  const [err, setErr] = useState<string | undefined>();
  const [pending, setPending] = useState<Action | undefined>();
  const [busy, setBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | undefined>();

  const load = useCallback(async () => {
    try {
      const r = await api.getBuild(id);
      setBuild(r.build);
      setTimeline(r.timeline);
      setErr(undefined);
      // The diff only exists once the runner committed (headSha set).
      setDiff(r.build.headSha ? await api.getBuildDiff(id).catch(() => "") : "");
      setScripts(r.build.headSha ? await api.buildUserscripts(id).catch(() => []) : []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  useEffect(() => {
    setActionMsg(undefined);
    void load();
  }, [load]);
  // Live: reload when THIS build changes.
  useStreamNudges(BUILD_STREAM, (ev) => {
    if (!ev || (ev.type === "build" && ev.id === id)) void load();
  });

  async function perform(action: Action) {
    setPending(undefined);
    setBusy(true);
    try {
      if (action === "run") await api.runBuild(id);
      else if (action === "cancel") await api.cancelBuild(id);
      else if (action === "accept") await api.acceptBuild(id);
      else if (action === "reject") await api.rejectBuild(id);
      else {
        const r = await api.rerunBuild(id);
        setActionMsg(r.started ? { ok: true, text: `Re-run started as ${r.build.id}.` } : { ok: false, text: `Re-run queued as ${r.build.id} but did not start: ${r.error ?? "unknown reason"}` });
        onChanged();
        openBuild(r.build.id);
        return;
      }
      setActionMsg({ ok: true, text: action === "accept" ? "Accepted and merged into the base branch." : `${ACTION_LABEL[action]}: done.` });
    } catch (e) {
      setActionMsg({ ok: false, text: plainActionError(action, e) });
    } finally {
      setBusy(false);
      void load();
      onChanged();
    }
  }

  if (err) return <div role="alert" style={errText}>Could not load build: {err}</div>;
  if (!build) return <p style={muted}>Loading…</p>;
  const project = projects.find((p) => p.id === build.projectId);
  const confirm = pending ? CONFIRM[pending] : undefined;

  return (
    <article aria-labelledby="ci-detail-title" data-testid="ci-detail" data-build-id={build.id} style={{ minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h3 id="ci-detail-title" style={{ margin: 0, fontSize: 16, flex: 1, minWidth: 200 }}>{build.title}</h3>
        <StatusChip status={build.status} testId="ci-detail-status" />
      </div>
      <div style={{ ...muted, margin: "4px 0 8px" }}>
        <span className="mono">{build.id}</span> · {project?.name ?? build.projectId} · {build.engine} · <span className="mono">{build.branch}</span> from{" "}
        <span className="mono">{build.baseBranch}</span>
        {build.merged ? " · merged" : ""}
      </div>
      <div role="group" aria-label="Build actions" style={{ display: "flex", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
        {availableActions(build).map((a) => (
          <button
            key={a}
            type="button"
            data-testid={`ci-action-${a}`}
            className={a === "reject" || a === "cancel" ? "vs-btn-danger vs-btn" : a === "accept" ? "vs-btn" : "vs-btn-ghost vs-btn"}
            disabled={busy}
            onClick={() => setPending(a)}
          >
            {ACTION_LABEL[a]}
          </button>
        ))}
      </div>
      {actionMsg && (
        <div role={actionMsg.ok ? "status" : "alert"} data-testid="ci-action-result" style={{ ...(actionMsg.ok ? muted : errText), marginBottom: 8 }}>
          {actionMsg.text}
        </div>
      )}
      {build.error && (
        <div role="alert" data-testid="ci-detail-error" className="vs-card" style={{ padding: 8, marginBottom: 8, borderLeft: "3px solid var(--danger)" }}>
          <strong>Error:</strong> <span style={{ whiteSpace: "pre-wrap" }}>{build.error}</span>
        </div>
      )}

      <div style={{ display: "grid", gap: 10 }}>
        {build.plan && (
          <OpsCard title="Plan" testId="ci-plan"><pre style={pre}>{build.plan}</pre></OpsCard>
        )}
        {build.summary && (
          <OpsCard title="Summary" testId="ci-summary"><p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{build.summary}</p></OpsCard>
        )}
        <OpsCard title="Files changed" testId="ci-files"><DiffViewer diff={diff} /></OpsCard>
        {scripts.length > 0 && (
          <OpsCard title="Userscripts in this build" testId="ci-userscripts">
            <p style={{ ...muted, marginTop: 0 }}>
              On Accept, each script that passes these checks is offered for install in the Userscripts view. Check where it runs and what it may do.
            </p>
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
              {scripts.map((s) => (
                <li key={s.file} data-testid="ci-userscript" data-file={s.file} className="vs-card" style={{ padding: 8 }}>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <strong className="mono" style={{ overflowWrap: "anywhere" }}>{s.file}</strong>
                    {s.name && <span style={muted}>{s.name}</span>}
                    <span className={s.problem ? "vs-chip vs-chip-warn" : "vs-chip vs-chip-ok"} data-testid="ci-userscript-verdict">
                      {s.problem ? "will not be registered" : "will be registered"}
                    </span>
                  </div>
                  {s.problem && <div style={{ ...errText, marginTop: 4 }}>{s.problem}</div>}
                  <dl style={{ display: "grid", gridTemplateColumns: "max-content 1fr", gap: "2px 10px", margin: "6px 0 0", fontSize: 13 }}>
                    {(
                      [
                        ["@match", s.matches],
                        ["@connect", s.connects],
                        ["@grant", s.grants],
                        ["@require", s.requires],
                      ] as const
                    ).map(([k, v]) => (
                      <Fragment key={k}>
                        <dt style={muted}>{k}</dt>
                        <dd style={{ margin: 0, overflowWrap: "anywhere" }} className="mono">{v.length ? v.join("  ") : "—"}</dd>
                      </Fragment>
                    ))}
                  </dl>
                </li>
              ))}
            </ul>
          </OpsCard>
        )}
        <OpsCard title="Verify" testId="ci-verify">
          {build.verify ? (
            <>
              <div style={{ ...muted, marginBottom: 4 }} data-testid="ci-verify-summary">
                <strong style={{ color: build.verify.ok ? "var(--ok)" : "var(--danger)" }}>{build.verify.ok ? "passed" : "failed"}</strong>{" "}
                · <span className="mono">{build.verify.argv.join(" ")}</span> · exit {build.verify.exitCode ?? build.verify.signal ?? "?"}
                {build.verify.timedOut ? " · timed out" : ""} · {(build.verify.durationMs / 1000).toFixed(1)} s{build.verify.truncated ? " · output truncated" : ""}
              </div>
              <pre style={pre} data-testid="ci-verify-output">{build.verify.output || "(no output)"}</pre>
            </>
          ) : <p style={muted}>Verify has not run yet.</p>}
        </OpsCard>
        <OpsCard title="Reviewer" testId="ci-review">
          {build.review ? (
            <div>
              <span className="vs-chip" data-testid="ci-review-verdict">{build.review.verdict}</span> <span style={muted}>by {build.review.by}</span>
              <p style={{ margin: "6px 0 0", whiteSpace: "pre-wrap" }}>{build.review.notes}</p>
            </div>
          ) : <p style={muted}>No verdict yet.</p>}
        </OpsCard>
        <OpsCard title="Timeline" testId="ci-timeline-card"><Timeline events={timeline} /></OpsCard>
      </div>

      <ConfirmDialog
        open={Boolean(pending)}
        testId="ci-confirm"
        title={confirm?.title ?? ""}
        confirmLabel={confirm?.label ?? "OK"}
        tone={confirm?.tone ?? "normal"}
        onConfirm={() => pending && void perform(pending)}
        onCancel={() => setPending(undefined)}
      >
        {confirm?.body(build)}
      </ConfirmDialog>
    </article>
  );
}

/* ---------------------------------- view --------------------------------- */

export function Builds() {
  const selected = useStore((s) => s.ciBuildId);
  const openBuild = useStore((s) => s.openBuild);
  const ids = { filter: useId(), project: useId(), search: useId() };
  const [builds, setBuilds] = useState<Build[]>([]);
  const [projects, setProjects] = useState<BuildProject[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [projectId, setProjectId] = useState("");
  const [search, setSearch] = useState("");
  const [err, setErr] = useState<string | undefined>();
  const [engines, setEngines] = useState<{ id: string; label: string }[]>([]);

  const loadBuilds = useCallback(() => {
    api.listBuilds().then((b) => { setBuilds(b); setErr(undefined); }).catch((e) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);
  const loadProjects = useCallback(() => {
    api.listBuildProjects().then(setProjects).catch(() => setProjects([]));
  }, []);
  useEffect(() => {
    loadBuilds();
    loadProjects();
    // S3: engine ids + labels for the project editor (no preflight probe).
    api.listEngines(false).then(setEngines).catch(() => setEngines([]));
  }, [loadBuilds, loadProjects]);
  useStreamNudges(BUILD_STREAM, loadBuilds);

  const shown = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!;
    const q = search.trim().toLowerCase();
    return builds.filter((b) => f.match(b.status) && (!projectId || b.projectId === projectId) && (!q || b.title.toLowerCase().includes(q) || b.id.includes(q)));
  }, [builds, filter, projectId, search]);

  return (
    <section aria-label="Builds" data-testid="builds-view" className="vs-scroll" style={{ flex: 1, minHeight: 0, padding: 16 }}>
      <h2 style={{ marginTop: 0 }}>Builds</h2>
      {/* Wave 1 (#2): what this view is for. */}
      <SectionIntro view="builds" />
      {err && <div role="alert" style={errText}>Could not load builds: {err}</div>}
      {/* S3: register any of your own git repositories here, and edit or remove one. */}
      <div style={{ marginBottom: 16 }}>
        <OpsCard title="Projects" testId="ci-projects">
          <ProjectManager projects={projects} engines={engines} prefix="ci" onChanged={loadProjects} />
        </OpsCard>
      </div>
      <div className="vs-ci-grid" style={{ display: "grid", gridTemplateColumns: "minmax(260px, 340px) 1fr", gap: 16, alignItems: "start" }}>
        <nav aria-label="Builds" className="vs-card" style={{ padding: 10 }}>
          <Field label="Show" htmlFor={ids.filter}>
            <select id={ids.filter} className="vs-select" data-testid="ci-filter" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
              {FILTERS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </Field>
          <Field label="Project" htmlFor={ids.project}>
            <select id={ids.project} className="vs-select" data-testid="ci-filter-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">All projects</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Field>
          <Field label="Search" htmlFor={ids.search}>
            <input id={ids.search} type="search" className="vs-input" data-testid="ci-search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="e.g. login page" />
          </Field>
          <div style={{ ...muted, fontSize: 12, margin: "4px 0" }} aria-live="polite">{shown.length} of {builds.length} build(s)</div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }} data-testid="ci-build-list">
            {shown.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  data-testid="ci-build-item"
                  data-build-id={b.id}
                  aria-current={selected === b.id ? "true" : undefined}
                  onClick={() => openBuild(b.id)}
                  style={{
                    display: "flex", alignItems: "center", gap: 6, width: "100%", textAlign: "left", padding: "6px 4px",
                    background: selected === b.id ? "var(--bg-inset)" : "transparent", border: "none", borderBottom: "1px solid var(--border)",
                    color: "var(--text)", font: "inherit", cursor: "pointer",
                  }}
                >
                  <StatusChip status={b.status} />
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{b.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {shown.length === 0 && <p style={muted}>No builds match.</p>}
        </nav>
        <div style={{ minWidth: 0 }}>
          {selected ? (
            <BuildDetail key={selected} id={selected} projects={projects} onChanged={loadBuilds} />
          ) : (
            <p style={muted}>Select a build to see its plan, timeline, diff, verify output and review.</p>
          )}
        </div>
      </div>
    </section>
  );
}
