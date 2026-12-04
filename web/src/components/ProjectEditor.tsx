/**
 * web/src/components/ProjectEditor.tsx — S3: add, edit and remove build
 * projects from the UI (the Command Centre's Projects card and the Builds
 * view), so any of the user's own git repositories can be built, not only
 * Vault Studio itself through its template.
 *
 * Add needs a name and the repository's absolute path; the server works out
 * the id (a slug of the name), the default branch (from git) and the verify
 * command (from package.json / Makefile / Cargo.toml / go.mod) when they are
 * left blank, and says plainly why a path is refused (not absolute, not the
 * top of a git repository, outside every workspace root, inside the data
 * home). There is no folder picker on this branch, so the path is typed and
 * checked as you type for the one rule the browser can judge (absolute).
 *
 * Commands are typed one argument per line and sent as argv arrays; the
 * browser never splits a command line. Remove asks first and is refused by
 * the server while a build of the project is queued, running or waiting for
 * review.
 */
import { useId, useState, type FormEvent } from "react";
import type { BuildProject } from "@shared/types";
import { api } from "../api/client";
import { ConfirmDialog, Field } from "./ops";
import { argvFromLines, argvLinesHint, argvToLines, repoPathHint } from "../lib/editors";

type Engine = { id: string; label: string };

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const hintStyle = { color: "var(--warn)", fontSize: 12, margin: "2px 0 0" } as const;

export interface ProjectFormProps {
  /** Omitted for Add. */
  project?: BuildProject;
  engines: Engine[];
  testId: string;
  onSaved: (project: BuildProject) => void;
  onCancel: () => void;
}

