/**
 * web/src/components/ProjectViews.tsx — the Projects page's stateless views:
 * the one project list (Vault Brain projects and Builds projects, one row
 * per folder) and a project's home (Folder, Notes, Tasks, Recent builds).
 * Props in, callbacks out, so the tests render them in node.
 */
import type { ReactNode } from "react";
import type { Build, BuildProject } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import { StatusChip } from "./ops";
import { NEEDS_GIT_LINE, NOTES_ERROR_LINE, PATH_UNKNOWN_LINE, PROJECTS_ERROR_LINE, projectTasks } from "../lib/projects";

const dim = { color: "var(--text-dim)", fontSize: 13, margin: 0 } as const;
const pathStyle = { fontSize: 12, overflowWrap: "anywhere", color: "var(--text-dim)" } as const;

export interface RowMessage {
  key: string;
  ok: boolean;
  text: string;
}

export interface ProjectListViewProps {
  /** Undefined while the first read runs. */
  projects: readonly StudioProject[] | undefined;
  activeKey: string | undefined;
  /** The last read of the list failed (`projects` is what the read before it gave). */
  error?: boolean | undefined;
  /** The Vault Brain scan failed: notes projects are missing from `projects`. */
  brainError?: boolean | undefined;
  onRefresh: () => void;
  /** The row whose "Set up builds" is running. */
  busyKey?: string | undefined;
  message?: RowMessage | undefined;
  /** The Builds project being edited; its form is `editForm`. */
  editingId?: string | undefined;
  editForm?: ReactNode;
  onOpen: (key: string) => void;
  onSetUp: (p: StudioProject) => void;
  onEdit: (id: string | undefined) => void;
  onRemove: (p: BuildProject) => void;
  onNew: () => void;
}

/** Every project, one row per folder. A row opens the project (and makes it the active one). */
export function ProjectListView(props: ProjectListViewProps) {
  const { projects, activeKey } = props;
  const refresh = <button type="button" className="vs-btn-ghost vs-btn" data-testid="projects-error-refresh" onClick={props.onRefresh}>Refresh</button>;
  // A failed read is said in one line with its fix; it never reads as "no projects yet".
  const failed = props.error && (
    <div role="alert" data-testid="projects-error" className="vs-cc-err" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
      <span>{PROJECTS_ERROR_LINE}</span>
      {refresh}
    </div>
  );
  // The Brain scan failed: notes projects are missing, the Builds projects below still show.
  const notesFailed = !props.error && props.brainError && (
    <div role="alert" data-testid="projects-notes-error" className="vs-cc-err" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
      <span>{NOTES_ERROR_LINE}</span>
      {refresh}
    </div>
  );
  if (!projects) return failed || <p style={dim} data-testid="projects-loading">Reading your projects…</p>;
  if (projects.length === 0) {
    // With the notes unread, "no projects yet" would be a guess.
    if (failed || notesFailed) return <>{failed}{notesFailed}</>;
    return (
      <div data-testid="projects-empty">
        <p style={{ ...dim, marginBottom: 8 }}>No projects yet. Start one, or use a folder you have.</p>
        <button type="button" className="vs-btn" data-testid="projects-empty-new" onClick={props.onNew}>New project</button>
      </div>
    );
  }
  return (
    <>
    {failed}
    {notesFailed}
    <ul className="vs-cc-list" data-testid="project-list">
      {projects.map((p) => {
        const current = p.key === activeKey;
        const msg = props.message?.key === p.key ? props.message : undefined;
        return (
          <li key={p.key} className="vs-cc-item" data-testid="project-row" data-project-key={p.key} data-current={current ? "true" : undefined}>
            <div className="vs-cc-item-head" {...(p.build ? { "data-testid": `ci-project-${p.build.id}` } : {})}>
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-open" aria-pressed={current} title="Open this project" onClick={() => props.onOpen(p.key)}>
                <strong>{p.name}</strong>
              </button>
              {current && <span className="vs-chip vs-chip-kind">Active</span>}
              {p.brain && <span className="vs-chip">Notes</span>}
              {p.build ? <span className="vs-chip">{p.build.baseBranch}</span> : <span className="vs-chip" data-testid="project-no-builds">No builds yet</span>}
              <span className="vs-topbar-spacer" />
              {p.build ? (
                <>
                  <button type="button" className="vs-btn-ghost vs-btn" data-testid={`ci-project-edit-${p.build.id}`} aria-expanded={props.editingId === p.build.id} onClick={() => props.onEdit(props.editingId === p.build!.id ? undefined : p.build!.id)}>
                    Edit
                  </button>
                  <button type="button" className="vs-btn-ghost vs-btn" data-testid={`ci-project-remove-${p.build.id}`} onClick={() => props.onRemove(p.build!)}>
                    Remove
                  </button>
                </>
              ) : p.git ? (
                <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-setup-builds" disabled={props.busyKey === p.key} onClick={() => props.onSetUp(p)}>
                  {props.busyKey === p.key ? "Setting up…" : "Set up builds"}
                </button>
              ) : null}
            </div>
            <div className="mono" style={pathStyle}>{p.path}</div>
            {/* A folder that could not be found says so; it is not told to become a git folder. */}
            {p.pathKnown === false ? (
              <p style={dim} data-testid="project-path-unknown">{PATH_UNKNOWN_LINE}</p>
            ) : (
              !p.build && !p.git && <p style={dim} data-testid="project-needs-git">{NEEDS_GIT_LINE}</p>
            )}
            {msg && <div role={msg.ok ? "status" : "alert"} data-testid="project-row-msg" className={msg.ok ? "vs-cc-muted" : "vs-cc-err"}>{msg.text}</div>}
            {p.build && props.editingId === p.build.id && props.editForm}
          </li>
        );
      })}
    </ul>
    </>
  );
}

