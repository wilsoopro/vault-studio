/**
 * web/src/pages/Lessons.tsx — the Lessons overlay (learning system, item 1).
 *
 * Lists learned lessons with a confidence bar + status/source/scope chips, a
 * create/edit form, and per-lesson Confirm / Contradict / Delete actions.
 * Confirm raises a lesson's confidence, Contradict lowers it; once confidence
 * falls below the threshold the lesson is shown as "dormant" (it is kept but no
 * longer injected). Follows the Automations overlay's structure + data-testids.
 */
import { useRef, useState } from "react";
import { useModalFocus } from "../lib/modalFocus";
import type { Lesson, LessonHealth, LessonImportResult, LessonScope, Observation, SkillListing } from "@shared/types";
import {
  LESSON_CONFIDENCE_MIN,
  LESSON_CONFIDENCE_MAX,
  LESSON_TRIGGER_MAX_LEN,
  LESSON_ACTION_MAX_LEN,
  SKILL_INJECT_TOP_N,
} from "@shared/types";
import type { LessonInput } from "../api/client";
import { ApiError } from "../api/client";
import { useStore } from "../store";
import { LoadError } from "../components/LoadError";
import { Catalogue } from "../components/Catalogue";

const SCOPES: LessonScope[] = ["project", "agent"];

/** A small confidence meter: a labelled number + a fill bar within [0, MAX]. */
function ConfidenceBar({ confidence, status }: { confidence: number; status: string }) {
  const pct = Math.round((Math.min(confidence, LESSON_CONFIDENCE_MAX) / LESSON_CONFIDENCE_MAX) * 100);
  const color = status === "active" ? (confidence >= 0.7 ? "var(--ok, #3fb950)" : "var(--accent)") : "var(--text-faint)";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      {/* Show confidence as an explicit labelled NUMBER (not only a bar whose
          value hides in a hover tooltip), so it is not mistaken for the health
          score next to it. "Confidence" = how sure we are the lesson is right. */}
      <span
        data-testid="lesson-confidence-value"
        title={`confidence — how sure we are this lesson is right (dormant below ${LESSON_CONFIDENCE_MIN})`}
        style={{ fontSize: 12, color: "var(--text-dim)", whiteSpace: "nowrap" }}
      >
        confidence {confidence.toFixed(2)}
      </span>
      {/* The bar is kept alongside the number. */}
      <span
        data-testid="lesson-confidence"
        data-confidence={confidence}
        title={`confidence ${confidence.toFixed(2)} (dormant below ${LESSON_CONFIDENCE_MIN})`}
        style={{ display: "inline-block", height: 6, width: 90, background: "var(--border)", borderRadius: 3, overflow: "hidden" }}
      >
        <span style={{ display: "block", height: "100%", width: `${pct}%`, background: color }} />
      </span>
    </span>
  );
}

