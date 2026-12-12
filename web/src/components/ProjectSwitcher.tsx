/**
 * web/src/components/ProjectSwitcher.tsx — the active project, at the top of
 * the left menu. Switching it changes Chat (new chats are filed under the
 * project), Work (the Projects page shows its builds) and Vault Brain (its
 * card is marked). "No project" is a valid choice.
 * ProjectSwitcherView is stateless (the tests render it in node).
 */
import { useId } from "react";
import type { StudioProject } from "@shared/projects";
import { useStore } from "../store";
import { NO_PROJECT_LABEL, activeProjectOf } from "../lib/projects";

export interface ProjectSwitcherViewProps {
  /** Undefined while the list is being read. */
  projects: readonly StudioProject[] | undefined;
  activeKey: string | undefined;
  onChange: (key: string | undefined) => void;
}

export function ProjectSwitcherView({ projects, activeKey, onChange }: ProjectSwitcherViewProps) {
  const id = useId();
  const active = activeProjectOf(projects ?? [], activeKey);
  const name = active?.name ?? NO_PROJECT_LABEL;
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
        <option value="">{projects === undefined ? "Reading projects…" : NO_PROJECT_LABEL}</option>
        {(projects ?? []).map((p) => (
          <option key={p.key} value={p.key}>{p.name}</option>
        ))}
      </select>
    </div>
  );
}

export function ProjectSwitcher() {
  const projects = useStore((s) => s.projects);
  const activeKey = useStore((s) => s.activeProjectKey);
  const setActiveProject = useStore((s) => s.setActiveProject);
  return <ProjectSwitcherView projects={projects} activeKey={activeKey} onChange={setActiveProject} />;
}
