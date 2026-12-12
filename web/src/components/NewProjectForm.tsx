/**
 * web/src/components/NewProjectForm.tsx — New project: one required field
 * (Name), where it starts from (Blank / From a folder I have) and who builds
 * it (default: your chat AI). Everything else sits under Advanced.
 *
 *  - Blank: the server creates a starter git repo in the workspace with a
 *    passing test and registers it (POST /builds/projects/new).
 *  - From a folder I have: the folder picker, then the folder is registered
 *    as it is (POST /builds/projects). A folder Studio may not use yet is
 *    allowed first, and the form says so BEFORE the user confirms; that
 *    only happens for a git folder, and a failed create puts the allowed
 *    folders back. Nothing runs `git init`: a folder without git is never
 *    widened by New project. It gets the one fix and a separate choice,
 *    "Add to Vault Brain only", which states its own grant first.
 *
 * NewProjectFormView is stateless (the tests render it in node);
 * NewProjectForm owns the state and the server calls.
 */
import { useId, useState, type FormEvent } from "react";
import type { BuildProject } from "@shared/types";
import { looksWindowsPath } from "@shared/projects";
import { api } from "../api/client";
import { useStore } from "../store";
import { Field } from "./ops";
import { FolderPicker } from "./FolderPicker";
import { argvFromLines, argvLinesHint } from "../lib/editors";
import { FOLDER_ACCESS_LINE as BRAIN_FOLDER_ACCESS_LINE, foundLine } from "../lib/brain-folders";
import { addBrainFolderLive, folderAccessSnapshot, isGitFolderLive, restoreFolderAccess } from "../lib/brain-folders-live";
import { BRAIN_ONLY_HELP, FOLDER_ACCESS_LINE, NEEDS_GIT_LINE, newProjectProblem, projectFromFolder, type StartFrom } from "../lib/projects";

type Engine = { id: string; label: string };

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const help = { color: "var(--text-dim)", fontSize: 12, margin: "2px 0 0" } as const;

/** The server's starter templates (server/builds/new-project.ts), with the first build each suggests. */
export const STARTERS = {
  blank: { label: "Blank starter", firstBuild: 'Change hello() to greet by time of day ("Good morning, Sam!")' },
  "shift-report": { label: "Shift report (CSV to summary)", firstBuild: "Add the top 3 busiest hours to the summary" },
  "web-page": { label: "Simple web page", firstBuild: "Add a dark mode toggle to the page" },
} as const;
export type StarterId = keyof typeof STARTERS;

export interface NewProjectDraftState {
  name: string;
  startFrom: StartFrom;
  folder?: string | undefined;
  /** The picker's answer for `folder`: Studio may already use it. */
  insideRoot: boolean;
  /** `folder` is a git folder (false = it is not; undefined = not known yet). */
  gitTop?: boolean | undefined;
  engine: string;
  template: StarterId;
  branch: string;
  verify: string;
}

export interface NewProjectFormViewProps {
  draft: NewProjectDraftState;
  engines: Engine[];
  testId: string;
  busy: boolean;
  error?: string | undefined;
  onChange: (patch: Partial<NewProjectDraftState>) => void;
  onPickFolder: () => void;
  /** "Add to Vault Brain only": keep notes in a folder that cannot take builds. */
  onBrainOnly?: () => void;
  onSubmit: () => void;
  onCancel: () => void;
}