function LessonForm({ existing, onDone }: { existing?: Lesson; onDone: () => void }) {
  const saveLesson = useStore((s) => s.saveLesson);
  const [trigger, setTrigger] = useState(existing?.trigger ?? "");
  const [action, setAction] = useState(existing?.action ?? "");
  const [negative, setNegative] = useState(existing?.negative ?? false);
  const [scope, setScope] = useState<LessonScope>(existing?.scope ?? "project");
  const [agent, setAgent] = useState(existing?.agent ?? "");
  const [err, setErr] = useState<string | undefined>();
  const agents = useStore((s) => s.agents);

  async function save() {
    if (!trigger.trim() || !action.trim()) {
      setErr("trigger and action are required");
      return;
    }
    const body: LessonInput = {
      trigger: trigger.trim(),
      action: action.trim(),
      negative,
      scope,
      ...(scope === "agent" && agent ? { agent } : {}),
    };
    try {
      await saveLesson(body, existing?.id);
      onDone();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="vs-card" data-testid="lesson-form" style={{ padding: 12, marginBottom: 12 }}>
      <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Trigger — when this applies</label>
      <input className="vs-input" data-testid="lesson-trigger" maxLength={LESSON_TRIGGER_MAX_LEN} value={trigger} onChange={(e) => setTrigger(e.target.value)} />

      <label style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 8, display: "block" }}>Action — the rule to follow</label>
      <textarea className="vs-textarea" rows={3} data-testid="lesson-action" maxLength={LESSON_ACTION_MAX_LEN} value={action} onChange={(e) => setAction(e.target.value)} />

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 8, alignItems: "flex-end" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
          <input type="checkbox" data-testid="lesson-negative" checked={negative} onChange={(e) => setNegative(e.target.checked)} />
          Negative (a "do NOT" rule)
        </label>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Scope</label>
          <select className="vs-select" data-testid="lesson-scope" value={scope} onChange={(e) => setScope(e.target.value as LessonScope)}>
            {SCOPES.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </div>
        {scope === "agent" && (
          <div>
            <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Agent</label>
            <select className="vs-select" data-testid="lesson-agent" value={agent} onChange={(e) => setAgent(e.target.value)}>
              <option value="">(any)</option>
              {agents.map((a) => (
                <option key={a.name} value={a.name}>{a.name}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {err && <div style={{ color: "var(--danger)", marginTop: 8 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button type="button" className="vs-btn" data-testid="lesson-save" onClick={() => void save()}>Save lesson</button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="lesson-cancel" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

/** A compact health chip: the labelled health number, colour-banded, with
 *  applied/helped/hurt + stale in the tooltip. "Health" = how well the lesson
 *  has worked when applied (distinct from confidence, labelled on the bar). */
function HealthChip({ health }: { health?: LessonHealth }) {
  if (!health) return null;
  const score = health.healthScore;
  const color = health.needsReview ? "var(--danger)" : score >= 0.7 ? "var(--ok, #3fb950)" : "var(--accent)";
  const title =
    `health — how well this lesson has worked when applied · ` +
    `applied ${health.appliedCount} · helped ${health.helped} · hurt ${health.hurt}${health.stale ? " · stale" : ""}`;
  return (
    <span
      className="vs-chip"
      data-testid="lesson-health"
      data-health={score}
      data-needs-review={health.needsReview}
      title={title}
      style={{ color }}
    >
      ❤ health {score.toFixed(2)}
      {health.hurt > 0 ? ` · ${health.hurt}✗` : ""}
      {health.stale ? " · stale" : ""}
    </span>
  );
}

function LessonRow({ lesson, health }: { lesson: Lesson; health?: LessonHealth }) {
  const confirmLesson = useStore((s) => s.confirmLesson);
  const contradictLesson = useStore((s) => s.contradictLesson);
  const deleteLesson = useStore((s) => s.deleteLesson);
  const activateLesson = useStore((s) => s.activateLesson);
  const [editing, setEditing] = useState(false);
  const pending = lesson.status === "pending";

  if (editing) return <LessonForm existing={lesson} onDone={() => setEditing(false)} />;

  return (
    <div
      className="vs-card"
      data-testid="lesson-row"
      data-lesson-id={lesson.id}
      data-status={lesson.status}
      data-needs-review={health?.needsReview ?? false}
      style={{ padding: 10, marginBottom: 8, opacity: lesson.status === "active" ? 1 : 0.6 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <strong style={{ flex: 1 }}>{lesson.trigger || "(no trigger)"}</strong>
        {lesson.negative && <span className="vs-chip" style={{ color: "var(--danger)" }}>negative</span>}
        <span className="vs-chip" data-testid="lesson-scope-label">{lesson.scope}{lesson.agent ? `:${lesson.agent}` : ""}</span>
        <span className="vs-chip">{lesson.source}</span>
        <span className="vs-chip" data-testid="lesson-status" data-status={lesson.status}>{lesson.status}</span>
        <HealthChip health={health} />
        <ConfidenceBar confidence={lesson.confidence} status={lesson.status} />
      </div>
      <div style={{ marginTop: 6, fontSize: 13, color: "var(--text-dim)", wordBreak: "break-word" }}>{lesson.action}</div>
      {pending && (
        <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)" }} data-testid="lesson-pending-note">
          Imported — not applied to any chat or automation until you activate it.
        </div>
      )}
      <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>
        {lesson.evidenceCount} evidence · updated {new Date(lesson.updatedAt).toLocaleString()}
      </div>
      <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
        {pending && (
          <button type="button" className="vs-link" data-testid="lesson-activate" style={{ fontSize: 12, color: "var(--ok, #3fb950)" }} onClick={() => void activateLesson(lesson.id)}>Activate</button>
        )}
        <button type="button" className="vs-link" data-testid="lesson-confirm" style={{ fontSize: 12 }} onClick={() => void confirmLesson(lesson.id)}>Confirm</button>
        <button type="button" className="vs-link" data-testid="lesson-contradict" style={{ fontSize: 12 }} onClick={() => void contradictLesson(lesson.id)}>Contradict</button>
        <button type="button" className="vs-link" data-testid="lesson-edit" style={{ fontSize: 12 }} onClick={() => setEditing(true)}>Edit</button>
        <button
          type="button"
          className="vs-link"
          data-testid="lesson-delete"
          style={{ fontSize: 12, color: "var(--danger)" }}
          onClick={() => {
            if (window.confirm(`Delete this lesson?`)) void deleteLesson(lesson.id);
          }}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

/** A small coloured chip for an observation's outcome (ok / err / denied). */
function OutcomeChip({ outcome }: { outcome: Observation["outcome"] }) {
  const color = outcome === "ok" ? "var(--ok, #3fb950)" : outcome === "denied" ? "var(--text-faint)" : "var(--danger)";
  return (
    <span className="vs-chip" data-testid="obs-outcome" data-outcome={outcome} style={{ color }}>
      {outcome}
    </span>
  );
}

/** The Observations tab: one row per captured tool round (read-only + Clear). */
function ObservationList() {
  const observations = useStore((s) => s.observations);
  const clearObservations = useStore((s) => s.clearObservations);

  return (
    <section data-testid="observations-section">
      <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
        <p style={{ fontSize: 13, color: "var(--text-dim)", margin: 0, flex: 1 }}>
          Captured inside the agent loop — one row per tool round (tool, outcome, redacted args/result). Secrets are
          scrubbed before anything is stored.
        </p>
        {observations.length > 0 && (
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="observations-clear"
            onClick={() => {
              if (window.confirm("Clear all observations?")) void clearObservations();
            }}
          >
            Clear
          </button>
        )}
      </div>
      {observations.length === 0 && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No observations yet. They appear after a few chats.</div>}
      {observations.map((o) =>
        o.kind === "correction" ? (
          <div
            className="vs-card"
            data-testid="observation-row"
            data-kind="correction"
            key={o.id}
            style={{ padding: 10, marginBottom: 8 }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <strong style={{ flex: 1 }}>
                Correction of turn {o.correctedTurn ?? "?"}
                {o.correctedTools.length > 0 ? ` (${o.correctedTools.join(", ")})` : " (no tool)"}
              </strong>
              <span className="vs-chip" data-testid="obs-correction" style={{ color: "var(--danger)" }}>
                correction
              </span>
              {o.agent && <span className="vs-chip">{o.agent}</span>}
            </div>
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)" }}>
              {o.correctedLessonIds.length} lesson(s) were applied in that turn.
            </div>
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>{new Date(o.ts).toLocaleString()}</div>
          </div>
        ) : (
        <div
          className="vs-card"
          data-testid="observation-row"
          data-outcome={o.outcome}
          key={o.id}
          style={{ padding: 10, marginBottom: 8 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong style={{ flex: 1 }}>{o.tool}</strong>
            {o.agent && <span className="vs-chip">{o.agent}</span>}
            <OutcomeChip outcome={o.outcome} />
          </div>
          <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            <div><span style={{ color: "var(--text-faint)" }}>args:</span> {o.args || "—"}</div>
            <div><span style={{ color: "var(--text-faint)" }}>result:</span> {o.result || "—"}</div>
          </div>
          <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>{new Date(o.ts).toLocaleString()}</div>
        </div>
        ),
      )}
    </section>
  );
}

/** Review round 1: what each skill status means, as shown in the list. */
const SKILL_STATUS_TEXT: Record<SkillListing["status"], string> = {
  accepted: "accepted — added to prompts",
  modified: "changed since it was accepted — NOT added to prompts",
  unreviewed: "unreviewed — nobody accepted this file; NOT added to prompts",
  missing: "accepted, but the file is gone",
};

/**
 * Review round 1: the Accepted skills list. Shows every file in skills/ and
 * every accepted entry, with whether it actually reaches the prompt, and a
 * Remove action (deletes the file and its acceptance record). A hand-added or
 * edited file is listed here as unreviewed/modified so it is never silent.
 */
function AcceptedSkills() {
  const skills = useStore((s) => s.skills);
  const removeSkill = useStore((s) => s.removeSkill);
  const [err, setErr] = useState<string | undefined>();

  return (
    <div className="vs-card" data-testid="accepted-skills" style={{ padding: 12, marginBottom: 12 }}>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Accepted skills</div>
      {skills.length === 0 && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No skills yet. A skill is made when a lesson repeats enough.</div>}
      {skills.map((s) => (
        <div key={s.name} data-testid="skill-row" data-skill={s.name} data-status={s.status} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "3px 0" }}>
          <strong style={{ flex: 1, wordBreak: "break-word" }}>{s.name}</strong>
          <span
            className="vs-chip"
            data-testid="skill-status"
            style={{ color: s.status === "accepted" ? "var(--ok, #3fb950)" : "var(--danger)" }}
          >
            {SKILL_STATUS_TEXT[s.status]}
          </span>
          <button
            type="button"
            className="vs-link"
            data-testid="skill-remove"
            style={{ fontSize: 12, color: "var(--danger)" }}
            onClick={() => {
              if (!window.confirm(`Remove skill "${s.name}"? Its file is deleted and it is no longer added to prompts.`)) return;
              setErr(undefined);
              removeSkill(s.name).catch((e: unknown) => setErr((e as Error).message));
            }}
          >
            Remove
          </button>
        </div>
      ))}
      {err && <div style={{ color: "var(--danger)", marginTop: 6, fontSize: 12 }}>{err}</div>}
    </div>
  );
}

/**
 * The Evolve tab (item 4): the scheduled-job config (created disabled), a manual
 * "Evolve now", and the staging proposals with Accept (promote) / Reject
 * (discard). A scheduled/unattended run only ever writes proposals here; nothing
 * becomes a live lesson/skill until a human Accepts it. VS-M6: a skill card
 * shows the full body before Accept, an accepted skill is injected into later
 * prompts (server/evolve/skills.ts), and a name clash (409) is shown on the card.
 */
function EvolveSection() {
  const config = useStore((s) => s.evolveConfig);
  const proposals = useStore((s) => s.proposals);
  const saveEvolveConfig = useStore((s) => s.saveEvolveConfig);
  const runEvolveNow = useStore((s) => s.runEvolveNow);
  const acceptProposal = useStore((s) => s.acceptProposal);
  const rejectProposal = useStore((s) => s.rejectProposal);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  // VS-M6: a skill-name clash (409) is shown on the proposal it belongs to.
  const [clash, setClash] = useState<{ id: string; message: string } | undefined>();

  const minutes = config?.schedule.kind === "every" ? config.schedule.minutes : undefined;

  async function accept(id: string) {
    setErr(undefined);
    setClash(undefined);
    setBusy(true);
    try {
      await acceptProposal(id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setClash({ id, message: e.message });
      else setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<void>) {
    setErr(undefined);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section data-testid="evolve-section">
      <p style={{ fontSize: 13, color: "var(--text-dim)", marginTop: 0 }}>
        Evolve clusters your observations and lessons into PROPOSED lessons and skills in a staging area. A scheduled
        run (created disabled) and a manual run both write proposals only. Nothing is used until you Accept it: an
        accepted lesson joins your lessons, and an accepted skill is added to the prompt of later chats and automation
        runs (at most {SKILL_INJECT_TOP_N} per prompt; not while the kill switch is on).
      </p>

      <AcceptedSkills />

      {config && (
        <div className="vs-card" data-testid="evolve-config" style={{ padding: 12, marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <input
                type="checkbox"
                data-testid="evolve-enabled"
                checked={config.enabled}
                disabled={busy}
                onChange={(e) => void act(() => saveEvolveConfig({ enabled: e.target.checked }))}
              />
              Scheduled evolve enabled
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              Every
              <input
                className="vs-input"
                type="number"
                min={1}
                data-testid="evolve-minutes"
                style={{ width: 90 }}
                defaultValue={minutes ?? 1440}
                disabled={busy}
                onBlur={(e) => {
                  const n = Math.max(1, Math.floor(Number(e.target.value) || 0));
                  void act(() => saveEvolveConfig({ schedule: { kind: "every", minutes: n } }));
                }}
              />
              minutes
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              <input
                type="checkbox"
                data-testid="evolve-llm"
                checked={config.llmSummary}
                disabled={busy}
                onChange={(e) => void act(() => saveEvolveConfig({ llmSummary: e.target.checked }))}
              />
              Optional LLM title summary
            </label>
            <button
              type="button"
              className="vs-btn"
              data-testid="evolve-run"
              disabled={busy}
              onClick={() => void act(() => runEvolveNow())}
            >
              Evolve now
            </button>
          </div>
          {config.lastRunAt && (
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>
              last run {new Date(config.lastRunAt).toLocaleString()}
            </div>
          )}
          {err && <div style={{ color: "var(--danger)", marginTop: 8 }}>{err}</div>}
        </div>
      )}

      {proposals.length === 0 && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No proposals in staging.</div>}
      {proposals.map((p) => (
        <div
          className="vs-card"
          data-testid="proposal-row"
          data-proposal-id={p.id}
          data-kind={p.kind}
          key={p.id}
          style={{ padding: 10, marginBottom: 8 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <strong style={{ flex: 1 }}>{p.title || p.clusterKey}</strong>
            <span className="vs-chip">{p.kind}</span>
            {p.negative && <span className="vs-chip" style={{ color: "var(--danger)" }}>negative</span>}
          </div>
          <div style={{ marginTop: 6, fontSize: 13, color: "var(--text-dim)" }}>
            {p.kind === "lesson" ? (
              p.action
            ) : (
              // VS-M6: the FULL skill body, exactly what Accept saves and what
              // later prompts will carry, so it can be read before accepting.
              <pre
                data-testid="proposal-body"
                className="vs-scroll"
                style={{ margin: 0, maxHeight: 240, whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 12 }}
              >
                {p.body}
              </pre>
            )}
          </div>
          <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-faint)" }}>
            {p.evidence.observationCount} observation(s) · {p.evidence.correctionCount} correction(s) ·{" "}
            {p.evidence.errorCount} error(s)
          </div>
          {p.kind === "skill" && (
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)" }}>
              Accepting saves it as skills/{p.skillName ?? p.id}.md and adds it, as reference data, to the prompt of
              later chat turns and automation runs. At most {SKILL_INJECT_TOP_N} accepted skills (the first by name) are
              added to one prompt, within a size limit. The kill switch stops it. Editing the file afterwards stops it
              too, until it is removed and accepted again.
            </div>
          )}
          {clash?.id === p.id && (
            <div data-testid="proposal-clash" style={{ marginTop: 6, fontSize: 12, color: "var(--danger)" }}>
              {clash.message}
            </div>
          )}
          <div style={{ display: "flex", gap: 10, marginTop: 6 }}>
            <button
              type="button"
              className="vs-link"
              data-testid="proposal-accept"
              style={{ fontSize: 12, color: "var(--ok, #3fb950)" }}
              onClick={() => void accept(p.id)}
            >
              Accept
            </button>
            <button
              type="button"
              className="vs-link"
              data-testid="proposal-reject"
              style={{ fontSize: 12, color: "var(--danger)" }}
              onClick={() => void act(() => rejectProposal(p.id))}
            >
              Reject
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

/**
 * Item 7: Export / Import buttons. Export downloads a schema-versioned, redacted
 * JSON file of all lessons. Import (VS-M3) is two-step: the chosen file is first
 * sent as a DRY RUN, the preview (what would be added, what is a duplicate) is
 * shown, and nothing is written until the user confirms. Confirmed imports
 * arrive PENDING review: they are never applied to a chat or automation until
 * activated one by one or with "Activate all". A malformed/oversized file is
 * rejected by the server with a 400, surfaced here as a status line.
 */
function LessonTransfer() {
  const exportLessons = useStore((s) => s.exportLessons);
  const importLessons = useStore((s) => s.importLessons);
  const previewLessonImport = useStore((s) => s.previewLessonImport);
  const fileInput = useRef<HTMLInputElement>(null);
  // VS-M3: the status line lives in the store so "Activate all" (rendered in the
  // parent) can replace the import line with a confirmation. Preview stays local.
  const status = useStore((s) => s.lessonTransferStatus);
  const setStatus = useStore((s) => s.setLessonTransferStatus);
  const [preview, setPreview] = useState<{ doc: unknown; result: LessonImportResult } | undefined>();

  async function doExport() {
    setStatus(undefined);
    try {
      const doc = await exportLessons();
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `lessons-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setStatus({ ok: true, text: `Exported ${doc.lessons.length} lesson(s).` });
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    }
  }

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file
    if (!file) return;
    setStatus(undefined);
    setPreview(undefined);
    try {
      const doc = JSON.parse(await file.text());
      // Dry run first: the server validates and de-dups but writes nothing.
      const result = await previewLessonImport(doc);
      setPreview({ doc, result });
    } catch (e) {
      // A malformed file (bad JSON) or a server 400 (invalid/oversized) lands here.
      setStatus({ ok: false, text: (e as Error).message });
    }
  }

  async function confirmImport() {
    if (!preview) return;
    try {
      const result = await importLessons(preview.doc);
      setPreview(undefined);
      setStatus({
        ok: true,
        text:
          `Imported ${result.imported} lesson(s) for review, skipped ${result.skipped} duplicate(s). ` +
          `They are not applied until you activate them.`,
      });
    } catch (e) {
      setStatus({ ok: false, text: (e as Error).message });
    }
  }

  return (
    <>
      <button type="button" className="vs-btn-ghost vs-btn" data-testid="lessons-export" onClick={() => void doExport()}>
        Export
      </button>
      <button type="button" className="vs-btn-ghost vs-btn" data-testid="lessons-import" onClick={() => fileInput.current?.click()}>
        Import
      </button>
      <input
        ref={fileInput}
        type="file"
        accept="application/json,.json"
        data-testid="lessons-import-file"
        style={{ display: "none" }}
        onChange={(e) => void onFile(e)}
      />
      {status && (
        <span data-testid="lessons-transfer-status" style={{ fontSize: 12, color: status.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {status.text}
        </span>
      )}
      {preview && (
        <div className="vs-card" data-testid="lessons-import-preview" style={{ padding: 10, marginTop: 8, width: "100%" }}>
          <div style={{ fontSize: 13, fontWeight: 600 }}>
            Import preview: {preview.result.imported} new, {preview.result.skipped} duplicate(s)
            {preview.result.rejected > 0 ? `, ${preview.result.rejected} refused (too long)` : ""}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-dim)", margin: "4px 0 8px" }}>
            Nothing has been saved yet. Imported lessons arrive pending review and are not applied until you activate them.
          </div>
          {preview.result.lessons.map((l, i) => (
            <div key={i} data-testid="lessons-import-preview-row" style={{ fontSize: 12, padding: "3px 0", wordBreak: "break-word" }}>
              <strong>{l.trigger}</strong>: {l.action}
              {l.negative ? " (negative)" : ""}
            </div>
          ))}
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button
              type="button"
              className="vs-btn"
              data-testid="lessons-import-confirm"
              disabled={preview.result.imported === 0}
              onClick={() => void confirmImport()}
            >
              Import {preview.result.imported} for review
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="lessons-import-cancel" onClick={() => setPreview(undefined)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function Lessons() {
  const open = useStore((s) => s.lessonsOpen);
  const loadError = useStore((s) => s.overlayErrors.lessons);
  const setLessons = useStore((s) => s.setLessons);
  const lessons = useStore((s) => s.lessons);
  const lessonHealth = useStore((s) => s.lessonHealth);
  const refreshObservations = useStore((s) => s.refreshObservations);
  const refreshEvolve = useStore((s) => s.refreshEvolve);
  const activatePendingLessons = useStore((s) => s.activatePendingLessons);
  const [creating, setCreating] = useState(false);
  const [tabError, setTabError] = useState<string | undefined>();
  const [tab, setTab] = useState<"lessons" | "observations" | "evolve" | "catalogue">("lessons");

  const cardRef = useRef<HTMLDivElement>(null);
  useModalFocus(cardRef, open);
  if (!open) return null;

  function switchTab(next: "lessons" | "observations" | "evolve" | "catalogue") {
    setTab(next);
    setTabError(undefined);
    const refresh = next === "observations" ? refreshObservations : next === "evolve" ? refreshEvolve : undefined;
    if (refresh) void refresh().catch((error: unknown) => setTabError(error instanceof Error ? error.message : String(error)));
  }

  return (
    <div className="vs-modal-backdrop" role="dialog" aria-modal="true" aria-label="Lessons" data-testid="lessons-page" onClick={() => setLessons(false)}>
      <div ref={cardRef} className="vs-card vs-scroll vs-modal-card" style={{ width: "min(880px, 95vw)", maxHeight: "92vh", padding: 20 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ margin: 0, flex: 1, fontSize: 18 }}>Learning</h2>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="lessons-close" onClick={() => setLessons(false)}>Close</button>
        </div>

        <LoadError message={loadError} onRetry={() => setLessons(true)} />

        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="tab-lessons"
            aria-pressed={tab === "lessons"}
            style={tab === "lessons" ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            onClick={() => switchTab("lessons")}
          >
            Lessons
          </button>
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="tab-observations"
            aria-pressed={tab === "observations"}
            style={tab === "observations" ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            onClick={() => switchTab("observations")}
          >
            Observations
          </button>
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="tab-evolve"
            aria-pressed={tab === "evolve"}
            style={tab === "evolve" ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            onClick={() => switchTab("evolve")}
          >
            Evolve
          </button>
          {/* Wave 7 (#27): the read-only skills/steering catalogue. */}
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="tab-catalogue"
            aria-pressed={tab === "catalogue"}
            style={tab === "catalogue" ? { borderColor: "var(--accent)", color: "var(--accent)" } : undefined}
            onClick={() => switchTab("catalogue")}
          >
            Catalogue
          </button>
        </div>

        <LoadError message={tabError} onRetry={() => switchTab(tab)} />

        {tabError ? null : tab === "catalogue" ? (
          <Catalogue />
        ) : tab === "observations" ? (
          <ObservationList />
        ) : tab === "evolve" ? (
          <EvolveSection />
        ) : (
          <section data-testid="lessons-section">
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
              <p style={{ fontSize: 13, color: "var(--text-dim)", margin: 0, flex: 1 }}>
                Confirm raises a lesson's confidence; Contradict lowers it. Below {LESSON_CONFIDENCE_MIN} a lesson goes dormant and is no longer applied.
              </p>
              <button type="button" className="vs-btn" data-testid="lesson-new" onClick={() => setCreating((v) => !v)}>+ New lesson</button>
              <LessonTransfer />
            </div>
            {creating && <LessonForm onDone={() => setCreating(false)} />}
            {(() => {
              // Item 6: join each lesson to its derived health and surface a
              // "Needs review" list — lessons corrected more than they helped,
              // scoring low, or stale while still active.
              const healthById = new Map(lessonHealth.map((h) => [h.lessonId, h]));
              const review = lessons.filter((l) => healthById.get(l.id)?.needsReview);
              const pendingCount = lessons.filter((l) => l.status === "pending").length;
              return (
                <>
                  {pendingCount > 0 && (
                    <div className="vs-card" data-testid="pending-lessons" style={{ padding: 10, marginBottom: 12, display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ flex: 1, fontSize: 13 }}>
                        {pendingCount} imported lesson(s) waiting for review. They are not applied until activated.
                      </span>
                      <button
                        type="button"
                        className="vs-btn"
                        data-testid="lessons-activate-all"
                        onClick={() => {
                          if (window.confirm(`Activate all ${pendingCount} imported lesson(s)? They will start being applied to chats and automations.`)) {
                            // The action replaces the import status line with a
                            // confirmation (or an error); it owns the outcome.
                            void activatePendingLessons().catch(() => {});
                          }
                        }}
                      >
                        Activate all
                      </button>
                    </div>
                  )}
                  {review.length > 0 && (
                    <div className="vs-card" data-testid="needs-review" style={{ padding: 10, marginBottom: 12, borderColor: "var(--danger)" }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: "var(--danger)", marginBottom: 6 }}>
                        Needs review ({review.length})
                      </div>
                      <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 8 }}>
                        Lessons that have been applied at least once and were then corrected, are scoring low, or are
                        stale while still active. Confirm, edit, or contradict to resolve.
                      </div>
                      {review.map((l) => {
                        const h = healthById.get(l.id)!;
                        return (
                          <div key={l.id} data-testid="needs-review-row" data-lesson-id={l.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "3px 0" }}>
                            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.trigger || l.action || "(lesson)"}</span>
                            <HealthChip health={h} />
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {!loadError && lessons.length === 0 && !creating && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>No lessons yet. Click + New lesson to write one, or let chats create them.</div>}
                  {lessons.map((l) => (
                    <LessonRow key={l.id} lesson={l} health={healthById.get(l.id)} />
                  ))}
                </>
              );
            })()}
          </section>
        )}
      </div>
    </div>
  );
}
