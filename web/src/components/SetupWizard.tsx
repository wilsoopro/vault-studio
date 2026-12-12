/**
 * web/src/components/SetupWizard.tsx — S7: the first-run setup wizard, an
 * overlay that takes a new install to a working chat in four screens with no
 * config.json edit: (1) choose your AI: an agent CLI you sign in to (Claude
 * Code, Kiro CLI, Antigravity CLI, Codex CLI) or an API provider, (2) cost
 * (bundled prices + monthly budget), (3) folders (workspace root + optional
 * notes vault, with the S2 folder picker), (4) Done (what is now in force) +
 * Open chat. Every step can be skipped.
 *
 * 2026-12-05: step 1 lists the agent CLIs with their sign-in state and a Sign
 * in button, and "Save and continue" makes the chosen tool the default for
 * chat (lib/setup-wizard.ts makeCliDefault), so the first chat already runs on
 * it. The old step 4 (Agent CLIs) only ticked "Use for chat" and left the
 * default provider alone, which is why a signed-in tool still did not answer.
 *
 * Every save goes through a route that already exists (POST /api/config,
 * /api/providers/test, /api/usage/prices/*, /api/usage/budget, PUT
 * /api/config/roots, /api/config/home, /api/cli/:id, /api/agents); finishing writes
 * <home>/setup.json through POST /api/setup/complete, after which it no longer
 * opens by itself. "Finish later" closes it for this tab session only.
 *
 * The step views are stateless (props in, callbacks out) so the tests render
 * them with react-dom/server; SetupWizard owns the state and the requests.
 */
import { useEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { CliId, CliStatus, SetupStatus } from "@shared/types";
// Relative (not the @shared alias): vitest renders the step views without the vite alias.
import { CLI_INSTALL } from "../../../shared/cli-engines";
import { api } from "../api/client";
import { useStore } from "../store";
import { BedrockSignInCard } from "./BedrockSignInCard";
import { bedrockDefaultBody, bedrockProviderName } from "../lib/bedrock-card";
import {
  AI_TOOL_NOTE,
  SETUP_STEPS,
  choiceOf,
  cliPickProblem,
  cliReadiness,
  initialFields,
  initialPick,
  initialWizard,
  makeCliDefault,
  nextRoots,
  orderedClis,
  progressPct,
  providerInput,
  providerNameFor,
  providerSaveBody,
  providersFromConfig,
  summaryLines,
  wizardReducer,
  type AiPick,
  type ProviderChoice,
  type ProviderFields,
  type SummaryLine,
} from "../lib/setup-wizard";
import { staggerIndex, stepDirection } from "../lib/motion";
import { connectionState } from "../lib/connections";
import { checkClis, publishCliRow } from "../lib/cli-status";
import { FolderPicker } from "./FolderPicker";
import { SETUP_SKILLS_HINT } from "./SkillsSection";

export interface SetupWizardViewProps {
  index: number;
  busy?: boolean;
  error?: string | undefined;
  onNext: () => void;
  onSkip: () => void;
  onBack: () => void;
  onClose: () => void;
  children: ReactNode;
}

/** The frame: title, step list, progress bar, the step, then Back / Skip / Next. */
export function SetupWizardView(p: SetupWizardViewProps) {
  const step = SETUP_STEPS[p.index]!;
  const isLast = p.index === SETUP_STEPS.length - 1;
  const pct = progressPct(p.index);
  // vs-anim: which way the step panel slides in (Back slides from the left).
  // Recorded only when the step changes (idempotent in render), so a
  // re-render mid-step (a status read) keeps the direction and the animation.
  const nav = useRef<{ index: number; dir: ReturnType<typeof stepDirection> }>({ index: p.index, dir: "none" });
  if (nav.current.index !== p.index) nav.current = { index: p.index, dir: stepDirection(nav.current.index, p.index) };
  const dir = nav.current.dir;
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Keyboard focus follows the step: its heading takes focus on every
    // change, so a screen reader announces the new step (autoFocus alone
    // covers only the first mount).
    headingRef.current?.focus({ preventScroll: true });
  }, [p.index]);
  return (
    <div
      className="vs-modal-backdrop vs-setup-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vs-setup-title"
      data-testid="setup-wizard"
      onKeyDown={(e) => {
        // Escape is the wizard's own: it never reaches App's layer handler.
        // Typed in a field it does nothing, so a half-typed key is not lost.
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        const t = e.target as HTMLElement;
        if (!/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) p.onClose();
      }}
    >
      <div className="vs-card vs-scroll vs-setup-card">
        <div className="vs-setup-head">
          <h2 id="vs-setup-title" style={{ margin: 0, flex: 1, fontSize: 18 }}>Set up Vault Studio</h2>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-close" onClick={p.onClose}>
            Finish later
          </button>
        </div>
        <ol className="vs-setup-steps" aria-label="Setup steps">
          {SETUP_STEPS.map((s, i) => (
            <li key={s.id} aria-current={i === p.index ? "step" : undefined} className={i < p.index ? "vs-setup-step-past" : undefined}>
              {s.title}
            </li>
          ))}
        </ol>
        <div
          className="vs-setup-progress"
          role="progressbar"
          aria-label={`Step ${p.index + 1} of ${SETUP_STEPS.length}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
          data-testid="setup-progress"
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        {/* vs-anim: the step panel is keyed by step, so each change re-mounts it and plays the slide-in. */}
        <div key={step.id} className="vs-setup-panel" data-dir={dir} data-testid="setup-step-panel">
          {/* Each step's title takes focus when the step opens, so a screen reader announces it. */}
          <h3 ref={headingRef} tabIndex={-1} autoFocus data-testid="setup-step-title" className="vs-setup-step-title">
            Step {p.index + 1} of {SETUP_STEPS.length}: {step.title}
          </h3>
          <div data-testid={`setup-step-${step.id}`}>{p.children}</div>
        </div>
        {p.error && (
          <p role="alert" data-testid="setup-error" style={{ color: "var(--danger)", fontSize: 13, margin: "8px 0 0" }}>
            {p.error}
          </p>
        )}
        <div className="vs-setup-foot">
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-back" disabled={p.index === 0 || p.busy} onClick={p.onBack}>
            Back
          </button>
          <span style={{ flex: 1 }} />
          {!isLast && (
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-skip" disabled={p.busy} onClick={p.onSkip}>
              Skip
            </button>
          )}
          <button type="button" className="vs-btn" data-testid={isLast ? "setup-open-chat" : "setup-next"} disabled={p.busy} onClick={p.onNext}>
            {isLast ? "Open chat" : p.busy ? "Saving and checking…" : "Save and continue"}
          </button>
        </div>
      </div>
    </div>
  );
}

const CHOICES: { id: ProviderChoice; label: string; note: string }[] = [
  { id: "bedrock", label: "AWS Bedrock", note: "Your own AWS credentials: a named profile, or the default credential chain." },
  { id: "anthropic", label: "Anthropic", note: "An Anthropic API key. Stored in the data home (mode 0600) and never shown again." },
  { id: "local", label: "Local Ollama", note: "A model server on this machine, through its OpenAI-compatible URL." },
];

export interface ProviderStepViewProps {
  /** Undefined: no API provider is selected (an agent CLI is), so no fields show. */
  choice: ProviderChoice | undefined;
  /** Shown under the agent CLIs on step 1: no lead paragraph of its own. */
  embedded?: boolean;
  fields: ProviderFields;
  /** A key is already stored for the provider this choice saves to. */
  hasKey: boolean;
  test?: { ok: boolean; text: string } | undefined;
  models: string[];
  model: string;
  onChoice: (c: ProviderChoice) => void;
  onField: (k: keyof ProviderFields, v: string) => void;
  onTest: () => void;
  onModel: (m: string) => void;
  /** The AWS Bedrock sign-in card, shown in place of the plain Bedrock fields when Bedrock is picked. */
  bedrockCard?: ReactNode;
}

export function ProviderStepView(p: ProviderStepViewProps) {
  // The Bedrock card has its own Test connection and model list.
  const ownCard = p.choice === "bedrock" && Boolean(p.bedrockCard);
  const field = (k: keyof ProviderFields, label: string, placeholder: string, type = "text") => (
    <label className="vs-setup-field">
      <span className="vs-field-label">{label}</span>
      <input
        className="vs-input"
        data-testid={`setup-provider-${k}`}
        type={type}
        autoComplete="off"
        placeholder={placeholder}
        value={p.fields[k]}
        onChange={(e) => p.onField(k, e.target.value)}
      />
    </label>
  );
  return (
    <div>
      {!p.embedded && <p className="vs-setup-lead">Choose a real API provider. No demo provider is created. You can change providers later in Connections.</p>}
      <div className="vs-setup-choices" role="radiogroup" aria-label="API provider">
        {CHOICES.map((c) => (
          <label key={c.id} className="vs-card vs-setup-choice" data-testid={`setup-choice-${c.id}`} data-selected={p.choice === c.id}>
            <input type="radio" name="vs-setup-provider" checked={p.choice === c.id} onChange={() => p.onChoice(c.id)} />
            <span>
              <strong>{c.label}</strong>
              <span className="vs-setup-note">{c.note}</span>
            </span>
          </label>
        ))}
      </div>
      {/* Bedrock: the sign-in card when the wizard supplies it (it saves and tests itself), else the plain fields. */}
      {p.choice === "bedrock" && p.bedrockCard}
      {p.choice === "bedrock" && !p.bedrockCard && (
        <div className="vs-setup-fields">
          {field("profile", "AWS profile", "blank = the default credential chain")}
          {field("region", "AWS region", "e.g. us-east-1")}
        </div>
      )}
      {p.choice === "anthropic" && (
        <div className="vs-setup-fields">{field("apiKey", "API key", p.hasKey ? "a key is stored (leave blank to keep it)" : "paste your key", "password")}</div>
      )}
      {p.choice === "local" && <div className="vs-setup-fields">{field("baseURL", "Server URL", "http://localhost:11434/v1")}</div>}
      {p.choice !== undefined && p.choice !== "mock" && !ownCard && (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-provider-test" onClick={p.onTest}>
            Test connection
          </button>
          {p.test && (
            <span role="status" data-testid="setup-provider-test-result" style={{ fontSize: 13, color: p.test.ok ? "var(--text-dim)" : "var(--danger)" }}>
              {p.test.text}
            </span>
          )}
        </div>
      )}
      {p.choice !== undefined && p.choice !== "mock" && !ownCard && p.models.length > 0 && (
        <label className="vs-setup-field" style={{ marginTop: 8 }}>
          <span className="vs-field-label">Default model</span>
          <select className="vs-select" data-testid="setup-provider-model" value={p.model} onChange={(e) => p.onModel(e.target.value)}>
            {p.models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

type Msg = { ok: boolean; text: string };

export interface AiStepViewProps {
  /** Every agent CLI's install and sign-in state; undefined while the first check runs. */
  clis: CliStatus[] | undefined;
  /** The check itself failed (the reason). */
  clisError?: string | undefined;
  checking?: boolean;
  pick: AiPick;
  /** One line under a tool: a sign-in window opened, or why it could not. */
  cliMsg?: Partial<Record<CliId, Msg>>;
  onPickCli: (id: CliId) => void;
  onSignIn: (id: CliId) => void;
  onCheck: () => void;
  /** The API providers, shown under the tools. */
  api: Omit<ProviderStepViewProps, "choice" | "embedded">;
}

const TONE_CLASS = { ok: " vs-chip-ok", warn: " vs-chip-warn", neutral: "" } as const;

/**
 * Step 1: choose the AI Studio chats with. The agent CLIs come first: each
 * card says whether the tool is installed and signed in (the tool's own
 * check), and its Sign in button opens the tool's own sign-in window. Studio
 * never asks for, sees or stores a password or key for these tools.
 */
export function AiStepView(p: AiStepViewProps) {
  const selected = p.pick.kind === "cli" ? p.pick.id : undefined;
  return (
    <div>
      <p className="vs-setup-lead">
        Pick the AI tool you already use and sign in. Studio chats through it from the first message. You can add more tools, or switch, later in
        Settings.
      </p>
      <div className="vs-setup-tools" role="radiogroup" aria-label="AI tool" data-testid="setup-tools">
        {!p.clis && !p.clisError && <p className="vs-setup-note" data-testid="setup-tools-checking">Checking which tools are installed and signed in…</p>}
        {p.clisError && (
          <p role="alert" className="vs-setup-note" data-testid="setup-tools-error" style={{ color: "var(--danger)" }}>
            Could not check the tools: {p.clisError}
          </p>
        )}
        {orderedClis(p.clis ?? []).map((c) => {
          const state = cliReadiness(c);
          const chip = connectionState(c, p.checking);
          const install = CLI_INSTALL[c.id];
          const msg = p.cliMsg?.[c.id];
          return (
            <div key={c.id} className="vs-card vs-setup-choice vs-setup-tool" data-testid={`setup-tool-${c.id}`} data-selected={selected === c.id} data-state={state}>
              <label className="vs-setup-tool-pick">
                <input type="radio" name="vs-setup-provider" data-testid={`setup-tool-radio-${c.id}`} checked={selected === c.id} onChange={() => p.onPickCli(c.id)} />
                <span>
                  <span className="vs-setup-tool-head">
                    <strong>{c.label}</strong>
                    <span className={`vs-chip${TONE_CLASS[chip.tone]}`} data-testid={`setup-tool-state-${c.id}`}>{chip.label}</span>
                  </span>
                  <span className="vs-setup-note">{AI_TOOL_NOTE[c.id]}</span>
                  {state === "missing" && (
                    <span className="vs-setup-note" data-testid={`setup-tool-install-${c.id}`}>
                      To install: {install.cmd ? <code className="mono">{install.cmd}</code> : install.note}{" "}
                      <a href={install.docs} target="_blank" rel="noreferrer">Official install page</a>
                    </span>
                  )}
                  {state === "unchecked" && <span className="vs-setup-note">This tool has no sign-in check Studio can run. If you have not signed in yet, press Sign in.</span>}
                  {msg && (
                    <span role={msg.ok ? "status" : "alert"} className="vs-setup-note" data-testid={`setup-tool-msg-${c.id}`} style={msg.ok ? undefined : { color: "var(--danger)" }}>
                      {msg.text}
                    </span>
                  )}
                </span>
              </label>
              {c.installed && (
                <button type="button" className={state === "ready" ? "vs-btn-ghost vs-btn" : "vs-btn"} data-testid={`setup-tool-signin-${c.id}`} onClick={() => p.onSignIn(c.id)}>
                  {state === "ready" ? "Sign in again" : "Sign in"}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-tools-check" disabled={p.checking} onClick={p.onCheck}>
          {p.checking ? "Checking…" : "Check again"}
        </button>
        <span className="vs-setup-note">Signing in happens in the tool&apos;s own window. Studio never sees your password.</span>
      </div>
      <h4 className="vs-setup-subhead">Or use an API provider</h4>
      <ProviderStepView {...p.api} embedded choice={p.pick.kind === "api" ? p.pick.choice : undefined} />
      {/* Import my skills: a pointer only (no import here, so the wizard's progress is never lost). */}
      <p className="vs-setup-lead" data-testid="setup-skills-hint" style={{ marginTop: 10, marginBottom: 0 }}>{SETUP_SKILLS_HINT}</p>
    </div>
  );
}

/** Automatic re-checks after one Sign in click; after that, "Check again" is the way. */
const MAX_FOCUS_CHECKS = 3;

export interface CostStepViewProps {
  priceCount: number;
  pricesMsg?: { ok: boolean; text: string } | undefined;
  amount: string;
  mode: "warn" | "block";
  onLoadPrices: () => void;
  onAmount: (v: string) => void;
  onMode: (m: "warn" | "block") => void;
}

export function CostStepView(p: CostStepViewProps) {
  return (
    <div>
      <p className="vs-setup-lead">
        Prices turn token counts into dollars on the Usage page; a budget watches the month&apos;s spend.
      </p>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-load-prices" onClick={p.onLoadPrices}>
          Load bundled prices
        </button>
        <span data-testid="setup-prices-status" role="status" style={{ fontSize: 13, color: p.pricesMsg && !p.pricesMsg.ok ? "var(--danger)" : "var(--text-dim)" }}>
          {p.pricesMsg?.text ?? (p.priceCount > 0 ? `${p.priceCount} models priced.` : "No prices yet (public AWS Bedrock list prices ship with Studio).")}
        </span>
      </div>
      <div className="vs-setup-fields" style={{ marginTop: 12 }}>
        <label className="vs-setup-field">
          <span className="vs-field-label">Monthly budget (USD)</span>
          <input
            className="vs-input"
            data-testid="setup-budget-amount"
            type="number"
            inputMode="decimal"
            min={0}
            step={1}
            placeholder="e.g. 50"
            value={p.amount}
            onChange={(e) => p.onAmount(e.target.value)}
          />
        </label>
        <label className="vs-setup-field">
          <span className="vs-field-label">When it is reached</span>
          <select className="vs-select" data-testid="setup-budget-mode" value={p.mode} onChange={(e) => p.onMode(e.target.value === "block" ? "block" : "warn")}>
            <option value="warn">Warn (keep working)</option>
            <option value="block">Block new model calls</option>
          </select>
        </label>
      </div>
      <p className="vs-setup-note" style={{ marginTop: 6 }}>
        Warn shows the spend and a warning from 80%. Block also refuses model calls once the month&apos;s spend reaches the amount. Leave the amount blank for no budget.
      </p>
    </div>
  );
}

export interface FoldersStepViewProps {
  roots: string[];
  /** The roots are more than the Studio folder Studio ships with. */
  custom: boolean;
  vault?: string | undefined;
  msg?: { ok: boolean; text: string } | undefined;
  busy?: boolean;
  onPickRoot: () => void;
  onPickVault: () => void;
}

export function FoldersStepView(p: FoldersStepViewProps) {
  return (
    <div>
      <p className="vs-setup-lead">
        <strong>Studio may only read and write inside these folders</strong> (chat tools, Files, builds). Pick the folder you work in; your home
        folder itself, the whole disk and credential folders cannot be used.
      </p>
      <ul className="vs-folder-roots" data-testid="setup-roots">
        {p.roots.map((r) => (
          <li key={r}>
            <span className="mono" title={r}>{r}</span>
          </li>
        ))}
      </ul>
      {!p.custom && <p className="vs-setup-note">Right now that is only the folder Studio itself is in. A folder you pick replaces it.</p>}
      <button type="button" className="vs-btn" data-testid="setup-pick-root" disabled={p.busy} onClick={p.onPickRoot}>
        {p.custom ? "Add another folder" : "Pick a workspace folder"}
      </button>
      <h4 style={{ fontSize: 14, margin: "14px 0 4px" }}>Notes vault (optional)</h4>
      <p className="vs-setup-note" style={{ marginTop: 0 }}>A folder of Markdown notes inside one of the folders above; Home shows today&apos;s note from it.</p>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="setup-pick-vault" disabled={p.busy} onClick={p.onPickVault}>
          {p.vault ? "Pick another vault" : "Pick the notes vault"}
        </button>
        <span className="mono" data-testid="setup-vault" style={{ fontSize: 12, color: "var(--text-dim)", overflowWrap: "anywhere" }}>
          {p.vault ?? "not set"}
        </span>
      </div>
      {p.msg && (
        <p role={p.msg.ok ? "status" : "alert"} data-testid="setup-folders-msg" style={{ fontSize: 12, margin: "6px 0 0", color: p.msg.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {p.msg.text}
        </p>
      )}
    </div>
  );
}

export function DoneStepView({ lines }: { lines: SummaryLine[] | undefined }) {
  if (!lines) return <p className="vs-setup-note">Reading what is set…</p>;
  return (
    <div>
      <p className="vs-setup-lead">Here is what is set now. Anything can be changed later in Settings, or run this again from Settings &gt; Run setup again.</p>
      <ul className="vs-setup-summary" data-testid="setup-summary">
        {lines.map((l, i) => (
          // vs-anim: --vs-i staggers each line's checkmark (styles.css .vs-setup-mark).
          <li key={l.id} data-testid={`setup-summary-${l.id}`} data-ok={l.ok} style={{ "--vs-i": staggerIndex(i) } as CSSProperties}>
            <span aria-hidden="true" className="vs-setup-mark">{l.ok ? "✓" : "–"}</span>
            <strong>{l.label}</strong>
            <span style={{ overflowWrap: "anywhere" }}>{l.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** An absolute path (POSIX or Windows); the picker can open only those. */
const isAbs = (p: string | undefined): p is string => Boolean(p && (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p)));

/** The overlay, mounted by App; renders nothing while closed. */
export function SetupWizard() {
  const open = useStore((s) => s.setupOpen);
  return open ? <SetupWizardInner /> : null;
}

function SetupWizardInner() {
  const config = useStore((s) => s.config);
  const [w, dispatch] = useReducer(wizardReducer, initialWizard);
  const [status, setStatus] = useState<SetupStatus | undefined>(() => useStore.getState().setupStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  // Step 1: the agent CLIs (checked once on open) and the selection.
  const [clis, setClis] = useState<CliStatus[] | undefined>();
  const [clisError, setClisError] = useState<string | undefined>();
  const [checking, setChecking] = useState(false);
  const [cliMsg, setCliMsg] = useState<Partial<Record<CliId, Msg>>>({});
  const [pick, setPick] = useState<AiPick>(() => initialPick(config, undefined));
  // True once the user chose something: a later check result never moves the selection.
  const touched = useRef(false);
  // A tool whose sign-in window is open: coming back to Studio re-checks it.
  const signingIn = useRef<CliId | undefined>(undefined);
  const focusChecks = useRef(0);
  const [choice, setChoice] = useState<ProviderChoice>(() => choiceOf(config));
  const [fields, setFields] = useState<ProviderFields>(() => initialFields(config, choiceOf(config)));
  const [test, setTest] = useState<Msg | undefined>();
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  // Step 2.
  const [pricesMsg, setPricesMsg] = useState<Msg | undefined>();
  const [amount, setAmount] = useState(() => (config?.budget && config.budget.mode !== "off" ? String(config.budget.monthlyUsd) : ""));
  const [mode, setMode] = useState<"warn" | "block">(() => (config?.budget?.mode === "block" ? "block" : "warn"));
  // Step 3.
  const [picking, setPicking] = useState<"root" | "vault" | undefined>();
  const [picked, setPicked] = useState<string | undefined>();
  const [folderMsg, setFolderMsg] = useState<Msg | undefined>();
  const step = SETUP_STEPS[w.index]!.id;

  // The status is re-read on every step, so each screen (and Done) shows what is in force.
  useEffect(() => {
    let live = true;
    api
      .getSetupStatus()
      .then((s) => {
        if (!live) return;
        setStatus(s);
        useStore.setState({ setupStatus: s });
      })
      .catch((e: unknown) => live && setError(errText(e)));
    return () => {
      live = false;
    };
  }, [w.index]);

  /** Ask every tool for its install and sign-in state (a few short process runs). */
  async function checkTools(): Promise<void> {
    setChecking(true);
    setClisError(undefined);
    try {
      const list = await checkClis();
      setClis(list);
      // The first result picks a sensible start: a tool that is signed in.
      if (!touched.current) setPick(initialPick(useStore.getState().config, list, useStore.getState().setupStatus?.steps.provider.tested ?? false));
      const waiting = signingIn.current;
      const now = waiting ? list.find((c) => c.id === waiting) : undefined;
      if (waiting && now?.auth === "ok") {
        signingIn.current = undefined;
        focusChecks.current = 0;
        setCliMsg((m) => ({ ...m, [waiting]: { ok: true, text: "Signed in. Press Save and continue to use it." } }));
      }
    } catch (e) {
      setClisError(errText(e));
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    void checkTools();
    // Back from the tool's sign-in window: check again without a click.
    // At most a few times per sign-in: a sign-in that was cancelled must not
    // re-run the check on every later return to this window.
    const onFocus = (): void => {
      if (!signingIn.current) return;
      if (focusChecks.current >= MAX_FOCUS_CHECKS) {
        signingIn.current = undefined;
        return;
      }
      focusChecks.current += 1;
      void checkTools();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pickCli(id: CliId): void {
    touched.current = true;
    setError(undefined);
    setPick({ kind: "cli", id });
  }

  async function signIn(id: CliId): Promise<void> {
    pickCli(id);
    try {
      await api.cliLogin(id);
      signingIn.current = id;
      focusChecks.current = 0;
      setCliMsg((m) => ({ ...m, [id]: { ok: true, text: "A sign-in window opened. Finish there, then come back: Studio checks again by itself (or press Check again)." } }));
    } catch (e) {
      setCliMsg((m) => ({ ...m, [id]: { ok: false, text: errText(e) } }));
    }
  }

  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  function pickChoice(c: ProviderChoice): void {
    touched.current = true;
    setError(undefined);
    setPick({ kind: "api", choice: c });
    setChoice(c);
    setFields(initialFields(config, c));
    setTest(undefined);
    setModels([]);
    setModel("");
  }

  /** The entry the current choice tests and saves, under its config name. */
  function draft(): { name: string; input: ReturnType<typeof providerInput> } {
    const name = providerNameFor(config, choice);
    const existing = config ? providersFromConfig(config)[name] : undefined;
    return { name, input: choice === "mock" ? { type: "mock" } : providerInput(choice, fields, existing) };
  }

  async function testConnection(): Promise<void> {
    const { name, input } = draft();
    setTest({ ok: true, text: "testing…" });
    try {
      const r = await api.testProvider(name, input);
      if (!r.ok) return setTest({ ok: false, text: r.error ?? "connection failed" });
      const ids = (r.models ?? []).map((m) => m.id);
      setModels(ids);
      const keep = config?.defaultProvider === name && config.defaultModel && ids.includes(config.defaultModel) ? config.defaultModel : ids[0];
      setModel(keep ?? "");
      setTest({ ok: true, text: `Model list returned ${ids.length} model${ids.length === 1 ? "" : "s"}. This does not prove sign-in, permission, quota or a working reply.` });
    } catch (e) {
      setTest({ ok: false, text: errText(e) });
    }
  }

  async function loadPrices(): Promise<void> {
    setPricesMsg({ ok: true, text: "loading…" });
    try {
      const doc = await api.getBundledPrices();
      const r = await api.importPrices(doc);
      await useStore.getState().refreshConfig();
      const asOf = doc.asOf ? ` (as of ${doc.asOf})` : "";
      setPricesMsg({ ok: true, text: `Loaded ${r.imported} bundled prices${asOf}; ${r.total} models priced. Saved.` });
    } catch (e) {
      setPricesMsg({ ok: false, text: `Load failed: ${errText(e)}` });
    }
  }

  /** What "Save and continue" saves on each step (folders and CLIs saved as they changed). */
  async function saveStep(): Promise<void> {
    const s = useStore.getState();
    const cfg = s.config;
    if (!cfg) throw new Error("the settings are not loaded yet");
    if (step === "provider" && pick.kind === "cli") {
      const id = pick.id;
      const problem = cliPickProblem(clis?.find((c) => c.id === id));
      if (problem) throw new Error(problem);
      const done = await makeCliDefault(id, {
        saveCli: (cid, body) => api.saveCli(cid, body),
        testProvider: (name) => api.testProvider(name),
        refreshConfig: () => useStore.getState().refreshConfig(),
        getConfig: () => useStore.getState().config,
        saveConfig: (body) => useStore.getState().saveConfig(body),
        refreshAgents: () => useStore.getState().refreshAgents(),
        getAgents: () => useStore.getState().agents,
        saveAgent: (spec) => useStore.getState().saveAgent(spec),
      });
      setClis((list) => list?.map((c) => (c.id === id ? done.cli : c)));
      // The Tools board and Settings rows show "Used for chat" at once.
      publishCliRow(done.cli, clis);
      return;
    }
    if (step === "provider" && choice === "bedrock") {
      // The Bedrock card saved its own region, keys and model as the user went;
      // continuing only makes that provider the default (creating it, on the
      // default region, when the card was never tested).
      await s.saveConfig(bedrockDefaultBody(cfg, bedrockProviderName(cfg)));
      return;
    }
    if (step === "provider") {
      const { name, input } = draft();
      // Keeping the mock that is already the default changes nothing.
      if (choice === "mock" && cfg.defaultProvider === name && cfg.providers[name]) return;
      let chosen = model || undefined;
      if (choice === "mock" && !chosen) chosen = (await api.getModels(name).catch(() => []))[0]?.id;
      await s.saveConfig(providerSaveBody(cfg, name, input, chosen));
      return;
    }
    if (step === "cost") {
      if (!amount.trim()) return;
      const n = Number(amount);
      if (!Number.isFinite(n) || n <= 0) throw new Error("Enter an amount above 0, or leave it blank for no budget.");
      await api.saveBudget({ mode, monthlyUsd: n });
      // As Usage does (S1): a budget that is on retires the "Set a monthly budget" prompt.
      s.dismissBudgetPrompt();
      await s.refreshConfig();
      return;
    }
    // Folders save each change at once; re-read the config they changed.
    await s.refreshConfig();
  }

  /** Done: mark setup finished, point empty chat panes at the default provider, and show chat. */
  async function finish(): Promise<void> {
    const done = await api.completeSetup();
    const s = useStore.getState();
    useStore.setState({ setupStatus: done });
    const cfg = s.config;
    if (cfg) {
      for (const p of s.panes) {
        if (!p.sessionId) s.patchPane(p.id, { provider: cfg.defaultProvider, model: cfg.defaultModel ?? undefined });
      }
      void s.loadModels(cfg.defaultProvider);
    }
    s.closeSetup();
    s.setView("chat");
  }

  async function saveRoot(p: string): Promise<void> {
    const cfg = useStore.getState().config;
    if (!cfg) return;
    await run(async () => {
      const r = await api.saveFolderRoots(nextRoots(cfg.workspaceRoots, p, status?.steps.folders.custom ?? true));
      useStore.setState({ config: r.config });
      setPicked(p);
      const left = r.problems.length > 0 ? ` These now point outside every folder: ${r.problems.join("; ")}` : "";
      setFolderMsg({ ok: r.problems.length === 0, text: `Saved. ${r.restart}${left}` });
      const st = await api.getSetupStatus();
      setStatus(st);
    });
  }

  async function saveVault(p: string): Promise<void> {
    await run(async () => {
      const r = await api.saveHomeSettings({ vault: { root: p } });
      useStore.setState({ config: r.config });
      setFolderMsg({ ok: true, text: "Notes vault saved." });
    });
  }

  const roots = config?.workspaceRoots ?? [];
  const absRoots = roots.filter(isAbs);
  const providerName = providerNameFor(config, choice);
  let body: ReactNode;
  if (step === "provider") {
    body = (
      <AiStepView
        clis={clis}
        clisError={clisError}
        checking={checking}
        pick={pick}
        cliMsg={cliMsg}
        onPickCli={pickCli}
        onSignIn={(id) => void signIn(id)}
        onCheck={() => void checkTools()}
        api={{
          fields,
          hasKey: config?.providers[providerName]?.hasApiKey ?? false,
          test,
          models,
          model,
          onChoice: pickChoice,
          onField: (k, v) => setFields((f) => ({ ...f, [k]: v })),
          onTest: () => void testConnection(),
          onModel: setModel,
          bedrockCard: <BedrockSignInCard />,
        }}
      />
    );
  } else if (step === "cost") {
    body = (
      <CostStepView
        priceCount={Object.keys(config?.modelPrices ?? {}).length}
        pricesMsg={pricesMsg}
        amount={amount}
        mode={mode}
        onLoadPrices={() => void loadPrices()}
        onAmount={setAmount}
        onMode={setMode}
      />
    );
  } else if (step === "folders") {
    body = (
      <FoldersStepView
        roots={roots}
        custom={status?.steps.folders.custom ?? true}
        vault={config?.vault?.root}
        msg={folderMsg}
        busy={busy}
        onPickRoot={() => setPicking("root")}
        onPickVault={() => setPicking("vault")}
      />
    );
  } else {
    body = <DoneStepView lines={status ? summaryLines(status, config, w.skipped) : undefined} />;
  }

  return (
    <>
      <SetupWizardView
        index={w.index}
        busy={busy}
        error={error}
        onBack={() => dispatch({ type: "back" })}
        onSkip={() => {
          setError(undefined);
          dispatch({ type: "skip" });
        }}
        onNext={() => void run(async () => (step === "done" ? finish() : saveStep().then(() => dispatch({ type: "next" }))))}
        onClose={() => useStore.getState().closeSetup(true)}
      >
        {body}
      </SetupWizardView>
      {picking === "root" && (
        <FolderPicker
          title="Pick a workspace folder"
          scope="home"
          {...(absRoots[0] ? { start: absRoots[0] } : {})}
          onPick={(p) => void saveRoot(p)}
          onClose={() => setPicking(undefined)}
        />
      )}
      {picking === "vault" && (
        <FolderPicker
          title="Pick the notes vault"
          scope="roots"
          rule={{ insideRoot: true }}
          {...((picked ?? absRoots[absRoots.length - 1]) ? { start: (picked ?? absRoots[absRoots.length - 1])! } : {})}
          onPick={(p) => void saveVault(p)}
          onClose={() => setPicking(undefined)}
        />
      )}
    </>
  );
}
