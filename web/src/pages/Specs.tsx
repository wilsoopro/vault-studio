/**
 * web/src/pages/Specs.tsx — the Specs view (Spec Builder, native).
 *
 *   idea -> requirements.md -> design.md -> tasks.md -> one build
 *
 * The list shows every spec with its phase (Req > Design > Tasks > Build).
 * "New spec" takes a Builds project, a type and the idea; the server makes
 * the folder under <repoPath>/.kiro/specs/<name>/, opens a chat session with
 * the `spec` agent and sends it the idea.
 *
 * One spec: the left column is that chat session (the SAME Transcript and
 * Composer as Chat: the session is opened in the active pane the way Chat
 * opens one, so it also stays a tab there). The right column shows the
 * agent's questions as decision cards, the files it wrote (rendered with the
 * app's markdown renderer, which escapes raw HTML), and an Approve button per
 * file. "Start building" is allowed only once every needed file is approved;
 * the build then waits for Accept in Projects like any other.
 *
 * The title and idea are user-typed and the decision text is agent-written:
 * all of it renders as plain text. The page polls the open spec every 5 s and
 * also refreshes on the SPEC_STREAM nudge.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SPEC_DOC_FILE, SPEC_DOCS, SPEC_STREAM, type BuildProject, type Spec, type SpecDecision, type SpecDetail, type SpecDoc, type SpecPhase, type SpecType } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { useStreamNudges } from "../components/ops";
import { Markdown } from "../components/cards";
import { Transcript } from "../components/Transcript";
import { Composer } from "../components/Composer";

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export const SPEC_POLL_MS = 5_000;

export const SPEC_TYPE_HELP: Record<SpecType, { label: string; help: string }> = {
  feature: { label: "Feature", help: "Something new: the agent writes requirements, then a design, then a task list." },
  bug: { label: "Bug", help: "Something broken: the agent writes what is wrong and how to check the fix, then a design and tasks." },
  quick: { label: "Quick", help: "A small change: the agent writes requirements and a task list and skips the design." },
};

export const DOC_LABEL: Record<SpecDoc, string> = { requirements: "Req", design: "Design", tasks: "Tasks" };

/** Which docs a spec of this type needs (the server says the same in SpecDetail.needs). */
export function docsNeeded(type: SpecType): SpecDoc[] {
  return type === "quick" ? ["requirements", "tasks"] : [...SPEC_DOCS];
}

export type DocStatus = "approved" | "written" | "missing";

export function docStatus(detail: SpecDetail, doc: SpecDoc): DocStatus {
  if (detail.spec.approved[doc]) return "approved";
  return typeof detail.docs[doc] === "string" ? "written" : "missing";
}

export const DOC_STATUS_TEXT: Record<DocStatus, string> = {
  approved: "Approved",
  written: "Written. Read it, then approve it, or ask for changes in the chat.",
  missing: "Waiting for the agent to write this file",
};

/** "Start building" is allowed only in phase ready. */
export function canStartBuild(spec: Pick<Spec, "phase">): boolean {
  return spec.phase === "ready";
}

/** The step chips (Req > Design > Tasks > Build) and which one the spec is on. */
export function phaseSteps(spec: Pick<Spec, "type" | "phase">): { id: string; label: string; state: "done" | "current" | "todo" }[] {
  const ids: string[] = [...docsNeeded(spec.type), "build"];
  const at = (p: SpecPhase): number => {
    if (p === "ready" || p === "building") return ids.indexOf("build");
    if (p === "done") return ids.length;
    const i = ids.indexOf(p);
    return i < 0 ? 0 : i;
  };
  const cur = at(spec.phase);
  return ids.map((id, i) => ({
    id,
    label: id === "build" ? "Build" : DOC_LABEL[id as SpecDoc],
    state: i < cur ? "done" : i === cur ? "current" : "todo",
  }));
}

