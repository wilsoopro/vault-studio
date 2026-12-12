/**
 * web/src/components/ProjectSwitcher.tsx — the active project, at the top of
 * the left menu. Switching it changes Chat (the chat list shows the
 * project's chats and new chats are filed under it), Work (the Projects page
 * shows its builds) and Vault Brain (its card is marked). "All projects" is
 * a valid choice: nothing is narrowed.
 * ProjectSwitcherView is stateless (the tests render it in node).
 */
import { useId } from "react";
import type { StudioProject } from "@shared/projects";
import { useStore } from "../store";
import { ALL_PROJECTS_LABEL, PROJECTS_ERROR_LINE, activeProjectOf } from "../lib/projects";

export interface ProjectSwitcherViewProps {
  /** Undefined while the list is being read (or when the first read failed). */
  projects: readonly StudioProject[] | undefined;
  activeKey: string | undefined;
  /** The last read of the list failed. */
  error?: boolean | undefined;
  onChange: (key: string | undefined) => void;
  onRefresh?: (() => void) | undefined;
}

export function ProjectSwitcherView({ projects, activeKey, error = false, onChange, onRefresh }: ProjectSwitcherViewProps) {
  const id = useId();
  const active = activeProjectOf(projects ?? [], activeKey);
  const name = active?.name ?? ALL_PROJECTS_LABEL;
  return (
    <div className="vs-nav-project" data-testid="nav-project" data-project={name} title={`Project: ${name}`}>
      <label htmlFor={id} className="vs-nav-label">Project</label>
      {/* Collapsed rail: the first letter stands for the project; the select is still the control. */}
      <span className="vs-nav-project-mark" aria-hidden="true">{active ? active.name.slice(0, 1).toUpperCase() : "–"}</span>
      <select
        id={id}
        className="vs-select vs-nav-project-select"
        data-testid="nav-project-select"
        value={active?.key ?? ""}
        disabled={projects === undefined}
        onChange={(e) => onChange(e.target.value || undefined)}
      >
        <option value="">{projects === undefined && !error ? "Reading projects…" : ALL_PROJECTS_LABEL}</option>
        {(projects ?? []).map((p) => (
          <option key={p.key} value={p.key}>{p.name}</option>
        ))}
      </select>
      {/* A failed read: one line and its fix (the list above is what the read before it gave). */}
      {error && (
        <div role="alert" className="vs-nav-project-error" data-testid="nav-project-error">
          <span>{PROJECTS_ERROR_LINE}</span>
          <button type="button" className="vs-link" data-testid="nav-project-refresh" onClick={onRefresh}>Refresh</button>
        </div>
      )}
    </div>
  );
}

export function ProjectSwitcher() {
  const projects = useStore((s) => s.projects);
  const activeKey = useStore((s) => s.activeProjectKey);
  const error = useStore((s) => s.projectsError);
  const setActiveProject = useStore((s) => s.setActiveProject);
  const refreshProjects = useStore((s) => s.refreshProjects);
  return <ProjectSwitcherView projects={projects} activeKey={activeKey} error={error} onChange={setActiveProject} onRefresh={() => void refreshProjects()} />;
}
