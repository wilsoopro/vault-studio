/**
 * web/src/components/SetupSteps.tsx — the setup wizard's five step views and
 * its end screen. One screen = one question. Stateless (props in, callbacks
 * out), so the tests render them with react-dom/server; SetupWizard.tsx and
 * the two step containers (SetupFoldersStep, SetupAppsStep) own the state.
 * Every fixed line comes from lib/setup-wizard.ts (WIZARD_HELP, WIZARD_TEXT).
 */
import type { DragEvent, ReactNode } from "react";
import { Check } from "@phosphor-icons/react";
import { AI_CHOICES, WIZARD_HELP, WIZARD_TEXT, type AiChoiceId, type SafetyMode, type SignInPhase, type SignInTarget } from "../lib/setup-wizard";
import { SAFETY_CHOICES } from "./SafetyLevel";

/** The green tick line every passing step shows. */
function Tick({ text, testId }: { text: string; testId: string }) {
  return (
    <span role="status" className="vs-setup-tick" data-testid={testId}>
      <Check size={16} weight="bold" color="var(--ok)" aria-hidden="true" />
      {text}
    </span>
  );
}

/* --------------------------- step 1: which AI ------------------------------ */

export interface AiStepViewProps {
  /** Undefined: nothing picked yet. */
  pick: AiChoiceId | undefined;
  onPick: (id: AiChoiceId) => void;
}

