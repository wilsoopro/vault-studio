/**
 * web/src/components/BedrockSignInCard.tsx — the AWS Bedrock sign-in card.
 *
 * One self-contained card, shown in Settings > Tools & connections and in the
 * setup wizard when Bedrock is picked. Three ways to sign in, in order:
 *   A. Sign in with AWS: the server opens `aws login` in a window on this
 *      computer. Studio never sees the password.
 *   B. Paste access keys.  C. Paste a Bedrock API key.
 *      Both go to the server's private secrets file and are never sent back:
 *      afterwards the card can only say "Saved", with Replace and Remove.
 * "Check it works" saves the region (creating the provider the first time),
 * then lists the models the account offers; ticking one makes it the default.
 *
 * BedrockSignInCardView is stateless (tests render it with
 * react-dom/server); BedrockSignInCard holds the state and the API calls.
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import { Check } from "@phosphor-icons/react";
import { awsCliInstallUrl, BEDROCK_REGIONS, bedrockConsoleUrl, type BedrockAuthMode } from "@shared/bedrock";
import { api, type AwsStatus, type BedrockCredentialsInput } from "../api/client";
import { useStore } from "../store";
import { ConfirmDialog } from "./ops";
import {
  awsCliState,
  bedrockFailure,
  bedrockProviderName,
  bedrockRegionOf,
  awsSignInLine,
  bedrockSaveBody,
  choiceForAuth,
  modelChoices,
  removeSavedWords,
  AWS_CLI_INSTALL_URL,
  type AwsCliState,
  type BedrockChoice,
  type BedrockFailure,
  type ModelChoice,
} from "../lib/bedrock-card";

export const BEDROCK_CARD_TITLE = "AWS Bedrock (Claude, Nova, Llama on your AWS account)";
export const BEDROCK_CARD_HELP = "Use AI models through your own AWS account. Pick one way to sign in.";

export interface BedrockCardFields {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
  apiKey: string;
}
export const EMPTY_BEDROCK_FIELDS: BedrockCardFields = { accessKeyId: "", secretAccessKey: "", sessionToken: "", apiKey: "" };

/** What the last "Check it works" (or one-prompt try) found. */
export type BedrockTestState =
  | { state: "running" }
  | { state: "pass"; models: ModelChoice[] }
  | ({ state: "fail"; detail?: string } & BedrockFailure);

export interface BedrockSignInCardViewProps {
  /** Heading above the card title, e.g. "Add AWS Bedrock" when no Bedrock provider exists yet. */
  heading?: string;
  choice: BedrockChoice;
  /** What is stored on the server for this provider. */
  saved: BedrockAuthMode;
  /** The user pressed Replace: show the paste fields although something is saved. */
  replacing?: boolean;
  cli: AwsCliState;
  region: string;
  fields: BedrockCardFields;
  busy?: boolean;
  /** One line after Sign in with AWS: a window opened, the command to run instead, or why it could not. */
  signIn?: { ok: boolean; text: string; command?: string };
  /** The AWS CLI install page for this computer (default: the page's top). */
  installUrl?: string;
  test?: BedrockTestState;
  /** The default model, when it belongs to this provider. */
  defaultModel?: string;
  /** Result of sending one short prompt to the default model. */
  prompt?: { state: "running" } | { state: "pass" } | ({ state: "fail"; detail?: string } & BedrockFailure);
  onChoice: (c: BedrockChoice) => void;
  onRegion: (r: string) => void;
  onField: (k: keyof BedrockCardFields, v: string) => void;
  onSignIn: () => void;
  onReplace: () => void;
  onRemove: () => void;
  onTest: () => void;
  onModel: (id: string) => void;
  onPrompt: () => void;
}

const help = (text: string): ReactNode => (
  <span className="vs-setup-note" style={{ display: "block", fontSize: 12, color: "var(--text-dim)" }}>
    {text}
  </span>
);

