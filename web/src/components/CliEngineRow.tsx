/**
 * web/src/components/CliEngineRow.tsx — one agent CLI's row in Settings >
 * Agent CLIs (W1-B): its status (same words as the Tools board: lib/connections.ts),
 * "Use for chat", "Use for builds", the OPT-IN "Use my own agents & plugins"
 * (with the kiro agent dropdown), a "How to sign in by hand" expander with the CLI's
 * OWN commands, and its honest capability label. All wording comes from
 * shared/cli-engines.ts so tests and the leak scan pin one source.
 *
 * Presentational (props in, callbacks out; the only local state is the
 * confirm step for own config), so it renders with react-dom/server in
 * tests. There is deliberately no login, token or key
 * field: the app only runs the user's already-logged-in binary.
 */
import { useState } from "react";
import type { CliStatus } from "@shared/types";
// Relative (not the @shared alias): vitest renders this row without the vite alias.
import { CLI_ACCOUNT_LABEL_RE, CLI_CONFIG_DIR_VAR, CLI_INSTALL, CLI_LOGIN_STEPS, cliCapabilityLabel } from "../../../shared/cli-engines";
import type { CliSaveBody } from "../api/client";
import { ConfirmDialog } from "./ops";
import { connectionState } from "../lib/connections";

/**
 * Overhaul review m6: what "Use my own agents & plugins" gives up, named in
 * the row and in the confirm step (docs/CONFIG.md, "The confinement
 * trade-off"). Kiro chat loses the generated profile's deny list.
 */
export function ownConfigCost(id: CliStatus["id"]): string {
  const base = "Runs with your real home folder, so your own agents, plugins, extensions and MCP servers load, and Vault Studio's per-run confinement is off for this CLI.";
  return id === "kiro"
    ? `${base} A Kiro chat no longer has Vault Studio's token, secrets.json and config.json, or your ~/.aws and ~/.ssh folders, denied to it; only your agent's own deniedPaths apply. Kiro builds always use the confined profile.`
    : `${base} It can reach whatever your own config allows, not only the workspace roots. Build safety flags stay on.`;
}

/**
 * The status chip. Tools & connections: the SAME words as the board and the
 * Connections page (lib/connections.ts), so one state never has two names.
 */
export function cliStatusText(c: Pick<CliStatus, "installed" | "auth">): string {
  return connectionState(c).label;
}

const TONE_CLASS = { ok: " vs-chip-ok", warn: " vs-chip-warn", neutral: "" } as const;

/**
 * The one line under a tool's name that says what to press next (2026-12-05).
 * It follows the tool's own install and sign-in check; `isDefault` is whether
 * chat already uses this tool.
 */
export function cliNextStep(c: Pick<CliStatus, "installed" | "auth" | "label">, isDefault = false): string {
  // Not installed is not an error: a short grey line, next to the row's Install button.
  if (!c.installed) return "Press Install, then Check again.";
  if (c.auth === "login-needed") return "Press Sign in and finish in the window that opens. Studio checks again when you come back.";
  if (isDefault) return c.auth === "ok" ? "Chat uses this tool." : "Chat uses this tool. It has no sign-in check Studio can run: if a chat fails, press Sign in.";
  if (c.auth === "ok") return "Signed in. Press Make default to chat through it.";
  return "Installed. It has no sign-in check Studio can run: press Sign in if you have not yet, then Make default.";
}

/**
 * Two accounts for one CLI (2026-11-01): the self-serve "Add a second account"
 * steps. Each returns the line to show under the form; a thrown Error's
 * message is shown in red (it carries the copy-paste command where no
 * sign-in window can open).
 */
export interface CliAccountActions {
  signIn: (label: string, binaryPath: string) => Promise<string>;
  add: (label: string, binaryPath: string) => Promise<string>;
}