/** Step 1: the five answers as one list, one help line each. Nothing is saved until Next. */
export function AiStepView({ pick, onPick }: AiStepViewProps) {
  return (
    <div>
      <p className="vs-setup-lead">{WIZARD_HELP.ai}</p>
      <div className="vs-setup-list" role="radiogroup" aria-label="Which AI do you use?" data-testid="setup-ai-list">
        {AI_CHOICES.map((c) => (
          <label key={c.id} className="vs-setup-row" data-testid={`setup-ai-${c.id}`} data-selected={pick === c.id}>
            <input type="radio" name="vs-setup-ai" data-testid={`setup-ai-radio-${c.id}`} checked={pick === c.id} onChange={() => onPick(c.id)} />
            <span>
              <strong>{c.label}</strong>
              <span className="vs-setup-note">{c.help}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/* ----------------------------- step 2: sign in ----------------------------- */

export interface SignInStepViewProps {
  target: SignInTarget;
  phase: SignInPhase;
  /** A sign-in window is open and Studio is checking every few seconds. */
  waiting?: boolean;
  /** The sign-in window is being opened: the Sign in button is off until that call answers. */
  opening?: boolean;
  /** The one red line, with its fix (phase "failed"). */
  error?: string | undefined;
  /** The tool's official install page (phase "missing"). */
  installUrl?: string | undefined;
  onSignIn: () => void;
  onCheck: () => void;
  /** The AWS Bedrock sign-in card (target "bedrock"). */
  bedrockCard?: ReactNode;
}

/** The help line under the sign-in row, by where the step stands. */
export function signInHelp(p: Pick<SignInStepViewProps, "phase" | "waiting">): string {
  if (p.waiting) return WIZARD_HELP.signInWaiting;
  return p.phase === "unchecked" ? WIZARD_HELP.signInUnchecked : WIZARD_HELP.signIn;
}

/**
 * Step 2: one button that opens the chosen tool's own sign-in window, and a
 * green tick once the tool itself reports a sign-in. A tool that is not
 * installed is grey with an Install link, never red. With no AI chosen (the
 * step before was skipped) it says so in one line and offers nothing to press.
 */
export function SignInStepView(p: SignInStepViewProps) {
  const t = p.target;
  if (t.kind === "none" || t.kind === "demo" || t.kind === "key") {
    const line = t.kind === "none" ? WIZARD_HELP.signInNone : t.kind === "demo" ? WIZARD_HELP.signInDemo : WIZARD_HELP.signInKey;
    return (
      <div data-testid="setup-signin" data-target={t.kind} data-phase={p.phase}>
        {t.kind === "key" && p.phase === "done" && <Tick text={WIZARD_TEXT.signedIn} testId="setup-signin-ok" />}
        <p className="vs-setup-lead" data-testid="setup-signin-none">{line}</p>
      </div>
    );
  }
  const name = t.kind === "cli" ? t.choice.label : "AWS Bedrock";
  const busy = p.phase === "working";
  return (
    <div data-testid="setup-signin" data-target={t.kind} data-phase={p.phase}>
      <div className="vs-setup-signin-row">
        <strong>{name}</strong>
        {p.phase === "done" && <Tick text={WIZARD_TEXT.signedIn} testId="setup-signin-ok" />}
        {p.phase === "missing" && <span className="vs-chip" data-testid="setup-signin-missing">{WIZARD_TEXT.notInstalled}</span>}
        {busy && !p.waiting && <span role="status" aria-busy="true" className="vs-setup-note" data-testid="setup-signin-checking">{WIZARD_TEXT.checking}</span>}
        <span style={{ flex: 1 }} />
        {p.phase === "missing" && p.installUrl && (
          // The one button of a missing tool: its official install page, in a new tab.
          <a className="vs-btn" data-testid="setup-signin-install" href={p.installUrl} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>
            Install
          </a>
        )}
        {t.kind === "cli" && p.phase !== "missing" && (
          <button type="button" className={p.phase === "done" ? "vs-btn-ghost vs-btn" : "vs-btn"} data-testid="setup-signin-button" disabled={p.opening === true || (busy && !p.waiting)} onClick={p.onSignIn}>
            {p.phase === "done" ? "Sign in again" : "Sign in"}
          </button>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-signin-check" disabled={busy && !p.waiting} onClick={p.onCheck}>
          Check again
        </button>
      </div>
      {p.phase === "failed" && p.error && (
        <p role="alert" className="vs-setup-fail" data-testid="setup-signin-error">{p.error}</p>
      )}
      {t.kind === "cli" && p.phase !== "missing" && (
        <p className="vs-setup-note" data-testid="setup-signin-help" role={p.waiting ? "status" : undefined}>{signInHelp(p)}</p>
      )}
      {t.kind === "bedrock" && p.bedrockCard}
    </div>
  );
}

/* ----------------------------- step 3: folders ----------------------------- */

export interface FoldersStepViewProps {
  /** The Vault Brain folders so far. */
  folders: readonly string[];
  /** An add is running. */
  busy?: boolean;
  /** A folder is being dragged over the drop area. */
  over?: boolean;
  /** The last drop carried no folder path (a plain browser hides it). */
  dropUnsupported?: boolean;
  onAdd: () => void;
  onDragOver?: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave?: () => void;
  onDrop?: (e: DragEvent<HTMLDivElement>) => void;
  /** The "paste a path" row (with the grant line and the Google Drive hint), then the add result. */
  children?: ReactNode;
}

/** Step 3: press Add a folder, or drag one in. What adding a folder allows is said before the add. */
export function FoldersStepView(p: FoldersStepViewProps) {
  return (
    <div>
      <p className="vs-setup-lead">{WIZARD_HELP.folders}</p>
      <div className="vs-setup-drop" data-testid="setup-drop" data-over={p.over === true} onDragOver={p.onDragOver} onDragLeave={p.onDragLeave} onDrop={p.onDrop}>
        <span>{WIZARD_HELP.drop}</span>
        <button type="button" className="vs-btn" data-testid="setup-add-folder" disabled={p.busy} onClick={p.onAdd}>
          {p.busy ? "Adding…" : "Add a folder"}
        </button>
      </div>
      {p.dropUnsupported && <p role="status" className="vs-setup-note" data-testid="setup-drop-note">{WIZARD_HELP.dropUnsupported}</p>}
      {p.children}
      {p.folders.length > 0 && (
        <ul className="vs-folder-roots" data-testid="setup-folders" aria-label="Your folders">
          {p.folders.map((f) => (
            <li key={f}><span className="mono" title={f}>{f}</span></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------ step 4: apps ------------------------------- */

export interface AppsStepViewProps {
  /** The one-line import result ("Found N tools ..." or "None found ..."). */
  importLine: ReactNode;
  /** The app list is still being read. */
  loading?: boolean;
  /** The app list could not be read (the reason). */
  error?: string | undefined;
  onRetry?: () => void;
  /** The Gmail, Google Drive and Calendar cards. */
  cards: ReactNode;
  /** Outlook, Slack, Browser and any local-pack apps, behind the More apps fold. */
  more: ReactNode;
  /** How many apps are switched on. */
  connected: number;
}

/** Step 4: the import line on top, three one-click cards, the rest under More apps. */
export function AppsStepView(p: AppsStepViewProps) {
  return (
    <div>
      <p className="vs-setup-lead">{WIZARD_HELP.apps}</p>
      {p.importLine}
      {p.error && (
        <p role="alert" className="vs-setup-fail" data-testid="setup-apps-error">
          Could not load the apps: {p.error}{" "}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-apps-retry" onClick={p.onRetry}>Try again</button>
        </p>
      )}
      {p.loading && !p.error && <p role="status" aria-busy="true" className="vs-setup-note" data-testid="setup-apps-loading">Loading apps…</p>}
      {!p.loading && (
        <>
          <ul className="vs-setup-apps" aria-label="Apps you can connect" data-testid="setup-apps">{p.cards}</ul>
          <details data-testid="setup-more-apps">
            <summary>More apps</summary>
            <p className="vs-setup-note">{WIZARD_HELP.moreApps}</p>
            <ul className="vs-setup-apps" aria-label="More apps">{p.more}</ul>
          </details>
        </>
      )}
      {p.connected > 0 && <Tick text={`${p.connected} app${p.connected === 1 ? "" : "s"} connected`} testId="setup-apps-ok" />}
    </div>
  );
}

/* ----------------------------- step 5: safety ------------------------------ */

/**
 * Step 5: the three safety levels as one list, safest first, one help line
 * each. `value` undefined: the level in force is not known yet (the settings
 * are still loading), so nothing is preselected and a loading line shows.
 */
export function SafetyStepView({ value, onChange }: { value: SafetyMode | undefined; onChange: (mode: SafetyMode) => void }) {
  if (!value) return <p role="status" aria-busy="true" className="vs-setup-note" data-testid="setup-safety-loading">{WIZARD_HELP.safetyLoading}</p>;
  return (
    <div>
      <p className="vs-setup-lead">{WIZARD_HELP.safety}</p>
      <div className="vs-setup-list" role="radiogroup" aria-label="Safety level" data-testid="setup-safety-list">
        {SAFETY_CHOICES.map((c) => (
          <label key={c.mode} className="vs-setup-row" data-testid={`setup-safety-${c.mode}`} data-selected={value === c.mode}>
            <input type="radio" name="vs-setup-safety" checked={value === c.mode} onChange={() => onChange(c.mode)} />
            <span>
              <strong>{c.label}</strong>
              <span className="vs-setup-note">{c.help}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------- end screen ------------------------------- */

/** The end screen: one summary line, then what is left when only some steps were done. The frame draws the heading and the main button. */
export function EndStepView({ line, leftLine }: { line: string | undefined; leftLine?: string | undefined }) {
  // Undefined while the last save is still being read back.
  if (!line) return <p role="status" aria-busy="true" className="vs-setup-note" data-testid="setup-end-loading">Reading what is set…</p>;
  return (
    <div data-testid="setup-end">
      <p className="vs-setup-end-line" data-testid="setup-summary">{line}</p>
      {leftLine && <p className="vs-setup-note" data-testid="setup-left">{leftLine}</p>}
      <p className="vs-setup-note">{WIZARD_HELP.end}</p>
    </div>
  );
}