/** A passing result: the Check icon in the theme's "ok" colour (as the Vault Brain page does), then the words. */
function Passed({ children }: { children: ReactNode }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--ok)" }}>
      <Check size={14} weight="bold" aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

const CHOICES: { id: BedrockChoice; label: string; note: string }[] = [
  { id: "signin", label: "Sign in with AWS", note: "Opens your browser. Studio never sees your password." },
  { id: "keys", label: "Paste access keys", note: "Kept in a private file on this computer. Never shown again." },
  { id: "apikey", label: "Paste a Bedrock API key", note: "Kept in a private file on this computer. Never shown again." },
];

/** A red line with its one fix, and the service's own words folded away under Details. */
function FailureLine(p: { testId: string; failure: BedrockFailure & { detail?: string }; onSignIn: () => void }) {
  const { fix } = p.failure;
  return (
    <div role="alert" data-testid={p.testId} style={{ marginTop: 8, fontSize: 13 }}>
      <span style={{ color: "var(--danger)" }}>{p.failure.line}</span>{" "}
      {fix.kind === "sign-in" && (
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${p.testId}-fix`} onClick={p.onSignIn}>
          Sign in with AWS
        </button>
      )}
      {fix.kind === "link" && (
        <a data-testid={`${p.testId}-fix`} href={fix.href} target="_blank" rel="noreferrer noopener">
          {fix.label}
        </a>
      )}
      {p.failure.detail && (
        <details style={{ marginTop: 4, color: "var(--text-dim)", fontSize: 12 }}>
          <summary>Details</summary>
          {p.failure.detail}
        </details>
      )}
    </div>
  );
}

/** Choice A: the Sign in button, or one Install link when the AWS CLI is missing or too old. */
function SignInChoice(p: Pick<BedrockSignInCardViewProps, "cli" | "saved" | "busy" | "signIn" | "installUrl" | "onSignIn" | "onRemove">) {
  if (p.saved !== "chain") {
    return (
      <div data-testid="bedrock-signin-blocked" style={{ fontSize: 13 }}>
        Saved keys are in use. Remove them to sign in this way.{" "}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="bedrock-remove" disabled={p.busy} onClick={p.onRemove}>
          Remove saved keys
        </button>
      </div>
    );
  }
  if (p.cli === "checking") return <div role="status" data-testid="bedrock-cli-checking" style={{ fontSize: 13, color: "var(--text-dim)" }}>Checking this computer for the AWS CLI…</div>;
  if (p.cli !== "ready") {
    return (
      <div data-testid={`bedrock-cli-${p.cli}`} style={{ fontSize: 13 }}>
        {p.cli === "missing"
          ? "Sign in with AWS needs the AWS CLI, a free program from AWS. It is not installed."
          : "Your AWS CLI (a free program from AWS) is too old for Sign in with AWS."}{" "}
        <a data-testid="bedrock-cli-install" href={p.installUrl ?? AWS_CLI_INSTALL_URL} target="_blank" rel="noreferrer noopener">
          Install the AWS CLI
        </a>
        {help("After installing, close and reopen Studio, then come back here.")}
      </div>
    );
  }
  return (
    <div>
      <button type="button" className="vs-btn" data-testid="bedrock-signin" disabled={p.busy} onClick={p.onSignIn}>
        Sign in with AWS
      </button>
      {p.signIn && (
        <span role="status" data-testid="bedrock-signin-result" style={{ marginLeft: 8, fontSize: 13, color: p.signIn.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {p.signIn.text}
        </span>
      )}
      {/* No window could be opened here (not Windows): the command to run, to copy. Not a failure, so not red. */}
      {p.signIn?.command && (
        <code className="mono" data-testid="bedrock-signin-command" style={{ display: "block", marginTop: 4, fontSize: 13, userSelect: "all" }}>
          {p.signIn.command}
        </code>
      )}
    </div>
  );
}

/** Choices B and C: "Saved" with Replace / Remove, or the paste fields. */
function PasteChoice(p: Pick<BedrockSignInCardViewProps, "choice" | "saved" | "replacing" | "fields" | "busy" | "onField" | "onReplace" | "onRemove">) {
  const mine: BedrockAuthMode = p.choice === "keys" ? "keys" : "bearer";
  if (p.saved === mine && !p.replacing) {
    return (
      <div data-testid="bedrock-saved" style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
        <Passed>Saved</Passed>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="bedrock-replace" disabled={p.busy} onClick={p.onReplace}>
          {mine === "keys" ? "Replace saved keys" : "Replace saved key"}
        </button>
        <button type="button" className="vs-btn-danger vs-btn" data-testid="bedrock-remove" disabled={p.busy} onClick={p.onRemove}>
          {mine === "keys" ? "Remove saved keys" : "Remove saved key"}
        </button>
      </div>
    );
  }
  const field = (k: keyof BedrockCardFields, label: string, note: string, secret = true) => (
    <label style={{ display: "block", marginBottom: 6 }}>
      <span className="vs-field-label" style={{ fontSize: 12, color: "var(--text-dim)" }}>{label}</span>
      <input
        className="vs-input"
        data-testid={`bedrock-field-${k}`}
        type={secret ? "password" : "text"}
        autoComplete="off"
        spellCheck={false}
        value={p.fields[k]}
        onChange={(e) => p.onField(k, e.target.value)}
      />
      {help(note)}
    </label>
  );
  if (p.choice === "apikey") return <div>{field("apiKey", "Bedrock API key", "Make one in the AWS Console: Bedrock, API keys, Create.")}</div>;
  return (
    <div>
      {field("accessKeyId", "Access key ID", "The shorter one, in capital letters and digits.", false)}
      {field("secretAccessKey", "Secret access key", "The longer one. Shown once when AWS made it.")}
      {field("sessionToken", "Session token (optional)", "Only for temporary keys. Leave blank otherwise.")}
    </div>
  );
}

/** What a test found: a running note, the red line, or the tick and the model list. */
function TestResult(p: Pick<BedrockSignInCardViewProps, "test" | "defaultModel" | "prompt" | "busy" | "onModel" | "onPrompt" | "onSignIn"> & { group: string }) {
  const t = p.test;
  if (!t) return null;
  if (t.state === "running") return <div role="status" data-testid="bedrock-test-running" style={{ marginTop: 8, fontSize: 13, color: "var(--text-dim)" }}>Testing the connection…</div>;
  if (t.state === "fail") return <FailureLine testId="bedrock-test-fail" failure={t} onSignIn={p.onSignIn} />;
  return (
    <div data-testid="bedrock-test-pass" style={{ marginTop: 8 }}>
      <div role="status" style={{ fontSize: 13 }}>
        <Passed>Connected. {t.models.length} model{t.models.length === 1 ? "" : "s"} found.</Passed>
      </div>
      {t.models.length === 0 ? (
        <div data-testid="bedrock-models-empty" style={{ fontSize: 13, color: "var(--text-dim)", marginTop: 4 }}>
          No chat models in this region. Pick another region, then test again.
        </div>
      ) : (
        <fieldset style={{ border: 0, padding: 0, margin: "6px 0 0" }}>
          <legend style={{ fontSize: 12, color: "var(--text-dim)", padding: 0 }}>Tick the model new chats start with.</legend>
          <ul data-testid="bedrock-models" style={{ listStyle: "none", padding: 0, margin: "4px 0 0", maxHeight: 220, overflowY: "auto" }}>
            {t.models.map((m) => (
              <li key={m.id}>
                <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, padding: "2px 0" }}>
                  <input
                    type="radio"
                    name={`vs-bedrock-default-model-${p.group}`}
                    data-testid={`bedrock-model-${m.id}`}
                    checked={p.defaultModel === m.id}
                    disabled={p.busy}
                    onChange={() => p.onModel(m.id)}
                  />
                  <span title={m.id}>{m.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      {p.defaultModel && t.models.some((m) => m.id === p.defaultModel) && (
        <div style={{ marginTop: 6 }}>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="bedrock-prompt" disabled={p.busy || p.prompt?.state === "running"} onClick={p.onPrompt}>
            Send one test message
          </button>
          {help("Sends one short message to the ticked model. May cost a little.")}
          {p.prompt?.state === "running" && <div role="status" data-testid="bedrock-prompt-running" style={{ fontSize: 13, color: "var(--text-dim)" }}>Waiting for a reply…</div>}
          {p.prompt?.state === "pass" && <div role="status" data-testid="bedrock-prompt-pass" style={{ fontSize: 13 }}><Passed>The model replied.</Passed></div>}
          {p.prompt?.state === "fail" && <FailureLine testId="bedrock-prompt-fail" failure={p.prompt} onSignIn={p.onSignIn} />}
        </div>
      )}
    </div>
  );
}

export function BedrockSignInCardView(p: BedrockSignInCardViewProps) {
  // A saved region that is not in the list (typed by hand in Advanced) stays selectable.
  const regions = (BEDROCK_REGIONS as readonly string[]).includes(p.region) ? BEDROCK_REGIONS : [p.region, ...BEDROCK_REGIONS];
  // Two cards can be on screen at once (Settings behind the setup wizard), so each gets its own radio group names.
  const group = useId();
  return (
    <section className="vs-card" data-testid="bedrock-card" aria-label="AWS Bedrock sign-in" style={{ padding: 12, marginBottom: 12 }}>
      {p.heading && <div data-testid="bedrock-card-heading" style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 2 }}>{p.heading}</div>}
      <strong style={{ display: "block" }}>{BEDROCK_CARD_TITLE}</strong>
      <p data-testid="bedrock-card-help" style={{ color: "var(--text-dim)", fontSize: 13, margin: "2px 0 10px" }}>{BEDROCK_CARD_HELP}</p>

      <div role="radiogroup" aria-label="How to sign in" style={{ display: "grid", gap: 6, marginBottom: 10 }}>
        {CHOICES.map((c) => (
          <label key={c.id} data-testid={`bedrock-choice-${c.id}`} data-selected={p.choice === c.id} style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
            <input type="radio" name={`vs-bedrock-choice-${group}`} checked={p.choice === c.id} onChange={() => p.onChoice(c.id)} style={{ marginTop: 3 }} />
            <span>
              <span style={{ fontSize: 14 }}>{c.label}</span>
              {c.id === "signin" && <span className="vs-chip" style={{ marginLeft: 6 }}>Recommended</span>}
              {help(c.note)}
            </span>
          </label>
        ))}
      </div>

      <div data-testid={`bedrock-panel-${p.choice}`} style={{ marginBottom: 10 }}>
        {p.choice === "signin" ? <SignInChoice {...p} /> : <PasteChoice {...p} />}
      </div>

      {/* Only the list is narrow: the help line gets the card's width, so it stays on one line. */}
      <label style={{ display: "block", marginBottom: 10 }}>
        <span className="vs-field-label" style={{ fontSize: 12, color: "var(--text-dim)" }}>AWS region</span>
        <select className="vs-select" data-testid="bedrock-region" style={{ maxWidth: 260 }} value={p.region} disabled={p.busy} onChange={(e) => p.onRegion(e.target.value)}>
          {regions.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        {help("Where your Bedrock models run. Most people keep the default.")}
      </label>

      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <button type="button" className="vs-btn" data-testid="bedrock-test" disabled={p.busy || p.test?.state === "running"} onClick={p.onTest}>
          Check it works
        </button>
        <a data-testid="bedrock-console-link" href={bedrockConsoleUrl(p.region)} target="_blank" rel="noreferrer noopener" style={{ fontSize: 13 }}>
          Open Bedrock in the AWS console
        </a>
      </div>
      {help("Saves this card, then lists your models. No message is sent.")}
      <TestResult {...p} group={group} />
    </section>
  );
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The pasted fields as the server takes them, or undefined when the required ones are blank. */
export function credentialsFromFields(choice: BedrockChoice, f: BedrockCardFields): BedrockCredentialsInput | undefined {
  if (choice === "apikey") return f.apiKey.trim() ? { mode: "bearer", apiKey: f.apiKey.trim() } : undefined;
  if (choice !== "keys" || !f.accessKeyId.trim() || !f.secretAccessKey.trim()) return undefined;
  return {
    mode: "keys",
    accessKeyId: f.accessKeyId.trim(),
    secretAccessKey: f.secretAccessKey.trim(),
    ...(f.sessionToken.trim() ? { sessionToken: f.sessionToken.trim() } : {}),
  };
}

export function BedrockSignInCard({ heading, onTested }: { heading?: string; /** A connection test ended (Settings re-reads its ticks); `ok` says whether it passed. */ onTested?: (ok: boolean) => void }) {
  const config = useStore((s) => s.config);
  const name = bedrockProviderName(config);
  const provider = config?.providers[name];
  const saved: BedrockAuthMode = (provider?.type === "bedrock" && provider.bedrockAuth) || "chain";

  const [choice, setChoice] = useState<BedrockChoice>(choiceForAuth(saved));
  const [region, setRegion] = useState(bedrockRegionOf(config, name));
  const [fields, setFields] = useState<BedrockCardFields>(EMPTY_BEDROCK_FIELDS);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [aws, setAws] = useState<AwsStatus | undefined>();
  const [signIn, setSignIn] = useState<BedrockSignInCardViewProps["signIn"]>();
  const [test, setTest] = useState<BedrockTestState | undefined>();
  const [prompt, setPrompt] = useState<BedrockSignInCardViewProps["prompt"]>();
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Follow the server: what is stored decides the starting choice, the saved region the dropdown.
  useEffect(() => setChoice(choiceForAuth(saved)), [saved]);
  const savedRegion = bedrockRegionOf(config, name);
  useEffect(() => setRegion(savedRegion), [savedRegion]);
  useEffect(() => {
    let live = true;
    api
      .getAwsStatus()
      .then((s) => live && setAws(s))
      // The check itself failing reads as "not installed": the Install link is the safe fix.
      .catch(() => live && setAws({ cli: { installed: false }, configFile: "missing", profiles: [] }));
    return () => {
      live = false;
    };
  }, []);

  const failed = (e: unknown): BedrockTestState => ({ state: "fail", line: errText(e), fix: { kind: "none" } });
  const removeWords = removeSavedWords(saved);

  async function doSignIn(): Promise<void> {
    setChoice("signin");
    try {
      setSignIn(awsSignInLine(await api.awsLogin(provider?.profile, true)));
    } catch (e) {
      setSignIn({ ok: false, text: errText(e) });
    }
  }

  async function doRemove(): Promise<void> {
    setBusy(true);
    try {
      const r = await api.removeBedrockCredentials(name);
      useStore.setState({ config: r.config });
      setReplacing(false);
      setTest(undefined);
      // The stored keys are gone, so an earlier passing test no longer stands.
      onTested?.(false);
    } catch (e) {
      setTest(failed(e));
    } finally {
      setBusy(false);
    }
  }

  /** Save the card (provider + region, then any pasted keys), then list the models. */
  async function doTest(): Promise<void> {
    const pasted = credentialsFromFields(choice, fields);
    const wanted: BedrockAuthMode = choice === "keys" ? "keys" : choice === "apikey" ? "bearer" : "chain";
    if (choice !== "signin" && !pasted && (saved !== wanted || replacing)) {
      return setTest({ state: "fail", line: choice === "keys" ? "Paste both access keys first." : "Paste your Bedrock API key first.", fix: { kind: "none" } });
    }
    setBusy(true);
    setPrompt(undefined);
    setTest({ state: "running" });
    try {
      const s = useStore.getState();
      const cfg = s.config;
      if (!cfg) throw new Error("The settings are not loaded yet. Try again in a moment.");
      // Creates the provider on the first save; afterwards only a region change is written.
      if (cfg.providers[name]?.type !== "bedrock" || cfg.providers[name]?.region !== region) {
        await s.saveConfig(bedrockSaveBody(cfg, name, region));
      }
      if (pasted) {
        const r = await api.saveBedrockCredentials(name, pasted);
        useStore.setState({ config: r.config });
        // The fields are cleared at once: the keys now live only in the private file.
        setFields(EMPTY_BEDROCK_FIELDS);
        setReplacing(false);
      }
      const res = await api.testProvider(name);
      // The "signed in" tick follows a test, passed or not.
      onTested?.(res.ok);
      if (!res.ok) {
        setTest({ state: "fail", ...bedrockFailure(res.code, { region }), ...(res.error ? { detail: res.error } : {}) });
        return;
      }
      const now = useStore.getState().config;
      const current = now?.defaultProvider === name ? (now.defaultModel ?? undefined) : undefined;
      setTest({ state: "pass", models: modelChoices(res.models ?? [], current) });
      // The composer's model picker reads the same list.
      void useStore.getState().reloadModels(name);
    } catch (e) {
      setTest(failed(e));
    } finally {
      setBusy(false);
    }
  }

  /** Tick a model: this provider and model become the default for new chats. */
  async function doModel(id: string): Promise<void> {
    const s = useStore.getState();
    if (!s.config) return;
    setBusy(true);
    setPrompt(undefined);
    try {
      await s.saveConfig(bedrockSaveBody(s.config, name, region, id));
    } catch (e) {
      setTest(failed(e));
    } finally {
      setBusy(false);
    }
  }

  const defaultModel = config?.defaultProvider === name ? (config.defaultModel ?? undefined) : undefined;

  async function doPrompt(): Promise<void> {
    if (!defaultModel) return;
    setPrompt({ state: "running" });
    try {
      const r = await api.testProviderChat(name, defaultModel);
      if (r.ok) return setPrompt({ state: "pass" });
      setPrompt({ state: "fail", ...bedrockFailure(r.code, { region, model: defaultModel }), ...(r.error ? { detail: r.error } : {}) });
    } catch (e) {
      setPrompt({ state: "fail", line: errText(e), fix: { kind: "none" } });
    }
  }

  return (
    <>
    <BedrockSignInCardView
      {...(heading ? { heading } : {})}
      choice={choice}
      saved={saved}
      replacing={replacing}
      cli={awsCliState(aws)}
      region={region}
      fields={fields}
      busy={busy}
      {...(signIn ? { signIn } : {})}
      installUrl={awsCliInstallUrl(typeof navigator === "undefined" ? undefined : navigator.userAgent)}
      {...(test ? { test } : {})}
      {...(defaultModel ? { defaultModel } : {})}
      {...(prompt ? { prompt } : {})}
      onChoice={(c) => {
        setChoice(c);
        setReplacing(false);
      }}
      onRegion={setRegion}
      onField={(k, v) => setFields((f) => ({ ...f, [k]: v }))}
      onSignIn={() => void doSignIn()}
      onReplace={() => setReplacing(true)}
      onRemove={() => setConfirmRemove(true)}
      onTest={() => void doTest()}
      onModel={(id) => void doModel(id)}
      onPrompt={() => void doPrompt()}
    />
    {/* Removing the saved keys cannot be undone here (they are never shown again): it asks once. */}
    <ConfirmDialog
      open={confirmRemove}
      testId="bedrock-remove-confirm"
      title={removeWords.title}
      confirmLabel={removeWords.confirmLabel}
      tone="danger"
      onConfirm={() => {
        setConfirmRemove(false);
        void doRemove();
      }}
      onCancel={() => setConfirmRemove(false)}
    >
      {/* True to the server: the stored entry is removed from the private secrets file (server/secrets.ts setProviderBedrockCredentials). */}
      {removeWords.body}
    </ConfirmDialog>
    </>
  );
}
