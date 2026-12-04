/**
 * web/src/components/SetupWizard.tsx — S7: the first-run setup wizard, an
 * overlay that takes a new install to a working chat in five screens with no
 * config.json edit: (1) model provider, (2) cost (bundled prices + monthly
 * budget), (3) folders (workspace root + optional notes vault, with the S2
 * folder picker), (4) agent CLIs (the Settings section, CliEngineRow per CLI),
 * (5) Done (what is now in force) + Open chat. Every step can be skipped.
 *
 * Every save goes through a route that already exists (POST /api/config,
 * /api/providers/test, /api/usage/prices/*, /api/usage/budget, PUT
 * /api/config/roots, /api/config/home, /api/cli/:id); finishing writes
 * <home>/setup.json through POST /api/setup/complete, after which it no longer
 * opens by itself. "Finish later" closes it for this tab session only.
 *
 * The step views are stateless (props in, callbacks out) so the tests render
 * them with react-dom/server; SetupWizard owns the state and the requests.
 */
import { useEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { SetupStatus } from "@shared/types";
import { api } from "../api/client";
import { useStore } from "../store";
import {
  SETUP_STEPS,
  choiceOf,
  initialFields,
  initialWizard,
  nextRoots,
  progressPct,
  providerInput,
  providerNameFor,
  providerSaveBody,
  providersFromConfig,
  summaryLines,
  wizardReducer,
  type ProviderChoice,
  type ProviderFields,
  type SummaryLine,
} from "../lib/setup-wizard";
import { staggerIndex, stepDirection } from "../lib/motion";
import { FolderPicker } from "./FolderPicker";
import { CliToolsSection } from "../pages/Settings";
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
            {isLast ? "Open chat" : "Save and continue"}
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
  choice: ProviderChoice;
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
}

export function ProviderStepView(p: ProviderStepViewProps) {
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
      <p className="vs-setup-lead">Choose a real API provider, or skip this step to use an agent CLI. No demo provider is created. You can change providers later in Connections.</p>
      <div className="vs-setup-choices" role="radiogroup" aria-label="Model provider">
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
      {p.choice === "bedrock" && (
        <div className="vs-setup-fields">
          {field("profile", "AWS profile", "blank = the default credential chain")}
          {field("region", "AWS region", "e.g. us-east-1")}
        </div>
      )}
      {p.choice === "anthropic" && (
        <div className="vs-setup-fields">{field("apiKey", "API key", p.hasKey ? "a key is stored (leave blank to keep it)" : "paste your key", "password")}</div>
      )}
      {p.choice === "local" && <div className="vs-setup-fields">{field("baseURL", "Server URL", "http://localhost:11434/v1")}</div>}
      {p.choice !== "mock" && (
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
      {p.choice !== "mock" && p.models.length > 0 && (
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

type Msg = { ok: boolean; text: string };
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
  // Step 1.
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
    // Folders and Agent CLIs save each change at once; re-read the config they changed.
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
      <ProviderStepView
        choice={choice}
        fields={fields}
        hasKey={config?.providers[providerName]?.hasApiKey ?? false}
        test={test}
        models={models}
        model={model}
        onChoice={pickChoice}
        onField={(k, v) => setFields((f) => ({ ...f, [k]: v }))}
        onTest={() => void testConnection()}
        onModel={setModel}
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
  } else if (step === "clis") {
    body = (
      <div>
        <p className="vs-setup-lead">Optional: chat through an agent CLI you already use. Tick &quot;Use for chat&quot; on one that is logged in, or skip.</p>
        <CliToolsSection />
        {/* Import my skills: a pointer only (no import here, so the wizard's progress is never lost). */}
        <p className="vs-setup-lead" data-testid="setup-skills-hint" style={{ marginTop: 8 }}>{SETUP_SKILLS_HINT}</p>
      </div>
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