export function ProjectForm({ project, engines, testId, onSaved, onCancel }: ProjectFormProps) {
  const ids = { name: useId(), repo: useId(), branch: useId(), verify: useId(), setup: useId(), engine: useId(), repoHint: useId(), verifyHint: useId() };
  const editing = project !== undefined;
  const [name, setName] = useState(project?.name ?? "");
  const [repoPath, setRepoPath] = useState(project?.repoPath ?? "");
  const [branch, setBranch] = useState(project?.baseBranch ?? "");
  const [verify, setVerify] = useState(argvToLines(project?.verify));
  const [setup, setSetup] = useState(argvToLines(project?.setup));
  const [engine, setEngine] = useState(project?.engine ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const pathHint = repoPathHint(repoPath);
  const verifyHint = argvLinesHint(verify) ?? (editing && argvFromLines(verify).length === 0 ? "A project needs a verify command." : undefined);
  const setupHint = argvLinesHint(setup);
  const blocked = busy || !name.trim() || !repoPath.trim() || Boolean(pathHint || verifyHint || setupHint);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (blocked) return;
    setBusy(true);
    setErr(undefined);
    try {
      const verifyArgv = argvFromLines(verify);
      const saved = project
        ? await api.updateBuildProject(project.id, {
            name: name.trim(),
            repoPath: repoPath.trim(),
            ...(branch.trim() ? { baseBranch: branch.trim() } : {}),
            verify: verifyArgv,
            setup: argvFromLines(setup).length > 0 ? argvFromLines(setup) : null,
            engine: engine || null,
          })
        : await api.registerBuildProject({
            name: name.trim(),
            repoPath: repoPath.trim(),
            ...(branch.trim() ? { defaultBranch: branch.trim() } : {}),
            ...(verifyArgv.length > 0 ? { verifyCommand: verifyArgv } : {}),
            ...(engine ? { engine } : {}),
          });
      onSaved(saved);
    } catch (e2) {
      setErr(errMessage(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={editing ? `Edit ${project.name}` : "Add project"} className="vs-cc-template-form" data-testid={testId}>
      <Field label="Name" htmlFor={ids.name}>
        <input id={ids.name} className="vs-input" data-testid={`${testId}-name`} maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Repository path (absolute, the folder that holds .git, under a workspace root)" htmlFor={ids.repo}>
        <input
          id={ids.repo}
          className="vs-input mono"
          data-testid={`${testId}-repo`}
          value={repoPath}
          aria-invalid={pathHint ? true : undefined}
          aria-describedby={pathHint ? ids.repoHint : undefined}
          onChange={(e) => setRepoPath(e.target.value)}
        />
        {pathHint && <p id={ids.repoHint} style={hintStyle}>{pathHint}</p>}
      </Field>
      <div className="vs-cc-pair">
        <Field label={editing ? "Base branch" : "Git branch (leave blank)"} htmlFor={ids.branch}>
          <input id={ids.branch} className="vs-input mono" data-testid={`${testId}-branch`} placeholder="blank = main, read from git" value={branch} onChange={(e) => setBranch(e.target.value)} />
        </Field>
        <Field label="Engine" htmlFor={ids.engine}>
          <select id={ids.engine} className="vs-select" data-testid={`${testId}-engine`} value={engine} onChange={(e) => setEngine(e.target.value)}>
            <option value="">default</option>
            {engines.map((en) => <option key={en.id} value={en.id}>{en.label}</option>)}
          </select>
        </Field>
      </div>
      <div className="vs-cc-pair">
        <Field label={editing ? "Verify command (one argument per line)" : "Verify command (one argument per line; blank: detected)"} htmlFor={ids.verify}>
          <textarea
            id={ids.verify}
            className="vs-textarea mono"
            rows={3}
            data-testid={`${testId}-verify`}
            value={verify}
            placeholder={"npm\ntest"}
            aria-invalid={verifyHint ? true : undefined}
            aria-describedby={verifyHint ? ids.verifyHint : undefined}
            onChange={(e) => setVerify(e.target.value)}
          />
          {verifyHint && <p id={ids.verifyHint} style={hintStyle}>{verifyHint}</p>}
        </Field>
        {editing && (
          <Field label="Setup command (optional, one argument per line)" htmlFor={ids.setup}>
            <textarea id={ids.setup} className="vs-textarea mono" rows={3} data-testid={`${testId}-setup`} value={setup} placeholder={"npm\nci"} onChange={(e) => setSetup(e.target.value)} />
            {setupHint && <p style={hintStyle}>{setupHint}</p>}
          </Field>
        )}
      </div>
      <div className="vs-cc-row-actions">
        <button type="submit" className="vs-btn" data-testid={`${testId}-save`} disabled={blocked}>
          {busy ? "Saving…" : editing ? "Save project" : "Add project"}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-cancel`} onClick={onCancel}>Cancel</button>
      </div>
      {err && <div role="alert" className="vs-cc-err" data-testid={`${testId}-error`}>{err}</div>}
    </form>
  );
}

export interface ProjectManagerProps {
  projects: BuildProject[];
  engines: Engine[];
  /** Prefix for every test id ("cc" in the Command Centre, "ci" in Builds); each row is `<prefix>-project-<id>`. */
  prefix: string;
  onChanged: () => void;
}

/** The project list with Add project, and Edit / Remove on each row. */
/**
 * New project: one name (and an optional engine). The server creates a
 * starter git repo in the workspace with a passing test and registers it.
 */
/** The server's starter templates (server/builds/new-project.ts), with the first build each suggests. */
const STARTERS = {
  blank: { label: "Blank starter", firstBuild: 'Change hello() to greet by time of day ("Good morning, Sam!")' },
  "shift-report": { label: "Shift report (CSV to summary)", firstBuild: "Add the top 3 busiest hours to the summary" },
  "web-page": { label: "Simple web page", firstBuild: "Add a dark mode toggle to the page" },
} as const;

export function NewProjectForm({ engines, testId, onSaved, onCancel }: { engines: Engine[]; testId: string; onSaved: (p: BuildProject, firstBuild: string) => void; onCancel: () => void }) {
  const ids = { name: useId(), engine: useId(), template: useId() };
  const [name, setName] = useState("");
  const [engine, setEngine] = useState(engines.find((e) => e.id === "kiro-cli")?.id ?? "");
  const [template, setTemplate] = useState<keyof typeof STARTERS>("blank");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setErr(undefined);
    try {
      onSaved(await api.newBuildProject({ name: name.trim(), template, ...(engine ? { engine } : {}) }), STARTERS[template].firstBuild);
    } catch (e2) {
      setErr(errMessage(e2));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} aria-label="New project" className="vs-cc-template-form" data-testid={testId}>
      <p className="vs-cc-muted vs-flush-top">Studio creates the folder, sets up git and adds a starter test. You only pick a name.</p>
      <div className="vs-cc-pair">
        <Field label="Project name" htmlFor={ids.name}>
          <input id={ids.name} className="vs-input" data-testid={`${testId}-name`} maxLength={120} placeholder="e.g. Shift Report" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Start from" htmlFor={ids.template}>
          <select id={ids.template} className="vs-select" data-testid={`${testId}-template`} value={template} onChange={(e) => setTemplate(e.target.value as keyof typeof STARTERS)}>
            {Object.entries(STARTERS).map(([id, t]) => <option key={id} value={id}>{t.label}</option>)}
          </select>
        </Field>
        <Field label="Who builds it" htmlFor={ids.engine}>
          <select id={ids.engine} className="vs-select" data-testid={`${testId}-engine`} value={engine} onChange={(e) => setEngine(e.target.value)}>
            <option value="">default</option>
            {engines.map((en) => <option key={en.id} value={en.id}>{en.label}</option>)}
          </select>
        </Field>
      </div>
      <div className="vs-cc-row-actions">
        <button type="submit" className="vs-btn" data-testid={`${testId}-save`} disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create project"}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-cancel`} onClick={onCancel}>Cancel</button>
      </div>
      {err && <div role="alert" className="vs-cc-err" data-testid={`${testId}-error`}>{err}</div>}
    </form>
  );
}

export function ProjectManager({ projects, engines, prefix, onChanged }: ProjectManagerProps) {
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | undefined>();
  const [removing, setRemoving] = useState<BuildProject | undefined>();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();

  function saved(text: string) {
    setAdding(false);
    setEditing(undefined);
    setMsg({ ok: true, text });
    onChanged();
  }

  async function remove(p: BuildProject) {
    setRemoving(undefined);
    try {
      await api.deleteBuildProject(p.id);
      setMsg({ ok: true, text: `Removed "${p.name}". The repository and its branches are untouched.` });
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: errMessage(e) });
    }
  }

  return (
    <div data-testid={`${prefix}-project-manager`}>
      {projects.length === 0 ? (
        <p className="vs-cc-muted vs-flush-top">No build projects yet. Click New project to start one.</p>
      ) : (
        <ul className="vs-cc-list">
          {projects.map((p) => (
            <li key={p.id} data-testid={`${prefix}-project-${p.id}`} className="vs-cc-item">
              <div className="vs-cc-item-head">
                <strong>{p.name}</strong> <span className="vs-chip">{p.baseBranch}</span>
                <span className="vs-chip mono">{p.verify.join(" ")}</span>
                {p.engine && <span className="vs-chip">engine {p.engine}</span>}
                <span className="vs-topbar-spacer" />
                <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${prefix}-project-edit-${p.id}`} aria-expanded={editing === p.id} onClick={() => { setEditing(editing === p.id ? undefined : p.id); setAdding(false); setMsg(undefined); }}>
                  Edit
                </button>
                <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${prefix}-project-remove-${p.id}`} onClick={() => setRemoving(p)}>
                  Remove
                </button>
              </div>
              <div className="vs-cc-muted mono" style={{ fontSize: 12, overflowWrap: "anywhere" }}>{p.repoPath}</div>
              {editing === p.id && (
                <ProjectForm project={p} engines={engines} testId={`${prefix}-project-form`} onSaved={(np) => saved(`Saved "${np.name}".`)} onCancel={() => setEditing(undefined)} />
              )}
            </li>
          ))}
        </ul>
      )}
      {creating ? (
        <NewProjectForm
          engines={engines}
          testId={`${prefix}-project-new-form`}
          onSaved={(np, firstBuild) => { setCreating(false); saved(`Created "${np.name}". Try this as your first build: "${firstBuild}".`); }}
          onCancel={() => setCreating(false)}
        />
      ) : adding ? (
        <ProjectForm
          engines={engines}
          testId={`${prefix}-project-form`}
          onSaved={(np) => saved(`Added "${np.name}" (${np.id}): base branch ${np.baseBranch}, verify ${np.verify.join(" ")}.`)}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <div style={{ display: "flex", gap: 8 }} className="vs-cc-inline-form-gap">
          <button type="button" className="vs-btn" data-testid={`${prefix}-project-new`} onClick={() => { setCreating(true); setEditing(undefined); setMsg(undefined); }}>
            New project
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${prefix}-project-add`} onClick={() => { setAdding(true); setEditing(undefined); setMsg(undefined); }}>
            Add existing repo
          </button>
        </div>
      )}
      {msg && <div role="status" data-testid={`${prefix}-project-msg`} className={msg.ok ? "vs-cc-muted" : "vs-cc-err"}>{msg.text}</div>}
      <ConfirmDialog
        open={removing !== undefined}
        testId={`${prefix}-project-remove-confirm`}
        title={`Remove "${removing?.name ?? ""}"?`}
        confirmLabel="Remove project"
        tone="danger"
        onConfirm={() => removing && void remove(removing)}
        onCancel={() => setRemoving(undefined)}
      >
        Vault Studio forgets the project and its backlog. The repository, its branches and past build records stay. A project with a build that is
        queued, running or waiting for review cannot be removed.
      </ConfirmDialog>
    </div>
  );
}