export function NewProjectFormView({ draft, engines, testId, busy, error, onChange, onPickFolder, onBrainOnly, onSubmit, onCancel }: NewProjectFormViewProps) {
  const ids = { name: useId(), engine: useId(), from: useId(), template: useId(), branch: useId(), verify: useId() };
  const fromFolder = draft.startFrom === "folder";
  const verifyHint = fromFolder ? argvLinesHint(draft.verify) : undefined;
  const problem = newProjectProblem(draft);
  const blocked = busy || problem !== undefined || Boolean(verifyHint);
  const notGit = fromFolder && Boolean(draft.folder) && draft.gitTop === false;
  // A git folder outside the allowed folders: the button says what pressing it does.
  const needsAccess = fromFolder && Boolean(draft.folder) && !draft.insideRoot && !notGit;
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!blocked) onSubmit();
      }}
      aria-label="New project"
      className="vs-cc-template-form"
      data-testid={testId}
    >
      <Field label="Name" htmlFor={ids.name}>
        <input id={ids.name} className="vs-input" data-testid={`${testId}-name`} maxLength={120} placeholder="e.g. Shift Report" value={draft.name} onChange={(e) => onChange({ name: e.target.value })} />
        <p style={help}>What you call it. You can change it later.</p>
      </Field>
      <Field label="Start from" htmlFor={ids.from}>
        <select id={ids.from} className="vs-select" data-testid={`${testId}-from`} value={draft.startFrom} onChange={(e) => onChange({ startFrom: e.target.value as StartFrom })}>
          <option value="blank">Blank</option>
          <option value="folder">From a folder I have</option>
        </select>
        <p style={help}>{fromFolder ? "Use a folder that is already on this computer." : "Studio makes a new folder with a starter test."}</p>
      </Field>
      {fromFolder && (
        <div style={{ marginBottom: 8 }} data-testid={`${testId}-folder`}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-pick`} onClick={onPickFolder}>
              {draft.folder ? "Pick another folder" : "Pick a folder"}
            </button>
            {draft.folder && <span className="mono" data-testid={`${testId}-folder-path`} style={{ fontSize: 12, overflowWrap: "anywhere", minWidth: 0 }}>{draft.folder}</span>}
          </div>
          {!draft.folder && <p style={help}>Builds need a git folder.</p>}
          {needsAccess && <p role="note" data-testid={`${testId}-access`} style={{ ...help, color: "var(--warn)" }}>{FOLDER_ACCESS_LINE}</p>}
          {notGit && (
            // Not a git folder: New project never widens access for it. Keeping
            // notes there is a separate choice, and its grant is said first.
            <div data-testid={`${testId}-brain-only`} style={{ marginTop: 6 }}>
              <p role="note" data-testid={`${testId}-needs-git`} style={{ ...help, color: "var(--warn)" }}>{NEEDS_GIT_LINE}</p>
              {!draft.insideRoot && <p role="note" data-testid={`${testId}-brain-only-access`} style={{ ...help, color: "var(--warn)" }}>{BRAIN_FOLDER_ACCESS_LINE}</p>}
              <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-brain-only-add`} style={{ marginTop: 4 }} disabled={busy} onClick={onBrainOnly}>
                Add to Vault Brain only
              </button>
              <p style={help}>{BRAIN_ONLY_HELP}</p>
            </div>
          )}
        </div>
      )}
      <Field label="Who builds it" htmlFor={ids.engine}>
        <select id={ids.engine} className="vs-select" data-testid={`${testId}-engine`} value={draft.engine} onChange={(e) => onChange({ engine: e.target.value })}>
          <option value="">Your chat AI (default)</option>
          {engines.map((en) => <option key={en.id} value={en.id}>{en.label}</option>)}
        </select>
        <p style={help}>The AI that writes the code for each task.</p>
      </Field>
      <details data-testid={`${testId}-advanced`} style={{ marginBottom: 8 }}>
        <summary style={{ cursor: "pointer", fontSize: 13 }}>Advanced</summary>
        <div style={{ paddingTop: 8 }}>
          {fromFolder ? (
            <>
              <Field label="Git branch" htmlFor={ids.branch}>
                <input id={ids.branch} className="vs-input mono" data-testid={`${testId}-branch`} placeholder="blank = read from git" value={draft.branch} onChange={(e) => onChange({ branch: e.target.value })} />
                <p style={help}>Finished tasks merge into this branch.</p>
              </Field>
              <Field label="Check command (one argument per line)" htmlFor={ids.verify}>
                <textarea id={ids.verify} className="vs-textarea mono" rows={3} data-testid={`${testId}-verify`} placeholder={"npm\ntest"} value={draft.verify} aria-invalid={verifyHint ? true : undefined} onChange={(e) => onChange({ verify: e.target.value })} />
                <p style={verifyHint ? { ...help, color: "var(--warn)" } : help}>{verifyHint ?? "Blank: Studio finds your test command."}</p>
              </Field>
            </>
          ) : (
            <Field label="Starter" htmlFor={ids.template}>
              <select id={ids.template} className="vs-select" data-testid={`${testId}-template`} value={draft.template} onChange={(e) => onChange({ template: e.target.value as StarterId })}>
                {Object.entries(STARTERS).map(([id, t]) => <option key={id} value={id}>{t.label}</option>)}
              </select>
              <p style={help}>The example files the new folder starts with.</p>
            </Field>
          )}
          <p style={help}>Change setup and other details later with Edit.</p>
        </div>
      </details>
      <div className="vs-cc-row-actions">
        <button type="submit" className="vs-btn" data-testid={`${testId}-save`} disabled={blocked}>
          {busy ? "Creating…" : needsAccess ? "Allow and create project" : "Create project"}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-cancel`} onClick={onCancel}>Cancel</button>
      </div>
      {/* Why the button is off, in one line (the git reason has its own line by the folder). */}
      {problem && !notGit && !busy && <p style={help} data-testid={`${testId}-problem`}>{problem}</p>}
      {error && <div role="alert" className="vs-cc-err" data-testid={`${testId}-error`}>{error}</div>}
    </form>
  );
}

export interface NewProjectFormProps {
  engines: Engine[];
  testId: string;
  /** `firstBuild` is the starter's suggested first task (Blank only). */
  onSaved: (p: BuildProject, firstBuild: string | undefined) => void;
  /** "Add to Vault Brain only" worked; `line` says what was found. */
  onAddedToBrain: (line: string) => void;
  onCancel: () => void;
}

export const EMPTY_NEW_PROJECT: NewProjectDraftState = { name: "", startFrom: "blank", insideRoot: true, engine: "", template: "blank", branch: "", verify: "" };

export function NewProjectForm({ engines, testId, onSaved, onAddedToBrain, onCancel }: NewProjectFormProps) {
  const [draft, setDraft] = useState<NewProjectDraftState>(EMPTY_NEW_PROJECT);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  // The picker opens where projects usually live: the first allowed folder
  // (when it is written as a full path; else the picker's own start).
  const firstRoot = useStore((s) => s.config?.workspaceRoots?.[0]);
  const pickerStart = firstRoot && (firstRoot.startsWith("/") || looksWindowsPath(firstRoot)) ? firstRoot : undefined;

  async function submit(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    try {
      const engine = draft.engine || undefined;
      if (draft.startFrom === "blank") {
        onSaved(await api.newBuildProject({ name: draft.name.trim(), template: draft.template, ...(engine ? { engine } : {}) }), STARTERS[draft.template].firstBuild);
        return;
      }
      const verify = argvFromLines(draft.verify);
      const r = await projectFromFolder(
        { name: draft.name, folder: draft.folder ?? "", insideRoot: draft.insideRoot, engine },
        {
          isGitFolder: isGitFolderLive,
          accessSnapshot: folderAccessSnapshot,
          allowFolder: (folder) => addBrainFolderLive(folder, false),
          restoreAccess: restoreFolderAccess,
          register: (body) => api.registerBuildProject({ ...body, ...(draft.branch.trim() ? { defaultBranch: draft.branch.trim() } : {}), ...(verify.length > 0 ? { verifyCommand: verify } : {}) }),
        },
      );
      if (r.ok) {
        onSaved(r.project, undefined);
        return;
      }
      // Not a git folder: the form now offers "Add to Vault Brain only" in place of an error.
      if (r.notGit) {
        setDraft((d) => ({ ...d, gitTop: false }));
        return;
      }
      // Only when putting the lists back failed: the folder is allowed, so a second press does not ask again.
      if (r.allowed) setDraft((d) => ({ ...d, insideRoot: true }));
      setErr(r.error);
      // A folder that stayed allowed may already show as a project in the list.
      if (r.allowed) void useStore.getState().refreshProjects();
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setBusy(false);
    }
  }

  /** "Add to Vault Brain only": the same add as the Vault Brain page, with no build set-up. */
  async function brainOnly(): Promise<void> {
    if (!draft.folder) return;
    setBusy(true);
    setErr(undefined);
    try {
      const r = await addBrainFolderLive(draft.folder, draft.insideRoot);
      if (!r.ok) {
        setErr(r.error);
        return;
      }
      await useStore.getState().refreshProjects();
      onAddedToBrain(r.added ? `Added to Vault Brain. ${foundLine(r)}` : foundLine(r));
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setBusy(false);
    }
  }

  /** After a pick: ask the server whether the folder is a git folder (unknown stays unknown). */
  function checkGit(folder: string): void {
    isGitFolderLive(folder).then(
      (gitTop) => setDraft((d) => (d.folder === folder ? { ...d, gitTop } : d)),
      () => undefined,
    );
  }

  return (
    <>
      <NewProjectFormView
        draft={draft}
        engines={engines}
        testId={testId}
        busy={busy}
        error={err}
        onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
        onPickFolder={() => setPicking(true)}
        onBrainOnly={() => void brainOnly()}
        onSubmit={() => void submit()}
        onCancel={onCancel}
      />
      {picking && (
        <FolderPicker
          title="Pick the project's folder"
          scope="home"
          {...(pickerStart ? { start: pickerStart } : {})}
          onPick={(p, info) => {
            setDraft((d) => ({ ...d, folder: p, insideRoot: info.insideRoot, gitTop: undefined }));
            setErr(undefined);
            checkGit(p);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}
