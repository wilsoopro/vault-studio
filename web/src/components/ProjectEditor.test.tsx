/**
 * web/src/components/ProjectEditor.test.tsx — S3: the project manager shows
 * every project with Edit / Remove (row test ids kept as `<prefix>-project-<id>`
 * so the Command Centre e2e still finds them) and an Add project button; the
 * Add form asks for a name and an absolute path, and says a relative path is
 * wrong before it is sent. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BuildProject } from "@shared/types";
import { ProjectForm, ProjectManager } from "./ProjectEditor";

const project: BuildProject = {
  id: "demo",
  name: "Demo",
  repoPath: "/srv/demo",
  baseBranch: "main",
  verify: ["npm", "test"],
  verifyTimeoutSec: 600,
  allowedPaths: ["."],
  envPassthrough: [],
};

describe("S3 ProjectEditor", () => {
  it("lists projects with Edit / Remove and offers Add project", () => {
    const html = renderToStaticMarkup(<ProjectManager projects={[project]} engines={[]} prefix="cc" onChanged={() => {}} />);
    expect(html).toContain('data-testid="cc-project-demo"');
    expect(html).toContain('data-testid="cc-project-edit-demo"');
    expect(html).toContain('data-testid="cc-project-remove-demo"');
    expect(html).toContain('data-testid="cc-project-add"');
    expect(html).toContain("/srv/demo");
    expect(html).toContain("npm test");
  });

  it("an empty list says how to start", () => {
    expect(renderToStaticMarkup(<ProjectManager projects={[]} engines={[]} prefix="ci" onChanged={() => {}} />)).toContain("Click New project to start one");
  });

  it("the Add form leaves branch and verify optional (detected) and the edit form shows the project's values", () => {
    const add = renderToStaticMarkup(<ProjectForm engines={[{ id: "fake", label: "Fake" }]} testId="f" onSaved={() => {}} onCancel={() => {}} />);
    expect(add).toContain("Git branch (leave blank)");
    expect(add).toContain("blank: detected");
    expect(add).toContain('data-testid="f-save"');
    // Nothing typed yet: Save is disabled.
    expect(add).toMatch(/data-testid="f-save" disabled=""/);
    const edit = renderToStaticMarkup(<ProjectForm project={project} engines={[]} testId="f" onSaved={() => {}} onCancel={() => {}} />);
    expect(edit).toContain('value="/srv/demo"');
    expect(edit).toContain("npm\ntest");
    expect(edit).toContain("Save project");
  });
});