export function PhaseChip({ spec }: { spec: Pick<Spec, "type" | "phase"> }) {
  if (spec.phase === "archived") return <span className="vs-chip" data-testid="spec-phase">Archived</span>;
  return (
    <span data-testid="spec-phase" data-phase={spec.phase} style={{ display: "inline-flex", flexWrap: "wrap", gap: 4, alignItems: "center" }}>
      {phaseSteps(spec).map((s, i) => (
        <span key={s.id} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          {i > 0 && <span aria-hidden="true" className="vs-cc-muted">›</span>}
          <span
            className="vs-chip"
            data-state={s.state}
            style={{ opacity: s.state === "todo" ? 0.55 : 1, fontWeight: s.state === "current" ? 700 : 400 }}
            title={s.state === "done" ? `${s.label}: done` : s.state === "current" ? `${s.label}: now` : `${s.label}: later`}
          >
            {s.state === "done" ? "✓ " : ""}
            {s.label}
          </span>
        </span>
      ))}
    </span>
  );
}

export function SpecList({ specs, projects, onOpen }: { specs: Spec[]; projects: BuildProject[]; onOpen: (id: string) => void }) {
  if (specs.length === 0) {
    return (
      <p className="vs-cc-muted" data-testid="specs-empty">
        No specs yet. Use the form below to write down an idea; the agent turns it into requirements, a design and tasks.
      </p>
    );
  }
  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  return (
    <ul data-testid="specs-list" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 6 }}>
      {specs.map((s) => (
        <li key={s.id} data-testid="spec-row" className="vs-card" style={{ padding: 8, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", minWidth: 0 }}>
          <strong style={{ overflowWrap: "anywhere", minWidth: 0 }}>{s.title}</strong>
          <span className="vs-chip">{SPEC_TYPE_HELP[s.type].label}</span>
          <span className="vs-cc-muted" style={{ overflowWrap: "anywhere" }}>{projectName(s.projectId)}</span>
          <PhaseChip spec={s} />
          <span style={{ flex: 1 }} />
          <button type="button" className="vs-btn" data-testid="spec-open" onClick={() => onOpen(s.id)}>
            Open
          </button>
        </li>
      ))}
    </ul>
  );
}

