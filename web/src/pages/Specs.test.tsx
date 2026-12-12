/**
 * web/src/pages/Specs.test.tsx — the Specs view (Spec Builder, native),
 * rendered with react-dom/server (node, no DOM) and the API mocked: the
 * list and its empty state, the New spec form, the per-file Approve button
 * state, decision cards, and "Start building" disabled until phase ready.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { BuildProject, Spec, SpecDetail } from "@shared/types";

vi.mock("../api/client", () => {
  const api = {
    listSpecs: vi.fn(async () => []),
    createSpec: vi.fn(),
    getSpec: vi.fn(),
    approveSpecDoc: vi.fn(),
    answerSpecDecision: vi.fn(),
    buildSpec: vi.fn(),
    archiveSpec: vi.fn(),
    deleteSpec: vi.fn(),
    listBuildProjects: vi.fn(async () => []),
  };
  return {
    api: new Proxy(api, { get: (t, k: string) => (k in t ? (t as Record<string, unknown>)[k] : vi.fn(async () => undefined)) }),
    subscribeSession: () => ({ close: () => undefined }),
    logOut: vi.fn(),
    ApiError: class extends Error {},
  };
});

const { Specs, SpecList, NewSpecForm, SpecDocs, BuildBar, DecisionCards, SpecDetailPanel, phaseSteps, canStartBuild, docsNeeded } = await import("./Specs");

const project: BuildProject = {
  id: "demo",
  name: "Demo repo",
  repoPath: "/repo/demo",
  baseBranch: "main",
  verify: ["npm", "test"],
  verifyTimeoutSec: 600,
  allowedPaths: ["."],
  envPassthrough: [],
};

const spec = (over: Partial<Spec> = {}): Spec => ({
  id: "s1",
  projectId: "demo",
  name: "csv-export",
  title: "CSV export",
  type: "feature",
  idea: "Export the pick list",
  phase: "requirements",
  approved: { requirements: false, design: false, tasks: false },
  sessionId: "sess-1",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const detail = (over: Partial<SpecDetail> = {}, s: Partial<Spec> = {}): SpecDetail => ({
  spec: spec(s),
  docs: {},
  state: { decisions: [], blocking: null, context: {} },
  needs: ["requirements", "design", "tasks"],
  dir: "/repo/demo/.kiro/specs/csv-export",
  ...over,
});

const noop = () => undefined;
const tag = (html: string, testid: string) => html.match(new RegExp(`<[a-z]+\\b[^>]*data-testid="${testid}"[^>]*>`))?.[0];

describe("Specs list", () => {
  it("shows the empty state when there are no specs", () => {
    const html = renderToStaticMarkup(<SpecList specs={[]} projects={[project]} onOpen={noop} />);
    expect(html).toContain('data-testid="specs-empty"');
    expect(html).not.toContain('data-testid="spec-row"');
  });

  it("lists name, type, project, phase chips and Open; user text is plain", () => {
    const html = renderToStaticMarkup(
      <SpecList specs={[spec({ title: "<img src=x onerror=alert(1)>" }), spec({ id: "s2", type: "quick", phase: "ready" })]} projects={[project]} onOpen={noop} />,
    );
    expect(html.match(/data-testid="spec-row"/g)).toHaveLength(2);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
    expect(html).toContain("Demo repo");
    expect(html).toContain("Feature");
    expect(html).toContain("Quick");
    expect(html.match(/data-testid="spec-open"/g)).toHaveLength(2);
    expect(html).toContain('data-phase="ready"');
  });

  it("the page renders the empty state and the New spec form", () => {
    const html = renderToStaticMarkup(<Specs />);
    expect(html).toContain('data-testid="specs-view"');
    expect(html).toContain('data-testid="specs-empty"');
    expect(html).toContain('data-testid="spec-new-form"');
  });
});

describe("phase chips", () => {
  it("Req > Design > Tasks > Build, quick skips Design", () => {
    expect(phaseSteps(spec()).map((s) => s.label)).toEqual(["Req", "Design", "Tasks", "Build"]);
    expect(phaseSteps(spec({ type: "quick" })).map((s) => s.label)).toEqual(["Req", "Tasks", "Build"]);
    expect(docsNeeded("quick")).toEqual(["requirements", "tasks"]);
  });
  it("marks done, current and later", () => {
    expect(phaseSteps(spec({ phase: "tasks" })).map((s) => s.state)).toEqual(["done", "done", "current", "todo"]);
    expect(phaseSteps(spec({ phase: "building" })).map((s) => s.state)).toEqual(["done", "done", "done", "current"]);
    expect(phaseSteps(spec({ phase: "done" })).every((s) => s.state === "done")).toBe(true);
  });
});

describe("New spec form", () => {
  it("has the project select, three types with one sentence each, an example idea and a Create button", () => {
    const html = renderToStaticMarkup(<NewSpecForm projects={[project]} onCreate={noop} />);
    expect(html).toContain('data-testid="spec-project"');
    expect(html).toContain(">Demo repo</option>");
    for (const t of ["feature", "bug", "quick"]) expect(html).toContain(`data-testid="spec-type-${t}"`);
    expect(html).toContain("skips the design");
    expect(tag(html, "spec-idea")).toMatch(/placeholder="e\.g\. /);
    expect(tag(html, "spec-create")).toContain("disabled");
    expect(html).toContain("starts a chat where the agent asks questions");
  });
  it("says to register a project when there is none", () => {
    const html = renderToStaticMarkup(<NewSpecForm projects={[]} onCreate={noop} onOpenBuilds={noop} />);
    expect(html).toContain('data-testid="spec-no-projects"');
    expect(html).not.toContain('data-testid="spec-project"');
  });
  it("shows a create error", () => {
    const html = renderToStaticMarkup(<NewSpecForm projects={[project]} onCreate={noop} error="unknown project" />);
    expect(html).toContain("Could not create the spec: unknown project");
  });
});

describe("spec files and Approve", () => {
  it("a missing file: Approve disabled, waiting line", () => {
    const html = renderToStaticMarkup(<SpecDocs detail={detail()} onApprove={noop} />);
    expect(tag(html, "spec-approve")).toContain("disabled");
    expect(html).toContain("Waiting for the agent to write this file");
    expect(html).toContain('data-testid="spec-doc-missing"');
  });
  it("a written file: Approve enabled, markdown rendered with raw HTML escaped", () => {
    const html = renderToStaticMarkup(<SpecDocs detail={detail({ docs: { requirements: "# Reqs\n\n<script>x</script>" } })} onApprove={noop} />);
    expect(tag(html, "spec-approve")).not.toContain("disabled");
    expect(html).toMatch(/data-testid="spec-approve"[^>]*>Approve</);
    expect(html).toContain("<h1");
    expect(html).not.toContain("<script>");
  });
  it("an approved file: Un-approve and the Approved line", () => {
    const html = renderToStaticMarkup(
      <SpecDocs detail={detail({ docs: { requirements: "ok" } }, { phase: "design", approved: { requirements: true, design: false, tasks: false } })} onApprove={noop} initialTab="requirements" />,
    );
    expect(html).toMatch(/data-testid="spec-approve"[^>]*>Un-approve</);
    expect(html).toMatch(/data-testid="spec-doc-status"[^>]*>Approved</);
  });
  it("quick specs show no design tab", () => {
    const html = renderToStaticMarkup(<SpecDocs detail={detail({ needs: ["requirements", "tasks"] }, { type: "quick" })} onApprove={noop} />);
    expect(html).toContain('data-testid="spec-tab-requirements"');
    expect(html).toContain('data-testid="spec-tab-tasks"');
    expect(html).not.toContain('data-testid="spec-tab-design"');
  });
});

describe("decision cards", () => {
  it("marks the recommended option and shows an answered decision without buttons", () => {
    const html = renderToStaticMarkup(
      <DecisionCards
        onAnswer={noop}
        decisions={[
          { id: "d1", title: "Which file format?", options: ["CSV", "XLSX"], recommended: "CSV", answer: null },
          { id: "d2", title: "Who can download?", options: ["Leads", "Everyone"], answer: "Leads" },
        ]}
      />,
    );
    expect(html.match(/data-testid="spec-decision"/g)).toHaveLength(2);
    expect(html).toContain("CSV (recommended)");
    expect(html).toMatch(/data-recommended="true"[^>]*>CSV/);
    expect(html.match(/data-testid="spec-decision-option"/g)).toHaveLength(2);
    expect(html).toContain("Your answer: Leads");
  });
});

describe("Start building", () => {
  it("is disabled until phase ready", () => {
    for (const phase of ["requirements", "design", "tasks", "building", "done"] as const) {
      expect(canStartBuild({ phase })).toBe(false);
      expect(tag(renderToStaticMarkup(<BuildBar detail={detail({}, { phase })} onBuild={noop} onOpenBuilds={noop} />), "spec-start-build")).toContain("disabled");
    }
    expect(canStartBuild({ phase: "ready" })).toBe(true);
    const html = renderToStaticMarkup(<BuildBar detail={detail({}, { phase: "ready" })} onBuild={noop} onOpenBuilds={noop} />);
    expect(tag(html, "spec-start-build")).not.toContain("disabled");
    expect(html).toContain("waits for you to Accept it in Projects");
  });
  it("offers the Builds link once a build exists", () => {
    const html = renderToStaticMarkup(<BuildBar detail={detail({}, { phase: "building", buildId: "b1" })} onBuild={noop} onOpenBuilds={noop} />);
    expect(html).toContain('data-testid="spec-open-builds"');
  });
});

describe("one spec", () => {
  it("shows the blocking sentence above the files and the folder path", () => {
    const html = renderToStaticMarkup(
      <SpecDetailPanel
        detail={detail({ state: { decisions: [], blocking: "Waiting for you to pick a file format.", context: {} } })}
        onBack={noop}
        onApprove={noop}
        onAnswer={noop}
        onBuild={noop}
        onOpenBuilds={noop}
        onArchive={noop}
        onDelete={noop}
      />,
    );
    expect(html).toContain("Waiting for you to pick a file format.");
    expect(html.indexOf('data-testid="spec-blocking"')).toBeLessThan(html.indexOf('data-testid="spec-docs"'));
    expect(html).toContain("/repo/demo/.kiro/specs/csv-export");
    expect(html).toContain("the files stay in the project folder");
  });
});
