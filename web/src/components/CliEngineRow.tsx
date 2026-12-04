/**
 * web/src/components/CliEngineRow.tsx — one agent CLI's row in Settings >
 * Agent CLIs (W1-B): its status (same words as the Tools board: lib/connections.ts),
 * "Use for chat", "Use for builds", the OPT-IN "Use my own agents & plugins"
 * (with the kiro agent dropdown), a "How to log in" expander with the CLI's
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
import { CLI_ACCOUNT_LABEL_RE, CLI_CAPABILITY_LABEL, CLI_CONFIG_DIR_VAR, CLI_LOGIN_STEPS } from "../../../shared/cli-engines";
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
  /** Absent: no "Add a second account" block. Shown only for CLIs with a config-folder variable. */
  accounts?: CliAccountActions;
}

export function CliEngineRow({ cli: c, path, msg, onPath, onSave, onLogin, accounts }: CliEngineRowProps) {
  const label = CLI_CAPABILITY_LABEL[c.id];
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
        <span className="vs-chip" data-testid={`cli-installed-${c.id}`}>{cliStatusText(c)}</span>
        {c.version && <span className="vs-chip mono">{c.version}</span>}
        <span style={{ flex: 1 }} />
        {onLogin && c.installed && (
          <button type="button" className="vs-btn" data-testid={`cli-signin-${c.id}`} onClick={onLogin}>
            {c.auth === "ok" ? "Sign in again" : "Sign in"}
          </button>
        )}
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
      {msg && <div style={{ marginTop: 4, fontSize: 12, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>{msg.text}</div>}
      {!c.installed && <div style={{ color: "var(--text-dim)", fontSize: 12, marginTop: 6 }}>{c.installHint}</div>}
      <details data-testid={`cli-advanced-${c.id}`} style={{ marginTop: 6, fontSize: 12 }}>
        <summary style={{ cursor: "pointer", color: "var(--text-dim)" }}>Advanced</summary>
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
          In the chat provider picker as <span className="mono">{c.chatProvider}</span> (model: its own default).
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
            can pick in Chat. Studio never sees the password. Keep work and personal content apart: a personal account must not be given work data.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "grid", gap: 2 }}>
              <span style={{ color: "var(--text-dim)" }}>Label</span>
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
          {!labelOk && <div style={{ color: "var(--danger)", marginTop: 4 }}>Label: 1-32 of a-z, 0-9 or -, e.g. personal.</div>}
          {acctMsg && (
            <div data-testid={`cli-account-msg-${c.id}`} style={{ marginTop: 4, color: acctMsg.ok ? "var(--text-dim)" : "var(--danger)", whiteSpace: "pre-wrap" }}>
              {acctMsg.text}
            </div>
          )}
        </details>
      )}
      <details data-testid={`cli-howto-${c.id}`} style={{ marginTop: 6, fontSize: 12 }}>
        <summary style={{ cursor: "pointer" }}>How to log in</summary>
        <ol style={{ margin: "4px 0 0", paddingLeft: 18 }}>
          {steps.map((s) => (
            <li key={s.cmd}>
              <code className="mono">{s.cmd}</code> — {s.note}
            </li>
          ))}
        </ol>
        <div style={{ color: "var(--text-faint)", marginTop: 4 }}>Run these in your own terminal; Vault Studio never asks for or stores a login.</div>
      </details>
      <label htmlFor={`cli-path-input-${c.id}`} style={{ display: "block", fontSize: 12, color: "var(--text-dim)", marginTop: 6 }}>
        Program path (optional). Only needed if Studio cannot find {c.label}.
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
          Save path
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