export function NewSpecForm({
  projects,
  onCreate,
  busy = false,
  error,
  onOpenBuilds,
}: {
  projects: BuildProject[];
  onCreate: (input: { projectId: string; title: string; type: SpecType; idea: string }) => void;
  busy?: boolean;
  error?: string;
  onOpenBuilds?: () => void;
}) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [type, setType] = useState<SpecType>("feature");
  const [idea, setIdea] = useState("");
  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(projects[0].id);
  }, [projects, projectId]);
  const ready = Boolean(projectId) && title.trim().length > 0 && idea.trim().length > 0 && !busy;

  return (
    <form
      data-testid="spec-new-form"
      className="vs-card"
      style={{ padding: 12, display: "grid", gap: 10, minWidth: 0 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onCreate({ projectId, title: title.trim(), type, idea: idea.trim() });
      }}
    >
      <h3 style={{ margin: 0, fontSize: 14 }}>New spec</h3>
      {projects.length === 0 ? (
        <p className="vs-cc-muted" data-testid="spec-no-projects" style={{ margin: 0 }}>
          A spec needs a project to live in. Register one in Projects first, then come back here.{" "}
          {onOpenBuilds && (
            <button type="button" className="vs-btn-ghost vs-btn" onClick={onOpenBuilds}>
              Open Projects
            </button>
          )}
        </p>
      ) : (
        <label className="vs-field">
          <span className="vs-field-label">Project (the spec files are saved in its folder)</span>
          <select className="vs-select" data-testid="spec-project" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="vs-field">
        <span className="vs-field-label">Name it in a few words</span>
        <input
          className="vs-input"
          data-testid="spec-title"
          maxLength={200}
          placeholder="e.g. Export the pick list to CSV"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <fieldset style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 4 }}>
        <legend className="vs-field-label" style={{ marginBottom: 4 }}>What kind of change</legend>
        {(Object.keys(SPEC_TYPE_HELP) as SpecType[]).map((t) => (
          <label key={t} style={{ display: "flex", gap: 6, alignItems: "baseline" }}>
            <input type="radio" name="spec-type" data-testid={`spec-type-${t}`} value={t} checked={type === t} onChange={() => setType(t)} />
            <span>
              <strong>{SPEC_TYPE_HELP[t].label}</strong> <span className="vs-cc-muted">{SPEC_TYPE_HELP[t].help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <label className="vs-field">
        <span className="vs-field-label">Describe the idea: what should change, and for whom</span>
        <textarea
          className="vs-textarea"
          data-testid="spec-idea"
          rows={5}
          maxLength={20_000}
          placeholder="e.g. Shift leads want to download today's pick list as a CSV from the Pick page, with one row per bin and the picker's login, so they can share it in the morning meeting."
          value={idea}
          onChange={(e) => setIdea(e.target.value)}
        />
      </label>
      {error && (
        <div role="alert" className="vs-cc-err">
          Could not create the spec: {error}
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <button type="submit" className="vs-btn" data-testid="spec-create" disabled={!ready}>
          {busy ? "Creating…" : "Create"}
        </button>
        <span className="vs-cc-muted" style={{ fontSize: 12 }}>
          Makes the spec folder in the project and starts a chat where the agent asks questions and writes the requirements.
        </span>
      </div>
    </form>
  );
}

export function DecisionCards({ decisions, onAnswer, busyId }: { decisions: SpecDecision[]; onAnswer: (decisionId: string, answer: string) => void; busyId?: string }) {
  if (decisions.length === 0) return null;
  return (
    <section aria-label="Questions from the agent" data-testid="spec-decisions" style={{ display: "grid", gap: 8 }}>
      {decisions.map((d) => (
        <div key={d.id} className="vs-card" data-testid="spec-decision" data-answered={d.answer !== null} style={{ padding: 10, minWidth: 0 }}>
          <div style={{ fontWeight: 600, overflowWrap: "anywhere" }}>{d.title}</div>
          {d.answer !== null ? (
            <div data-testid="spec-decision-answer" className="vs-cc-muted" style={{ overflowWrap: "anywhere" }}>
              Your answer: {d.answer}
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                {d.options.map((o) => (
                  <button
                    key={o}
                    type="button"
                    className="vs-btn"
                    data-testid="spec-decision-option"
                    data-recommended={d.recommended === o}
                    disabled={busyId === d.id}
                    style={{ overflowWrap: "anywhere", maxWidth: "100%" }}
                    onClick={() => onAnswer(d.id, o)}
                  >
                    {o}
                    {d.recommended === o ? " (recommended)" : ""}
                  </button>
                ))}
              </div>
              <div className="vs-cc-muted" style={{ fontSize: 12, marginTop: 4 }}>
                Clicking an answer saves it and sends it to the agent in the chat.
              </div>
            </>
          )}
        </div>
      ))}
    </section>
  );
}

export function SpecDocs({
  detail,
  onApprove,
  busyDoc,
  initialTab,
}: {
  detail: SpecDetail;
  onApprove: (doc: SpecDoc, approved: boolean) => void;
  busyDoc?: SpecDoc;
  initialTab?: SpecDoc;
}) {
  const theme = useStore((s) => s.theme);
  const needs = detail.needs.length > 0 ? detail.needs : docsNeeded(detail.spec.type);
  const [tab, setTab] = useState<SpecDoc>(initialTab && needs.includes(initialTab) ? initialTab : (needs.find((d) => docStatus(detail, d) !== "approved") ?? needs[0]!));
  const doc = needs.includes(tab) ? tab : needs[0]!;
  const status = docStatus(detail, doc);
  const text = detail.docs[doc];
  const approved = status === "approved";
  return (
    <section aria-label="Spec files" data-testid="spec-docs" className="vs-card" style={{ padding: 10, minWidth: 0 }}>
      <div role="tablist" aria-label="Spec files" style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
        {needs.map((d) => (
          <button
            key={d}
            type="button"
            role="tab"
            aria-selected={d === doc}
            data-testid={`spec-tab-${d}`}
            data-status={docStatus(detail, d)}
            className={d === doc ? "vs-btn" : "vs-btn-ghost vs-btn"}
            onClick={() => setTab(d)}
          >
            {SPEC_DOC_FILE[d]}
            {docStatus(detail, d) === "approved" ? " ✓" : ""}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 8 }}>
        <button
          type="button"
          className="vs-btn"
          data-testid="spec-approve"
          disabled={status === "missing" || busyDoc === doc}
          onClick={() => onApprove(doc, !approved)}
        >
          {approved ? "Un-approve" : "Approve"}
        </button>
        <span data-testid="spec-doc-status" data-status={status} className="vs-cc-muted">
          {DOC_STATUS_TEXT[status]}
        </span>
      </div>
      <div className="vs-cc-muted" style={{ fontSize: 12, marginBottom: 8 }}>
        {approved
          ? "Un-approve sends this file back for changes; the agent can then edit it again."
          : "Approve tells the agent this file is final and it moves on to the next one."}
      </div>
      {typeof text === "string" ? (
        <div data-testid="spec-doc-body" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          <Markdown text={text} theme={theme} />
        </div>
      ) : (
        <p className="vs-cc-muted" data-testid="spec-doc-missing">
          {SPEC_DOC_FILE[doc]} does not exist yet. Answer the agent's questions in the chat and it will write it.
        </p>
      )}
    </section>
  );
}

export function BuildBar({
  detail,
  onBuild,
  onOpenBuilds,
  busy = false,
  error,
}: {
  detail: SpecDetail;
  onBuild: () => void;
  onOpenBuilds: () => void;
  busy?: boolean;
  error?: string;
}) {
  const { spec } = detail;
  const allowed = canStartBuild(spec);
  return (
    <section aria-label="Build" data-testid="spec-build" className="vs-card" style={{ padding: 10, display: "grid", gap: 6, minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <button type="button" className="vs-btn" data-testid="spec-start-build" disabled={!allowed || busy} onClick={onBuild}>
          {busy ? "Starting…" : "Start building"}
        </button>
        {spec.buildId && (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="spec-open-builds" onClick={onOpenBuilds}>
            Open the build in Projects
          </button>
        )}
      </div>
      <div className="vs-cc-muted" style={{ fontSize: 12 }}>
        {spec.phase === "building"
          ? "The build is running or waiting for your review. Nothing is merged until you Accept it in Projects."
          : spec.phase === "done"
            ? "The build was accepted."
            : allowed && spec.buildId
              ? "The last build was rejected, failed or cancelled. You can start a new one from the same tasks.md."
              : allowed
              ? "Queues one build that follows tasks.md. It waits for you to Accept it in Projects."
              : "Available once every file above is approved."}
      </div>
      {error && (
        <div role="alert" className="vs-cc-err">
          Could not start the build: {error}
        </div>
      )}
    </section>
  );
}

/** The spec's chat: the session opened in the active pane, shown with Chat's own components. */
function SpecChat({ sessionId }: { sessionId?: string }) {
  const activePaneId = useStore((s) => s.activePaneId);
  const pane = useStore((s) => s.panes.find((p) => p.id === s.activePaneId));
  const openInPane = useStore((s) => s.openInPane);
  const refreshSessions = useStore((s) => s.refreshSessions);
  const [err, setErr] = useState<string | undefined>();
  useEffect(() => {
    if (!sessionId || !activePaneId || pane?.sessionId === sessionId) return;
    setErr(undefined);
    void refreshSessions()
      .catch(() => undefined)
      .then(() => openInPane(activePaneId, sessionId))
      .catch((e) => setErr(errMessage(e)));
    // Only when the spec's session changes: re-opening on every pane change would fight the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, activePaneId]);

  if (!sessionId) return <p className="vs-cc-muted" data-testid="spec-chat-none">This spec has no chat session.</p>;
  if (err) return <div role="alert" className="vs-cc-err">Could not open the chat: {err}</div>;
  if (!pane || pane.sessionId !== sessionId) return <p className="vs-cc-muted" data-testid="spec-chat-opening">Opening the chat…</p>;
  return (
    <div data-testid="spec-chat" style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
      <Transcript sessionId={sessionId} paneId={pane.id} />
      <Composer pane={pane} />
    </div>
  );
}

export function SpecDetailPanel({
  detail,
  onBack,
  onApprove,
  onAnswer,
  onBuild,
  onOpenBuilds,
  onArchive,
  onDelete,
  busy,
  error,
  chat,
}: {
  detail: SpecDetail;
  onBack: () => void;
  onApprove: (doc: SpecDoc, approved: boolean) => void;
  onAnswer: (decisionId: string, answer: string) => void;
  onBuild: () => void;
  onOpenBuilds: () => void;
  onArchive: () => void;
  onDelete: () => void;
  busy?: { doc?: SpecDoc; decision?: string; build?: boolean };
  error?: { build?: string; action?: string };
  chat?: ReactNode;
}) {
  const { spec, state } = detail;
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <div data-testid="spec-detail" style={{ display: "grid", gap: 10, minWidth: 0 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="spec-back" onClick={onBack}>
          ← All specs
        </button>
        <h3 data-testid="spec-title-heading" style={{ margin: 0, fontSize: 15, overflowWrap: "anywhere", minWidth: 0 }}>{spec.title}</h3>
        <span className="vs-chip">{SPEC_TYPE_HELP[spec.type].label}</span>
        <PhaseChip spec={spec} />
      </div>
      <div className="vs-cc-muted" style={{ fontSize: 12, overflowWrap: "anywhere" }}>
        Files: <span className="mono">{detail.dir}</span>
      </div>
      {error?.action && <div role="alert" className="vs-cc-err">{error.action}</div>}
      <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 22rem), 1fr))", alignItems: "start", minWidth: 0 }}>
        <section aria-label="Chat with the spec agent" className="vs-card" style={{ padding: 8, display: "flex", flexDirection: "column", minHeight: "28rem", maxHeight: "75vh", minWidth: 0 }}>
          <details style={{ marginBottom: 6 }}>
            <summary className="vs-cc-muted">Your idea</summary>
            <div data-testid="spec-idea-text" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{spec.idea}</div>
          </details>
          {chat}
        </section>
        <div style={{ display: "grid", gap: 10, minWidth: 0 }}>
          {state.blocking && (
            <div role="status" data-testid="spec-blocking" className="vs-cc-result" style={{ overflowWrap: "anywhere" }}>
              {state.blocking}
            </div>
          )}
          <DecisionCards decisions={state.decisions} onAnswer={onAnswer} busyId={busy?.decision} />
          <SpecDocs key={spec.id} detail={detail} onApprove={onApprove} busyDoc={busy?.doc} />
          <BuildBar detail={detail} onBuild={onBuild} onOpenBuilds={onOpenBuilds} busy={busy?.build} error={error?.build} />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="spec-archive" disabled={spec.phase === "archived"} onClick={onArchive}>
              Archive
            </button>
            {confirmDelete ? (
              <>
                <button type="button" className="vs-btn" data-testid="spec-delete-confirm" onClick={onDelete}>
                  Yes, remove it
                </button>
                <button type="button" className="vs-btn-ghost vs-btn" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </button>
              </>
            ) : (
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="spec-delete" onClick={() => setConfirmDelete(true)}>
                Remove from list
              </button>
            )}
          </div>
          <div className="vs-cc-muted" style={{ fontSize: 12 }}>
            Archive hides it from the list. Remove deletes the entry here only. Either way the files stay in the project folder.
          </div>
        </div>
      </div>
    </div>
  );
}

export function Specs() {
  const setView = useStore((s) => s.setView);
  const [specs, setSpecs] = useState<Spec[]>([]);
  const [projects, setProjects] = useState<BuildProject[]>([]);
  const [loadErr, setLoadErr] = useState<string | undefined>();
  const [openId, setOpenId] = useState<string | undefined>();
  const [detail, setDetail] = useState<SpecDetail | undefined>();
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | undefined>();
  const [busy, setBusy] = useState<{ doc?: SpecDoc; decision?: string; build?: boolean }>({});
  const [actionErr, setActionErr] = useState<{ build?: string; action?: string }>({});

  const loadList = useCallback(() => {
    api.listSpecs().then((s) => {
      setSpecs(s);
      setLoadErr(undefined);
    }).catch((e) => setLoadErr(errMessage(e)));
  }, []);
  const loadDetail = useCallback(() => {
    if (!openId) return;
    api.getSpec(openId).then(setDetail).catch((e) => setActionErr((x) => ({ ...x, action: `Could not load the spec: ${errMessage(e)}` })));
  }, [openId]);

  useEffect(() => {
    loadList();
    api.listBuildProjects().then(setProjects).catch(() => setProjects([]));
  }, [loadList]);
  useEffect(() => {
    if (!openId) return;
    setDetail(undefined);
    loadDetail();
    const t = setInterval(loadDetail, SPEC_POLL_MS);
    return () => clearInterval(t);
  }, [openId, loadDetail]);
  useStreamNudges(SPEC_STREAM, () => {
    loadList();
    loadDetail();
  }, 400);

  const open = (id: string) => {
    setActionErr({});
    setOpenId(id);
  };
  const back = () => {
    setOpenId(undefined);
    setDetail(undefined);
    loadList();
  };

  async function create(input: { projectId: string; title: string; type: SpecType; idea: string }) {
    setCreating(true);
    setCreateErr(undefined);
    try {
      const r = await api.createSpec(input);
      setSpecs((s) => [r.spec, ...s.filter((x) => x.id !== r.spec.id)]);
      setOpenId(r.spec.id);
      setDetail(r.detail);
      // The spec is saved even when the first chat message could not be sent
      // (no provider, session busy). Say so, in the spot the next action sits.
      if (r.chatError) setActionErr({ action: `The spec was saved, but the agent did not get its first message: ${r.chatError}. Open the chat on the left and send "Start" to begin.` });
    } catch (e) {
      setCreateErr(errMessage(e));
    } finally {
      setCreating(false);
    }
  }

  async function act(fn: () => Promise<SpecDetail>, mark: typeof busy) {
    setBusy(mark);
    setActionErr({});
    try {
      setDetail(await fn());
    } catch (e) {
      setActionErr({ action: errMessage(e) });
    } finally {
      setBusy({});
    }
  }

  async function build() {
    if (!detail) return;
    setBusy({ build: true });
    setActionErr({});
    try {
      await api.buildSpec(detail.spec.id);
      loadDetail();
      loadList();
    } catch (e) {
      setActionErr({ build: errMessage(e) });
    } finally {
      setBusy({});
    }
  }

  async function archive() {
    if (!detail) return;
    try {
      await api.archiveSpec(detail.spec.id);
      back();
    } catch (e) {
      setActionErr({ action: errMessage(e) });
    }
  }

  async function remove() {
    if (!detail) return;
    try {
      await api.deleteSpec(detail.spec.id);
      back();
    } catch (e) {
      setActionErr({ action: errMessage(e) });
    }
  }

  return (
    <section aria-label="Specs" data-testid="specs-view" className="vs-scroll vs-page" style={{ flex: 1, minHeight: 0 }}>
      <div className="vs-pipe-head">
        <h2 style={{ margin: 0 }}>Specs</h2>
        <div className="vs-pipe-head-actions">
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="specs-refresh" onClick={() => (openId ? loadDetail() : loadList())}>
            Refresh
          </button>
        </div>
      </div>
      <SectionIntro view="specs" />
      {loadErr && <div role="alert" className="vs-cc-err">Could not load specs: {loadErr}</div>}
      {openId ? (
        detail ? (
          <SpecDetailPanel
            detail={detail}
            onBack={back}
            onApprove={(doc, approved) => void act(() => api.approveSpecDoc(detail.spec.id, doc, approved), { doc })}
            onAnswer={(decisionId, answer) => void act(() => api.answerSpecDecision(detail.spec.id, decisionId, answer), { decision: decisionId })}
            onBuild={() => void build()}
            onOpenBuilds={() => setView("builds")}
            onArchive={() => void archive()}
            onDelete={() => void remove()}
            busy={busy}
            error={actionErr}
            chat={<SpecChat sessionId={detail.spec.sessionId} />}
          />
        ) : (
          <>
            {actionErr.action && <div role="alert" className="vs-cc-err">{actionErr.action}</div>}
            <p className="vs-cc-muted" role="status">Loading the spec…</p>
            <button type="button" className="vs-btn-ghost vs-btn" onClick={back}>← All specs</button>
          </>
        )
      ) : (
        <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
          <SpecList specs={specs} projects={projects} onOpen={open} />
          <NewSpecForm projects={projects} onCreate={(i) => void create(i)} busy={creating} error={createErr} onOpenBuilds={() => setView("builds")} />
        </div>
      )}
    </section>
  );
}