export interface CliEngineRowProps {
  cli: CliStatus;
  path: string;
  msg?: { ok: boolean; text: string };
  onPath: (value: string) => void;
  onSave: (body: CliSaveBody) => void;
  /** Opens the CLI's own sign-in in a terminal window. Absent: no button. */
  onLogin?: () => void;
  /** Chat already uses this tool by default. */
  isDefault?: boolean;
  /** Makes this tool the one chat uses by default (checks it first). Absent: no button. */
  onMakeDefault?: () => void;
  /** A save or a check for this row is running: its buttons wait. */
  busy?: boolean;
  /** Absent: no "Add a second account" block. Shown only for CLIs with a config-folder variable. */
  accounts?: CliAccountActions;
  /** AWS Bedrock is the provider chat uses by default: the Bedrock-only limit line applies. */
  bedrockChosen?: boolean;
}

export function CliEngineRow({ cli: c, path, msg, onPath, onSave, onLogin, accounts, isDefault = false, onMakeDefault, busy = false, bedrockChosen = false }: CliEngineRowProps) {
  // A limit of a tool that is not installed yet is noise: the row stays short.
  const label = c.installed ? cliCapabilityLabel(c.id, { bedrockChosen }) : null;
  const install = CLI_INSTALL[c.id];
  const steps = CLI_LOGIN_STEPS[c.id];
  const agents = c.agents ?? [];
  const agentChoices = c.agentName && !agents.includes(c.agentName) ? [c.agentName, ...agents] : agents;
  // Review m6: turning own config ON asks first; turning it off applies at once.
  const [confirmOwn, setConfirmOwn] = useState(false);
  // Second account: label, optional separate program, and the last step's result.
  const [acctLabel, setAcctLabel] = useState("personal");
  const [acctPath, setAcctPath] = useState("");
  const [acctMsg, setAcctMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [acctBusy, setAcctBusy] = useState(false);
  const configVar = CLI_CONFIG_DIR_VAR[c.id];
  const labelOk = CLI_ACCOUNT_LABEL_RE.test(acctLabel.trim().toLowerCase());
  const chip = connectionState(c);
  // One filled button per row: Sign in while that is what is missing, else Make default.
  const needsSignIn = c.auth === "login-needed";
  const canDefault = Boolean(onMakeDefault) && c.installed && !needsSignIn && !isDefault;
  const signInFilled = needsSignIn || (!canDefault && !isDefault && c.auth !== "ok");
  async function runAccountStep(step: "signIn" | "add") {
    if (!accounts) return;
    setAcctBusy(true);
    setAcctMsg(undefined);
    try {
      const text = await accounts[step](acctLabel.trim().toLowerCase(), acctPath.trim());
      setAcctMsg({ ok: true, text });
    } catch (e) {
      setAcctMsg({ ok: false, text: (e as Error).message });
    } finally {
      setAcctBusy(false);
    }
  }
  return (
    <div data-testid={`cli-row-${c.id}`} className="vs-card" style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <strong>{c.label}</strong>
        <span className={`vs-chip${TONE_CLASS[chip.tone]}`} data-testid={`cli-installed-${c.id}`}>{chip.label}</span>
        {isDefault && <span className="vs-chip vs-chip-ok" data-testid={`cli-default-${c.id}`}>Chat default</span>}
        {c.version && <span className="vs-chip mono">{c.version}</span>}
        <span style={{ flex: 1 }} />
        {onLogin && c.installed && (
          <button type="button" className={signInFilled ? "vs-btn" : "vs-btn-ghost vs-btn"} data-testid={`cli-signin-${c.id}`} disabled={busy} onClick={onLogin}>
            {c.auth === "ok" ? "Sign in again" : "Sign in"}
          </button>
        )}
        {canDefault && (
          <button type="button" className="vs-btn" data-testid={`cli-make-default-${c.id}`} disabled={busy} onClick={onMakeDefault}>
            Make default
          </button>
        )}
        {!c.installed && (
          // The one button of a missing tool: its official install page, in a new tab.
          <a className="vs-btn" data-testid={`cli-install-${c.id}`} href={install.docs} target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>
            Install
          </a>
        )}
      </div>
      <div data-testid={`cli-next-${c.id}`} style={{ fontSize: 13, color: "var(--text-dim)", marginTop: 4 }}>
        {cliNextStep(c, isDefault)}
      </div>
      {label && (
        <div data-testid={`cli-label-${c.id}`} style={{ fontSize: 12, color: "var(--warning, var(--text-dim))", marginTop: 6 }}>
          {label}
        </div>
      )}
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 6, fontSize: 13 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input type="checkbox" data-testid={`cli-chat-${c.id}`} checked={c.chatEnabled} onChange={(e) => onSave({ chatEnabled: e.target.checked })} />
          Use for chat
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input type="checkbox" data-testid={`cli-engine-${c.id}`} checked={c.engineEnabled} onChange={(e) => onSave({ engineEnabled: e.target.checked })} />
          Use for builds
        </label>
      </div>
      <div data-testid={`cli-use-help-${c.id}`} style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 2 }}>
        Use for chat adds it to the list of AIs you can pick in a chat. Use for builds lets Studio run builds with it.
      </div>
      {msg && (
        <div role={msg.ok ? "status" : "alert"} data-testid={`cli-msg-${c.id}`} style={{ marginTop: 4, fontSize: 12, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>
          {msg.text}
        </div>
      )}
      <details data-testid={`cli-advanced-${c.id}`} style={{ marginTop: 6, fontSize: 12 }}>
        <summary style={{ cursor: "pointer", color: "var(--text-dim)" }}>More options for {c.label}</summary>
      {/* The longer install hint lives in this fold, so a missing tool's row stays one grey line. */}
      {!c.installed && <div data-testid={`cli-install-hint-${c.id}`} style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 6 }}>{c.installHint}</div>}
      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, marginTop: 6 }}>
        <input type="checkbox" data-testid={`cli-own-${c.id}`} checked={c.useOwnConfig} onChange={(e) => (e.target.checked ? setConfirmOwn(true) : onSave({ useOwnConfig: false }))} />
        Use my own agents &amp; plugins
      </label>
      <ConfirmDialog
        open={confirmOwn}
        testId={`cli-own-confirm-${c.id}`}
        title={`Use your own agents & plugins for ${c.label}?`}
        confirmLabel="Turn it on"
        tone="danger"
        onConfirm={() => {
          setConfirmOwn(false);
          onSave({ useOwnConfig: true });
        }}
        onCancel={() => setConfirmOwn(false)}
      >
        {ownConfigCost(c.id)} Turn it on only for a CLI whose config you trust.
      </ConfirmDialog>
      {c.chatEnabled && c.chatProvider && (
        <div data-testid={`cli-chat-provider-${c.id}`} style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>
          Shown in chat&apos;s list of AIs as <span className="mono">{c.chatProvider}</span>. It uses its own default model.
        </div>
      )}
      {c.useOwnConfig && (
        <div data-testid={`cli-own-note-${c.id}`} style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 4 }}>
          {ownConfigCost(c.id)}
        </div>
      )}
      {c.id === "kiro" && c.useOwnConfig && (
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, marginTop: 6 }}>
          Agent
          <select
            className="vs-select"
            data-testid={`cli-agent-${c.id}`}
            aria-label="Kiro agent"
            value={c.agentName ?? ""}
            onChange={(e) => onSave({ agentName: e.target.value || null })}
          >
            <option value="">Kiro&apos;s own default agent</option>
            {agentChoices.map((a) => (
              <option key={a} value={a}>{a}</option>
            ))}
          </select>
          <span style={{ color: "var(--text-faint)", fontSize: 12 }}>{agents.length} found in ~/.kiro/agents</span>
        </label>
      )}
      {c.installed && c.auth !== "ok" && (
        <div style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 6 }} data-testid={`cli-login-${c.id}`}>
          {c.loginHint}
        </div>
      )}
      {accounts && configVar && c.installed && (
        <details data-testid={`cli-account-${c.id}`} style={{ marginTop: 6, fontSize: 12 }}>
          <summary style={{ cursor: "pointer" }}>Add a second account (e.g. a personal one)</summary>
          <p style={{ margin: "4px 0", color: "var(--text-dim)" }}>
            Two sign-ins for one CLI: Studio makes a separate config folder (<span className="mono">~/.{c.id}-&lt;label&gt;</span>), opens {c.label}&apos;s
            own sign-in with <span className="mono">{configVar}</span> pointing at it, then adds a provider named <span className="mono">{c.id}-&lt;label&gt;</span> you
            can pick in Chat. Studio never sees the password. Each sign-in sees only what you send it.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "grid", gap: 2 }}>
              <span style={{ color: "var(--text-dim)" }}>A short name for it</span>
              <input className="vs-input mono" data-testid={`cli-account-label-${c.id}`} value={acctLabel} onChange={(e) => setAcctLabel(e.target.value)} placeholder="personal" style={{ width: 160 }} />
            </label>
            <label style={{ display: "grid", gap: 2, flex: 1, minWidth: 220 }}>
              <span style={{ color: "var(--text-dim)" }}>Program path (optional, only for a different install of {c.label})</span>
              <input className="vs-input mono" data-testid={`cli-account-path-${c.id}`} value={acctPath} onChange={(e) => setAcctPath(e.target.value)} placeholder="blank = the same program as above" />
            </label>
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
            <button type="button" className="vs-btn" data-testid={`cli-account-signin-${c.id}`} disabled={acctBusy || !labelOk} onClick={() => void runAccountStep("signIn")}>
              1. Open sign-in window
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" data-testid={`cli-account-add-${c.id}`} disabled={acctBusy || !labelOk} onClick={() => void runAccountStep("add")}>
              2. Check and add
            </button>
          </div>
          {!labelOk && <div role="alert" style={{ color: "var(--danger)", marginTop: 4 }}>The short name: 1 to 32 small letters, digits or hyphens, for example personal.</div>}
          {acctMsg && (
            <div data-testid={`cli-account-msg-${c.id}`} style={{ marginTop: 4, color: acctMsg.ok ? "var(--text-dim)" : "var(--danger)", whiteSpace: "pre-wrap" }}>
              {acctMsg.text}
            </div>
          )}
        </details>
      )}
      <details data-testid={`cli-howto-${c.id}`} style={{ marginTop: 6, fontSize: 12 }}>
        <summary style={{ cursor: "pointer" }}>How to sign in by hand</summary>
        <ol style={{ margin: "4px 0 0", paddingLeft: 18 }}>
          {steps.map((s) => (
            <li key={s.cmd}>
              <code className="mono">{s.cmd}</code> — {s.note}
            </li>
          ))}
        </ol>
        <div style={{ color: "var(--text-faint)", marginTop: 4 }}>Type these in your own terminal (the window where you type commands). Vault Studio never asks for or stores a login.</div>
      </details>
      <label htmlFor={`cli-path-input-${c.id}`} style={{ display: "block", fontSize: 12, color: "var(--text-dim)", marginTop: 6 }}>
        Where the program is (its path; optional). Only needed if Studio cannot find {c.label}.
      </label>
      <div style={{ display: "flex", gap: 8, marginTop: 2 }}>
        <input
          id={`cli-path-input-${c.id}`}
          className="vs-input mono"
          data-testid={`cli-path-${c.id}`}
          aria-label={`${c.label} binary path`}
          // Program name only: the resolved path would put the user's home dir on screen (and in screenshots).
          placeholder={`e.g. /usr/local/bin/${c.binary.split(/[\\/]/).pop() ?? c.binary} (blank: Studio looks for it)`}
          value={path}
          onChange={(e) => onPath(e.target.value)}
        />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`cli-path-save-${c.id}`} onClick={() => onSave({ binaryPath: path.trim() || null })}>
          Save this location
        </button>
      </div>
      {c.passthrough && (
        // F2 (A): read-only. Names only (never values or full paths); edit cliTools.<id>.passthrough in config.json.
        <div data-testid={`cli-passthrough-${c.id}`} style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)" }}>
          Wrapper passthrough ({c.passthrough.source === "config" ? "from config.json" : "auto-detected"}, read-only):{" "}
          {c.passthrough.home.length === 0 && c.passthrough.env.length === 0 ? (
            "none on this host"
          ) : (
            <span className="mono">{[...c.passthrough.home.map((h) => `~/${h}`), ...c.passthrough.env].join(", ")}</span>
          )}
          . Linked into the private build HOME for the CLI&apos;s own wrapper only; never your credential stores, and denied
          to the model.
          {c.passthrough.skipped.length > 0 && <div style={{ color: "var(--text-faint)" }}>Skipped: {c.passthrough.skipped.join("; ")}</div>}
        </div>
      )}
      </details>
    </div>
  );
}
