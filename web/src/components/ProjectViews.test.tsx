/**
 * web/src/components/ProjectViews.test.tsx — the one project list, the
 * project home, their empty states, the New project form and the left
 * menu's project switcher. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Build, BuildProject } from "@shared/types";
import type { StudioProject } from "@shared/projects";
import { ProjectHomeView, ProjectListView } from "./ProjectViews";
import { EMPTY_NEW_PROJECT, NewProjectFormView, type NewProjectDraftState } from "./NewProjectForm";
import { ProjectSwitcherView } from "./ProjectSwitcher";
import { FOLDER_ACCESS_LINE, NEEDS_GIT_LINE } from "../lib/projects";

const noop = (): void => undefined;
const words = (s: string): number => s.trim().split(/\s+/).length;

const buildProject: BuildProject = { id: "demo", name: "Demo", repoPath: "/work/demo", baseBranch: "main", verify: ["npm", "test"], verifyTimeoutSec: 600, allowedPaths: ["."], envPassthrough: [] };
const brain = (over: Partial<NonNullable<StudioProject["brain"]>> = {}): NonNullable<StudioProject["brain"]> => ({
  id: "notes",
  name: "Notes",
  dir: "notes",
  root: "work",
  track: "work",
  tags: [],
  state: { present: true, headline: "On track for the pilot", lastUpdated: "2026-01-05" },
  features: { present: true, count: 2, latest: "Search" },
  backlogTop: "Write the guide",
  journal: { present: false, latest: null, count: 0 },
  latestActivity: null,
  ageDays: null,
  active: false,
  ...over,
});
const withBuilds: StudioProject = { key: "/work/demo", name: "Demo", path: "/work/demo", git: true, build: buildProject };
const notesGit: StudioProject = { key: "/work/notes", name: "Notes", path: "/work/notes", git: true, brain: brain() };
const notesPlain: StudioProject = { key: "/work/plain", name: "Plain", path: "/work/plain", git: false, brain: brain({ id: "plain", state: { present: false, headline: null, lastUpdated: null }, features: { present: false, count: 0, latest: null }, backlogTop: null }) };

const listProps = { activeKey: undefined, onOpen: noop, onSetUp: noop, onEdit: noop, onRemove: noop, onNew: noop };
const homeProps = { starter: { busy: false }, onOpenBrain: noop, onStarter: noop, onSetUp: noop, onNewBuild: noop, onOpenBuild: noop };

describe("ProjectListView", () => {
  it("shows a real loading line while the list is read", () => {
    expect(renderToStaticMarkup(<ProjectListView {...listProps} projects={undefined} />)).toContain("Reading your projects…");
  });

  it("no projects: one line of what to do next, plus the button", () => {
    const html = renderToStaticMarkup(<ProjectListView {...listProps} projects={[]} />);
    expect(html).toContain('data-testid="projects-empty"');
    expect(html).toContain("No projects yet. Start one, or use a folder you have.");
    expect(html).toContain('data-testid="projects-empty-new"');
  });

  it("one row per project; a Builds project keeps its row id, Edit and Remove", () => {
    const html = renderToStaticMarkup(<ProjectListView {...listProps} projects={[withBuilds, notesGit]} activeKey="/work/demo" />);
    expect(html.match(/data-testid="project-row"/g)).toHaveLength(2);
    expect(html).toContain('data-testid="ci-project-demo"');
    expect(html).toContain('data-testid="ci-project-edit-demo"');
    expect(html).toContain('data-testid="ci-project-remove-demo"');
    expect(html).toContain('data-current="true"');
    expect(html).toContain("Active");
  });

  it("a notes-only project in a git folder says No builds yet and offers Set up builds", () => {
    const html = renderToStaticMarkup(<ProjectListView {...listProps} projects={[notesGit]} />);
    expect(html).toContain("No builds yet");
    expect(html).toContain('data-testid="project-setup-builds"');
    expect(html).not.toContain("Builds need a git folder");
  });

  it("a notes-only project without git says why, with the one fix, and no button", () => {
    const html = renderToStaticMarkup(<ProjectListView {...listProps} projects={[notesPlain]} />);
    expect(html).toContain(NEEDS_GIT_LINE);
    expect(html).not.toContain('data-testid="project-setup-builds"');
  });

  it("a refused set-up is one red line on its own row", () => {
    const html = renderToStaticMarkup(<ProjectListView {...listProps} projects={[notesGit, withBuilds]} message={{ key: "/work/notes", ok: false, text: "Could not set up builds: no test command. Check the folder, then try again." }} />);
    expect(html.match(/data-testid="project-row-msg"/g)).toHaveLength(1);
    expect(html).toContain('role="alert"');
  });
});

describe("ProjectHomeView", () => {
  const build = (id: string): Build => ({ id, projectId: "demo", title: `Task ${id}`, status: "accepted", createdAt: "2026-01-01T00:00:00Z" }) as Build;

  it("shows Folder, Notes, Tasks and Recent builds", () => {
    const html = renderToStaticMarkup(<ProjectHomeView {...homeProps} project={{ ...withBuilds, brain: brain() }} builds={[build("b1"), build("b2")]} />);
    for (const id of ["project-home-folder", "project-home-notes", "project-home-tasks", "project-home-builds"]) expect(html).toContain(`data-testid="${id}"`);
    expect(html).toContain("/work/demo");
    expect(html).toContain('data-testid="project-open-brain"');
    expect(html).toContain("On track for the pilot");
    expect(html).toContain("Next: Write the guide");
    expect(html).toContain("2 done, latest: Search");
    expect(html.match(/data-testid="project-home-build"/g)).toHaveLength(2);
  });

  it("no notes: one line plus Make a starter", () => {
    const html = renderToStaticMarkup(<ProjectHomeView {...homeProps} project={withBuilds} builds={[]} />);
    expect(html).toContain('data-testid="project-notes-empty"');
    expect(html).toContain("No notes yet. A starter writes a short STATE.md.");
    expect(html).toContain('data-testid="project-starter"');
    // Not in Vault Brain yet: nothing to open there.
    expect(html).not.toContain('data-testid="project-open-brain"');
    expect(html).toContain("No tasks yet. Add a line to BACKLOG.md in the folder.");
  });

  it("builds set up but none run: one line plus Start a build", () => {
    const html = renderToStaticMarkup(<ProjectHomeView {...homeProps} project={withBuilds} builds={[]} />);
    expect(html).toContain("No builds yet. A build is one task in this project.");
    expect(html).toContain('data-testid="project-new-build"');
  });

  it("notes-only: Set up builds in a git folder, the git line otherwise", () => {
    const git = renderToStaticMarkup(<ProjectHomeView {...homeProps} project={notesGit} builds={[]} />);
    expect(git).toContain('data-testid="project-home-setup"');
    const plain = renderToStaticMarkup(<ProjectHomeView {...homeProps} project={notesPlain} builds={[]} />);
    expect(plain).toContain(NEEDS_GIT_LINE);
    expect(plain).not.toContain('data-testid="project-home-setup"');
  });

  it("shows the starter's result line", () => {
    const html = renderToStaticMarkup(<ProjectHomeView {...homeProps} project={withBuilds} builds={[]} starter={{ busy: false, done: { ok: true, text: "Starter made. Vault Brain now has 1 project." } }} />);
    expect(html).toContain("Starter made. Vault Brain now has 1 project.");
  });
});

describe("NewProjectFormView", () => {
  const render = (draft: Partial<NewProjectDraftState>): string =>
    renderToStaticMarkup(<NewProjectFormView draft={{ ...EMPTY_NEW_PROJECT, ...draft }} engines={[{ id: "fake", label: "Fake" }]} testId="np" busy={false} onChange={noop} onPickFolder={noop} onSubmit={noop} onCancel={noop} />);

  it("asks for a name only; the rest has safe defaults and Advanced is closed", () => {
    const html = render({});
    expect(html).toMatch(/data-testid="np-save" disabled=""/);
    expect(html).toContain("Your chat AI (default)");
    expect(html).toContain("From a folder I have");
    expect(html).toMatch(/<details data-testid="np-advanced"[^>]*>/);
    expect(html).not.toMatch(/<details data-testid="np-advanced"[^>]* open/);
    expect(render({ name: "Shift report" })).not.toMatch(/data-testid="np-save" disabled=""/);
  });

  it("every help line is 12 words or fewer", () => {
    const html = render({}) + render({ startFrom: "folder" }) + render({ startFrom: "folder", folder: "/other/x", insideRoot: false });
    const lines = [...html.matchAll(/<p[^>]*>([^<]+)<\/p>/g)].map((m) => m[1]!);
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines) expect(words(line), line).toBeLessThanOrEqual(12);
  });

  it("From a folder I have: needs a folder, and Advanced holds branch and check command", () => {
    const none = render({ name: "Demo", startFrom: "folder" });
    expect(none).toMatch(/data-testid="np-save" disabled=""/);
    expect(none).toContain('data-testid="np-pick"');
    expect(none).toContain('data-testid="np-branch"');
    expect(none).toContain('data-testid="np-verify"');
    const picked = render({ name: "Demo", startFrom: "folder", folder: "/work/demo", insideRoot: true });
    expect(picked).not.toMatch(/data-testid="np-save" disabled=""/);
    expect(picked).toContain("/work/demo");
    expect(picked).not.toContain(FOLDER_ACCESS_LINE);
    expect(picked).toContain("Create project");
  });

  it("a folder Studio may not use yet: says so before the user confirms", () => {
    const html = render({ name: "Demo", startFrom: "folder", folder: "/other/demo", insideRoot: false });
    expect(html).toContain(FOLDER_ACCESS_LINE);
    expect(html).toContain("Allow and create project");
  });
});

describe("ProjectSwitcherView", () => {
  it("names the active project and offers No project", () => {
    const html = renderToStaticMarkup(<ProjectSwitcherView projects={[withBuilds, notesGit]} activeKey="/work/notes" onChange={noop} />);
    expect(html).toContain('data-project="Notes"');
    expect(html).toContain("No project");
    expect(html).toMatch(/<option value="\/work\/notes" selected="">Notes<\/option>/);
  });

  it("no choice, or a project that is gone, reads No project", () => {
    expect(renderToStaticMarkup(<ProjectSwitcherView projects={[withBuilds]} activeKey={undefined} onChange={noop} />)).toContain('data-project="No project"');
    expect(renderToStaticMarkup(<ProjectSwitcherView projects={[withBuilds]} activeKey="/work/gone" onChange={noop} />)).toContain('data-project="No project"');
  });

  it("waits, disabled, while the list is read", () => {
    const html = renderToStaticMarkup(<ProjectSwitcherView projects={undefined} activeKey={undefined} onChange={noop} />);
    expect(html).toContain("Reading projects…");
    expect(html).toContain('disabled=""');
  });
});