export interface ProjectHomeViewProps {
  project: StudioProject;
  /** The project's last builds, newest first (lib/projects.ts recentBuilds). */
  builds: readonly Build[];
  /** "Make a starter" is running, and the line shown after it. */
  starter: { busy: boolean; done?: { ok: boolean; text: string } };
  setUpBusy?: boolean;
  onOpenBrain: () => void;
  onStarter: () => void;
  onSetUp: () => void;
  onNewBuild: () => void;
  onOpenBuild: (id: string) => void;
}

function HomeSection({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section className="vs-project-home-section" data-testid={testId} aria-label={title}>
      <h4 style={{ margin: "0 0 4px", fontSize: 13 }}>{title}</h4>
      {children}
    </section>
  );
}

/** One project's home: where it is, what its notes say, what is next, and its last builds. */
export function ProjectHomeView({ project: p, builds, starter, setUpBusy = false, onOpenBrain, onStarter, onSetUp, onNewBuild, onOpenBuild }: ProjectHomeViewProps) {
  const notes = p.brain?.state;
  const tasks = projectTasks(p);
  // The empty Tasks state's one button: where the notes are read, or a starter when there are none yet.
  const tasksButton = p.brain ? (
    <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-tasks-open-brain" onClick={onOpenBrain}>Open in Vault Brain</button>
  ) : p.pathKnown !== false ? (
    <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-tasks-starter" disabled={starter.busy} onClick={onStarter}>
      {starter.busy ? "Making…" : "Make a starter"}
    </button>
  ) : null;
  return (
    <div className="vs-project-home" data-testid="project-home" data-project-key={p.key}>
      <HomeSection title="Folder" testId="project-home-folder">
        <div className="mono" style={pathStyle}>{p.path}</div>
        {p.brain && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-open-brain" style={{ marginTop: 6 }} onClick={onOpenBrain}>Open in Vault Brain</button>
        )}
      </HomeSection>
      <HomeSection title="Notes" testId="project-home-notes">
        {notes?.present ? (
          <>
            <p style={{ margin: 0 }}>{notes.headline ?? "STATE.md has no summary line yet."}</p>
            {notes.lastUpdated && <p style={dim}>Updated {notes.lastUpdated}</p>}
          </>
        ) : (
          <div data-testid="project-notes-empty">
            <p style={{ ...dim, marginBottom: 6 }}>No notes yet. A starter writes a short STATE.md.</p>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-starter" disabled={starter.busy} onClick={onStarter}>
              {starter.busy ? "Making…" : "Make a starter"}
            </button>
          </div>
        )}
        {starter.done && <p role={starter.done.ok ? "status" : "alert"} data-testid="project-starter-msg" className={starter.done.ok ? "vs-cc-muted" : "vs-cc-err"} style={{ margin: "6px 0 0" }}>{starter.done.text}</p>}
      </HomeSection>
      <HomeSection title="Tasks" testId="project-home-tasks">
        {tasks ? (
          <>
            {tasks.next && <p style={{ margin: 0 }}>Next: {tasks.next}</p>}
            {tasks.done > 0 && <p style={dim}>{tasks.done} done{tasks.latestDone ? `, latest: ${tasks.latestDone}` : ""}</p>}
            {!tasks.next && tasks.done === 0 && (
              <div data-testid="project-tasks-empty">
                <p style={{ ...dim, marginBottom: 6 }}>Nothing listed yet. Add a line to BACKLOG.md.</p>
                {tasksButton}
              </div>
            )}
          </>
        ) : (
          <div data-testid="project-tasks-empty">
            <p style={{ ...dim, marginBottom: 6 }}>No tasks yet. Add a line to BACKLOG.md in the folder.</p>
            {tasksButton}
          </div>
        )}
      </HomeSection>
      <HomeSection title="Recent builds" testId="project-home-builds">
        {builds.length > 0 ? (
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {builds.map((b) => (
              <li key={b.id} style={{ display: "flex", gap: 6, alignItems: "center", padding: "2px 0", minWidth: 0 }}>
                <StatusChip status={b.status} />
                <button type="button" className="vs-btn-ghost vs-btn" data-testid="project-home-build" data-build-id={b.id} style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} onClick={() => onOpenBuild(b.id)}>
                  {b.title}
                </button>
              </li>
            ))}
          </ul>
        ) : p.build ? (
          <div data-testid="project-builds-empty">
            <p style={{ ...dim, marginBottom: 6 }}>No builds yet. A build is one task in this project.</p>
            <button type="button" className="vs-btn" data-testid="project-new-build" onClick={onNewBuild}>Start a build</button>
          </div>
        ) : p.git ? (
          <div data-testid="project-builds-empty">
            <p style={{ ...dim, marginBottom: 6 }}>No builds yet. Set up builds to start tasks here.</p>
            <button type="button" className="vs-btn" data-testid="project-home-setup" disabled={setUpBusy} onClick={onSetUp}>{setUpBusy ? "Setting up…" : "Set up builds"}</button>
          </div>
        ) : p.pathKnown === false ? (
          <p style={dim} data-testid="project-builds-empty">{PATH_UNKNOWN_LINE}</p>
        ) : (
          <p style={dim} data-testid="project-builds-empty">{NEEDS_GIT_LINE}</p>
        )}
      </HomeSection>
    </div>
  );
}
