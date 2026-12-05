/**
 * web/src/pages/McpSettings.tsx — Settings > MCP (phase 3, item 8).
 *
 * Add / edit / remove / enable / test MCP servers (stdio: command + args +
 * env; streamable HTTP: url + headers), and add a built-in preset (Microsoft
 * 365 / Outlook, Google Drive / Docs / Sheets, your AWS account, GitHub's
 * hosted server, Slack) by filling in
 * its fields. Every env / header VALUE typed here is sent once and stored by
 * the server as a `secret://` ref in its 0600 secrets store; the API only
 * ever returns the NAMES of set values, so after saving a value is shown as
 * "set" and can be replaced or removed, never read back.
 *
 * A server's tools reach an agent only when the agent lists the server in its
 * MCP allow list (agent editor below). S6: enabling a server offers to add it
 * to the default agent (on by default), each row says which agents use it and
 * warns when an enabled server reaches none, and "Import from Kiro / Claude
 * Code" previews then adds (disabled) the servers those tools already have.
 * Claude Code is handed the enabled
 * servers through a temporary config file; the other CLIs use their own MCP
 * configuration for now (stated in the UI).
 *
 * Wave 9: the page opens with a plain three-step guide (pick, test, switch
 * on), the import as a checklist (merge: over S6's dry run, Kiro or Claude
 * Code; added switched off, values go to the secrets store), and the raw form
 * tucked under "Add your own (advanced)". Each server row shows one plain
 * state word.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { McpImportCandidate, McpImportResult, McpImportSource, McpPreset, McpServerPublic, McpTestResult } from "@shared/types";
import { DEFAULT_AGENT_NAME } from "@shared/types";
import { programOf } from "@shared/mcp-known";
import { api, type McpServerInput } from "../api/client";
import { useStore } from "../store";
import { ConfirmDialog, Field } from "../components/ops";
import { ImportList, canImport, filterCandidates, serverStateWord, toneColor, transportLabel } from "../components/McpImportList";

const muted = { color: "var(--text-dim)", fontSize: 13 } as const;
const errText = { color: "var(--danger)", fontSize: 13 } as const;
const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ------------------------------- value rows ------------------------------- */

interface ValueRow {
  key: string;
  value: string;
  /** The key exists on the server (its value is set but never shown). */
  stored: boolean;
  /** A stored (or needed) key the user asked to remove. */
  remove: boolean;
  /** Wave 9: a name the server still needs a value for (not set yet). */
  needed?: boolean;
}

/** Key/value rows for env vars or headers. Values are write-only password fields. */
function ValueRows({ kind, rows, onChange, testId }: { kind: "env" | "header"; rows: ValueRow[]; onChange: (r: ValueRow[]) => void; testId: string }) {
  const base = useId();
  const label = kind === "env" ? "Environment variables (settings the server reads)" : "Headers (sent with every request)";
  const set = (i: number, patch: Partial<ValueRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <fieldset style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "6px 10px", margin: "0 0 8px" }}>
      <legend style={{ fontSize: 12, color: "var(--text-dim)" }}>{label} (values are stored as secrets and never shown again)</legend>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 6, alignItems: "flex-end", opacity: r.remove ? 0.5 : 1 }}>
          <div style={{ flex: 1 }}>
            <Field label="Name" htmlFor={`${base}-k-${i}`}>
              <input
                id={`${base}-k-${i}`}
                className="vs-input mono"
                data-testid={`${testId}-key-${i}`}
                value={r.key}
                readOnly={r.stored || r.needed}
                placeholder={kind === "env" ? "e.g. API_TOKEN" : "e.g. Authorization"}
                onChange={(e) => set(i, { key: e.target.value })}
              />
            </Field>
          </div>
          <div style={{ flex: 1 }}>
            <Field label={r.stored ? "Value (set; type to replace)" : r.needed ? "Value (needed before switching on)" : "Value"} htmlFor={`${base}-v-${i}`}>
              <input
                id={`${base}-v-${i}`}
                type="password"
                autoComplete="new-password"
                className="vs-input mono"
                data-testid={`${testId}-value-${i}`}
                value={r.value}
                placeholder={r.stored ? "•••• set" : ""}
                disabled={r.remove}
                onChange={(e) => set(i, { value: e.target.value })}
              />
            </Field>
          </div>
          <button
            type="button"
            className="vs-btn-danger vs-btn"
            style={{ marginBottom: 8 }}
            aria-label={r.stored || r.needed ? `${r.remove ? "Keep" : "Remove"} ${r.key}` : `Delete row ${i + 1}`}
            onClick={() => (r.stored || r.needed ? set(i, { remove: !r.remove, value: "" }) : onChange(rows.filter((_, j) => j !== i)))}
          >
            {r.stored || r.needed ? (r.remove ? "Keep" : "Remove") : "Delete"}
          </button>
        </div>
      ))}
      <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-add`} onClick={() => onChange([...rows, { key: "", value: "", stored: false, remove: false }])}>
        + Add {kind === "env" ? "variable" : "header"}
      </button>
    </fieldset>
  );
}

/** Rows -> the API's value map: string = set, null = remove, omitted = keep. */
function toValueMap(rows: ValueRow[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const r of rows) {
    const key = r.key.trim();
    if (!key) continue;
    if (r.remove) out[key] = null;
    else if (r.value !== "") out[key] = r.value;
  }
  return out;
}

/* ------------------------------- server form ------------------------------ */

function ServerForm({ editing, onDone, onCancel }: { editing?: McpServerPublic; onDone: () => void; onCancel: () => void }) {
  const ids = { id: useId(), name: useId(), command: useId(), args: useId(), url: useId(), builds: useId() };
  const [transport, setTransport] = useState<"stdio" | "http">(editing?.transport ?? "stdio");
  const [id, setId] = useState(editing?.id ?? "");
  const [name, setName] = useState(editing?.name ?? "");
  const [command, setCommand] = useState(editing?.command ?? "");
  const [args, setArgs] = useState((editing?.args ?? []).join("\n"));
  const [url, setUrl] = useState(editing?.url ?? "");
  const [builds, setBuilds] = useState(editing?.builds ?? false);
  const stored = (keys: string[]): ValueRow[] => keys.map((k) => ({ key: k, value: "", stored: true, remove: false }));
  // Wave 9: values the server still needs (an import, a preset field) get a row ready to fill in.
  const withNeeded = (keys: string[]): ValueRow[] => [
    ...stored(keys),
    ...(editing?.missing ?? []).filter((k) => !keys.includes(k)).map((k) => ({ key: k, value: "", stored: false, remove: false, needed: true })),
  ];
  const [env, setEnv] = useState<ValueRow[]>(editing?.transport === "http" ? stored(editing.envKeys) : withNeeded(editing?.envKeys ?? []));
  const [headers, setHeaders] = useState<ValueRow[]>(editing?.transport === "http" ? withNeeded(editing.headerKeys) : stored(editing?.headerKeys ?? []));
  const [err, setErr] = useState<string | undefined>();

  async function save(e: FormEvent) {
    e.preventDefault();
    // One argument per line, so an argument may contain spaces without any shell quoting.
    const argv = args.split("\n").map((a) => a.trim()).filter(Boolean);
    try {
      if (editing) {
        await api.updateMcpServer(editing.id, {
          name: name.trim(),
          ...(transport === "stdio" ? { command: command.trim(), args: argv, env: toValueMap(env) } : { url: url.trim(), headers: toValueMap(headers) }),
          builds,
        });
      } else {
        const body: McpServerInput = {
          id: id.trim(),
          name: name.trim(),
          transport,
          ...(transport === "stdio" ? { command: command.trim(), args: argv, env: toValueMap(env) } : { url: url.trim(), headers: toValueMap(headers) }),
          builds,
        };
        await api.createMcpServer(body);
      }
      onDone();
    } catch (ex) {
      setErr(errMessage(ex));
    }
  }

  return (
    <form onSubmit={(e) => void save(e)} aria-label={editing ? `Edit ${editing.name}` : "Add MCP server"} data-testid="mcp-form" className="vs-card" style={{ padding: 10, marginBottom: 10 }}>
      <div role="radiogroup" aria-label="How it connects" style={{ display: "flex", gap: 12, marginBottom: 8, fontSize: 13 }}>
        <span style={{ color: "var(--text-dim)" }}>How it connects:</span>
        {(["stdio", "http"] as const).map((t) => (
          <label key={t} style={{ display: "flex", gap: 4, alignItems: "center" }}>
            <input type="radio" name="mcp-transport" value={t} data-testid={`mcp-form-transport-${t}`} checked={transport === t} disabled={Boolean(editing)} onChange={() => setTransport(t)} />
            {transportLabel(t)}
          </label>
        ))}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <Field label="ID (short lowercase name, used in tool names)" htmlFor={ids.id}>
          <input id={ids.id} className="vs-input mono" data-testid="mcp-form-id" placeholder="e.g. my-notes" value={id} readOnly={Boolean(editing)} onChange={(e) => setId(e.target.value)} />
        </Field>
        <Field label="Name" htmlFor={ids.name}>
          <input id={ids.name} className="vs-input" data-testid="mcp-form-name" placeholder="e.g. My notes" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      {transport === "stdio" ? (
        <>
          <Field label="Command that starts the server (a program name or full path)" htmlFor={ids.command}>
            <input id={ids.command} className="vs-input mono" data-testid="mcp-form-command" placeholder="e.g. npx" value={command} onChange={(e) => setCommand(e.target.value)} />
          </Field>
          <Field label="Arguments (one per line)" htmlFor={ids.args}>
            <textarea id={ids.args} className="vs-textarea mono" rows={3} data-testid="mcp-form-args" placeholder={"e.g.\n-y\n@modelcontextprotocol/server-filesystem"} value={args} onChange={(e) => setArgs(e.target.value)} />
          </Field>
          <ValueRows kind="env" rows={env} onChange={setEnv} testId="mcp-form-env" />
        </>
      ) : (
        <>
          <Field label="Server address (an https:// link, or http:// on this machine)" htmlFor={ids.url}>
            <input id={ids.url} className="vs-input mono" data-testid="mcp-form-url" placeholder="e.g. https://example.com/mcp" value={url} onChange={(e) => setUrl(e.target.value)} />
          </Field>
          <ValueRows kind="header" rows={headers} onChange={setHeaders} testId="mcp-form-header" />
        </>
      )}
      <label htmlFor={ids.builds} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13, marginBottom: 8 }}>
        <input id={ids.builds} type="checkbox" checked={builds} onChange={(e) => setBuilds(e.target.checked)} />
        Offer to CI builds (Claude Code build engine only)
      </label>
      {err && <div role="alert" data-testid="mcp-form-error" style={errText}>{err}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="vs-btn" data-testid="mcp-form-save">{editing ? "Save changes" : "Add server"}</button>
        <button type="button" className="vs-btn-ghost vs-btn" onClick={onCancel}>Cancel</button>
      </div>
      {!editing && <p style={{ ...muted, fontSize: 12, marginBottom: 0 }}>New servers start switched off. Test it, then switch it on.</p>}
    </form>
  );
}

/* ------------------------------- preset form ------------------------------ */

function PresetForm({ preset, onDone, onCancel }: { preset: McpPreset; onDone: () => void; onCancel: () => void }) {
  const base = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | undefined>();
  // S6: an http preset (GitHub) asks for header values instead of env.
  const headerKeys = new Set((preset.headers ?? []).map((f) => f.key));
  const fields = [...preset.env, ...(preset.headers ?? [])];
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const filled = Object.entries(values).filter(([, v]) => v.trim() !== "");
      const env = Object.fromEntries(filled.filter(([k]) => !headerKeys.has(k)));
      const headers = Object.fromEntries(filled.filter(([k]) => headerKeys.has(k)));
      await api.createMcpFromPreset(preset.id, preset.transport === "http" ? { headers } : { env });
      onDone();
    } catch (ex) {
      setErr(errMessage(ex));
    }
  }
  return (
    <form onSubmit={(e) => void save(e)} aria-label={`Add ${preset.name}`} data-testid={`mcp-preset-form-${preset.id}`} style={{ marginTop: 8 }}>
      {fields.map((f) => (
        <Field key={f.key} label={`${f.label} — ${f.key}${f.required ? " (required)" : ""}`} htmlFor={`${base}-${f.key}`}>
          <input
            id={`${base}-${f.key}`}
            type="password"
            autoComplete="new-password"
            className="vs-input mono"
            data-testid={`mcp-preset-field-${f.key}`}
            aria-required={f.required}
            placeholder={f.default !== undefined ? `default: ${f.default}` : ""}
            value={values[f.key] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          />
          {f.help && <div style={{ ...muted, fontSize: 12 }}>{f.help}</div>}
        </Field>
      ))}
      {err && <div role="alert" style={errText}>{err}</div>}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="vs-btn" data-testid={`mcp-preset-save-${preset.id}`}>Add (switched off)</button>
        <button type="button" className="vs-btn-ghost vs-btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/**
 * A preset counts as added when a server was created from it, or (a preset that
 * launches a bare program) when a server already launches the same program,
 * e.g. one imported from Kiro under its Kiro name. Stops the same server being
 * added twice.
 */
export function presetAdded(preset: McpPreset, servers: readonly McpServerPublic[] | undefined): boolean {
  if (!servers) return false;
  if (servers.some((s) => s.preset === preset.id)) return true;
  const program = preset.transport === "stdio" ? programOf(preset.command) : undefined;
  // By program, or by the Kiro name (an import keeps it as its id) when a wrapper launches the program.
  return program !== undefined && servers.some((s) => s.id === program || (s.transport === "stdio" && programOf(s.command) === program));
}

/** S6: what a preset runs: its launch line, or the hosted URL an http preset dials. */
export function presetLaunchLine(preset: McpPreset): string {
  return preset.transport === "http" ? (preset.url ?? "") : [preset.command ?? "", ...preset.args].join(" ").trim();
}

export function PresetCard({ preset, added, onAdded }: { preset: McpPreset; added: boolean; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="vs-card" data-testid={`mcp-preset-${preset.id}`} style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <strong>{preset.name}</strong>
        {/* Feature C: a local-pack preset came from the user's out-of-repo file. */}
        {preset.source === "local" && (
          <span className="vs-chip" data-testid={`mcp-preset-local-${preset.id}`}>Local pack</span>
        )}
        {/* A bare-program preset: whether it is on this machine's PATH. */}
        {preset.installed === true && <span className="vs-chip" data-testid={`mcp-preset-installed-${preset.id}`} style={{ color: "var(--ok, var(--text))" }}>Found on this machine</span>}
        {preset.installed === false && <span className="vs-chip" data-testid={`mcp-preset-installed-${preset.id}`} style={{ color: "var(--danger)" }}>Not found on this machine</span>}
        {preset.licence && <span className="vs-chip">licence: {preset.licence}</span>}
        {/* Fix round F1 (n2): the launch line runs exactly this version. */}
        {preset.version !== undefined && <span className="vs-chip" data-testid={`mcp-preset-version-${preset.id}`}>version {preset.version} (pinned)</span>}
        {preset.transport === "http" && <span className="vs-chip" data-testid={`mcp-preset-hosted-${preset.id}`}>hosted (remote)</span>}
        {preset.deprecated && (
          <span className="vs-chip" data-testid={`mcp-preset-deprecated-${preset.id}`} style={{ color: "var(--danger)" }}>deprecated</span>
        )}
        <span className="vs-chip mono">{presetLaunchLine(preset)}</span>
        <div style={{ flex: 1 }} />
        {added ? (
          <span className="vs-chip">added</span>
        ) : (
          <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-preset-add-${preset.id}`} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Close" : "Add"}
          </button>
        )}
      </div>
      <div style={{ ...muted, marginTop: 4 }}>{preset.description}</div>
      {preset.deprecated && (
        <div role="note" style={{ ...errText, fontSize: 12, marginTop: 4 }} data-testid={`mcp-preset-deprecated-note-${preset.id}`}>
          Deprecated: {preset.deprecated}
        </div>
      )}
      {preset.docsUrl && (
        <div style={{ fontSize: 12, marginTop: 4 }}>
          Docs: <a href={preset.docsUrl} target="_blank" rel="noreferrer noopener">{preset.docsText}</a>
        </div>
      )}
      {preset.setupNote && <div style={{ ...muted, fontSize: 12, marginTop: 4 }} data-testid={`mcp-preset-setup-${preset.id}`}>{preset.setupNote}</div>}
      {preset.notes?.map((n) => <div key={n} style={{ ...muted, fontSize: 12 }}>{n}</div>)}
      {open && !added && <PresetForm preset={preset} onCancel={() => setOpen(false)} onDone={() => { setOpen(false); onAdded(); }} />}
    </li>
  );
}

/* ------------------------------- server row ------------------------------- */

/**
 * S6: the "used by" line for a server: which agents list it, or the warning
 * that an enabled server reaches no agent. Undefined when usage is unknown.
 */
export function usageText(s: McpServerPublic): { text: string; warn: boolean } | undefined {
  if (!s.usedBy) return undefined;
  if (s.usedBy.length > 0) return { text: `Used by: ${s.usedBy.join(", ")}`, warn: false };
  return s.enabled
    ? { text: "Switched on but no agent uses it: its tools reach no chat until an agent lists it.", warn: true }
    : { text: "Used by: no agent yet", warn: false };
}

export function ServerRow({ s, onChanged, onEdit }: { s: McpServerPublic; onChanged: () => void; onEdit: () => void }) {
  const enableId = useId();
  const defaultAgentId = useId();
  const [test, setTest] = useState<McpTestResult | "testing" | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wanted, setWanted] = useState<boolean | undefined>();
  // S6: enabling a server no agent uses also offers it to the default agent (on by default).
  const onDefault = Boolean(s.usedBy?.includes(DEFAULT_AGENT_NAME));
  const offerDefault = s.usedBy !== undefined && !s.enabled && !onDefault;
  const [toDefault, setToDefault] = useState(true);

  async function runTest() {
    setTest("testing");
    try {
      setTest(await api.testMcpServer(s.id));
    } catch (e) {
      setTest({ ok: false, error: errMessage(e), durationMs: 0 });
    }
  }
  async function toggle(enabled: boolean) {
    setBusy(true);
    setErr(undefined);
    // Show the user's choice at once; the row re-reads the server's state after.
    setWanted(enabled);
    try {
      await api.enableMcpServer(s.id, enabled, enabled && offerDefault ? toDefault : undefined);
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setBusy(false);
      setWanted(undefined);
      onChanged();
    }
  }
  async function addToDefault() {
    setErr(undefined);
    try {
      await api.setMcpDefaultAgent(s.id, true);
    } catch (e) {
      setErr(errMessage(e));
    }
    onChanged();
  }
  async function remove() {
    setConfirmRemove(false);
    try {
      await api.deleteMcpServer(s.id);
    } catch (e) {
      setErr(errMessage(e));
    }
    onChanged();
  }

  const state = serverStateWord(s, test && test !== "testing" ? test : undefined);
  const usage = usageText(s);
  return (
    <li className="vs-card" data-testid={`mcp-server-${s.id}`} style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <strong>{s.name}</strong>
        <span className="vs-chip mono">{s.id}</span>
        <span className="vs-chip" title="How it connects">{transportLabel(s.transport)}</span>
        {s.source && <span className="vs-chip">from {s.source === "kiro" ? "Kiro" : "Claude Code"}</span>}
        <span className="vs-chip" data-testid={`mcp-status-${s.id}`} style={toneColor[state.tone] ? { color: toneColor[state.tone] } : undefined}>{state.text}</span>
        {s.enabled && s.status.connected && (
          <span className="vs-chip" data-testid={`mcp-tools-${s.id}`}>{s.status.tools.length} tool{s.status.tools.length === 1 ? "" : "s"}</span>
        )}
        <div style={{ flex: 1 }} />
        <label htmlFor={enableId} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input id={enableId} type="checkbox" data-testid={`mcp-enable-${s.id}`} checked={wanted ?? s.enabled} aria-busy={busy} onChange={(e) => void toggle(e.target.checked)} />
          Switched on
        </label>
        {offerDefault && (
          <label htmlFor={defaultAgentId} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
            <input id={defaultAgentId} type="checkbox" data-testid={`mcp-default-agent-${s.id}`} checked={toDefault} onChange={(e) => setToDefault(e.target.checked)} />
            Make available to the default agent
          </label>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-test-${s.id}`} aria-label={`Test ${s.name}`} disabled={test === "testing"} onClick={() => void runTest()}>
          {test === "testing" ? "Testing…" : "Test"}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-edit-${s.id}`} aria-label={`Edit ${s.name}`} onClick={onEdit}>Edit</button>
        <button type="button" className="vs-btn-danger vs-btn" data-testid={`mcp-remove-${s.id}`} aria-label={`Remove ${s.name}`} onClick={() => setConfirmRemove(true)}>Remove</button>
      </div>
      <div className="mono" style={{ ...muted, fontSize: 12, marginTop: 4, wordBreak: "break-all" }}>
        {s.transport === "stdio" ? [s.command, ...s.args].join(" ") : s.url}
      </div>
      {(s.envKeys.length > 0 || s.headerKeys.length > 0) && (
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }} data-testid={`mcp-keys-${s.id}`}>
          {[...s.envKeys, ...s.headerKeys].map((k) => <span key={k} className="vs-chip mono">{k} · set</span>)}
        </div>
      )}
      {s.missing.length > 0 && <div style={{ ...errText, fontSize: 12, marginTop: 4 }}>Press Edit and fill in {s.missing.join(", ")} before switching it on.</div>}
      {usage && (
        <div data-testid={`mcp-used-by-${s.id}`} role={usage.warn ? "alert" : undefined} style={{ ...(usage.warn ? errText : muted), fontSize: 12, marginTop: 4, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>{usage.text}</span>
          {usage.warn && (
            <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-add-default-${s.id}`} onClick={() => void addToDefault()}>
              Make available to the default agent
            </button>
          )}
        </div>
      )}
      {s.deprecated && <div data-testid={`mcp-deprecated-${s.id}`} style={{ ...errText, fontSize: 12, marginTop: 4 }}>Deprecated: {s.deprecated}</div>}
      {s.builds && <div style={{ ...muted, fontSize: 12 }}>Offered to CI builds (Claude Code).</div>}
      {err && <div role="alert" style={errText}>{err}</div>}
      {test && test !== "testing" && (
        <div role="status" data-testid={`mcp-test-result-${s.id}`} style={{ ...(test.ok ? muted : errText), marginTop: 4 }}>
          {test.ok ? `OK in ${(test.durationMs / 1000).toFixed(1)} s — tools: ${test.tools?.map((t) => t.name).join(", ") || "none"}` : `Failed: ${test.error}`}
        </div>
      )}
      <ConfirmDialog
        open={confirmRemove}
        testId={`mcp-remove-confirm-${s.id}`}
        title={`Remove ${s.name}?`}
        confirmLabel="Remove"
        tone="danger"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      >
        The server is stopped, its tools disappear from every agent, and its stored values are deleted.
      </ConfirmDialog>
    </li>
  );
}

/* ------------------------------ import panel ------------------------------ */

const SOURCE_LABEL: Record<McpImportSource, string> = { kiro: "Kiro", claude: "Claude Code" };

/**
 * Wave 9 merge: the checklist rows for an import dry run. A later entry that
 * maps to an id an earlier one already took reads as an error (the dry run
 * lists it as a conflict; only the first is offered); a server that already
 * exists keeps its "Already added" badge instead. A repeated name is listed once.
 */
export function importCandidates(result: McpImportResult): McpImportCandidate[] {
  const reason = new Map(result.conflicts.map((c) => [c.id, c.reason]));
  const ids = new Set<string>();
  const names = new Set<string>();
  const out: McpImportCandidate[] = [];
  for (const c of result.found) {
    const dup = ids.has(c.id);
    ids.add(c.id);
    if (names.has(c.name)) continue;
    names.add(c.name);
    const why = c.error ?? (dup ? (reason.get(c.id) ?? "another entry has the same id") : undefined);
    out.push(why ? { ...c, error: why } : c);
  }
  return out;
}

/**
 * S6 + wave 9 (merged): "Import from Kiro / Claude Code" as a checklist
 * (main's wave 9 UI) over S6's dry run. "Add selected" imports the ticked
 * servers switched off; their values go to this machine's secrets store.
 */
function ImportPanel({ onAdded, onClose }: { onAdded: () => void; onClose: () => void }) {
  const filterId = useId();
  const [source, setSource] = useState<McpImportSource>("kiro");
  const [preview, setPreview] = useState<McpImportResult | undefined>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [done, setDone] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const rescan = useCallback(() => {
    api
      .importMcp(source, { dryRun: true })
      .then((r) => { setPreview(r); setErr(undefined); })
      .catch((e) => setErr(errMessage(e)));
  }, [source]);
  useEffect(rescan, [rescan]);

  const scan = preview && preview.source === source ? importCandidates(preview) : undefined;
  const shown = scan ? filterCandidates(scan, filter) : [];
  const toggle = (name: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  function pick(next: McpImportSource) {
    setSource(next);
    setSelected(new Set());
    setDone(undefined);
  }
  async function add() {
    if (!scan) return;
    setBusy(true);
    setErr(undefined);
    try {
      const ids = scan.filter((c) => selected.has(c.name) && canImport(c)).map((c) => c.id);
      const r = await api.importMcp(source, { dryRun: false, ids });
      const n = r.created?.length ?? 0;
      setDone(n > 0 ? `Added ${n} (switched off). Test each one, then switch it on.` : "Nothing was added.");
      setSelected(new Set());
      onAdded();
      rescan();
    } catch (e) {
      setErr(errMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const label = SOURCE_LABEL[source];

  return (
    <div className="vs-card" data-testid="mcp-import-panel" role="region" aria-label={`Import from ${label}`} style={{ padding: 10, marginBottom: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <strong>Import from</strong>
        {(["kiro", "claude"] as const).map((s) => (
          <button key={s} type="button" className={s === source ? "vs-btn" : "vs-btn-ghost vs-btn"} data-testid={`mcp-import-${s}`} aria-pressed={s === source} disabled={busy} onClick={() => pick(s)}>
            {SOURCE_LABEL[s]}
          </button>
        ))}
      </div>
      <p style={{ ...muted, fontSize: 12, margin: "4px 0 8px" }}>
        These are the MCP servers already set up for {label} on this machine. Tick the ones you want. They are added switched off;
        their values (keys, tokens) are copied into this machine&apos;s secrets store and never shown again. Nothing is started.
      </p>
      {err && <div role="alert" style={errText}>Could not read {label}&apos;s settings: {err}</div>}
      {!scan && !err && <div style={muted}>Looking for {label}&apos;s settings…</div>}
      {scan && scan.length === 0 && <div style={muted} data-testid="mcp-import-empty">No MCP servers found in {label}&apos;s settings. Choose a preset below instead.</div>}
      {scan && scan.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 6 }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <Field label="Find" htmlFor={filterId}>
                <input id={filterId} className="vs-input" data-testid="mcp-import-filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
              </Field>
            </div>
            <button type="button" className="vs-btn-ghost vs-btn" style={{ marginBottom: 8 }} data-testid="mcp-import-select-all" onClick={() => setSelected(new Set(shown.filter(canImport).map((c) => c.name)))}>
              Tick all shown
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" style={{ marginBottom: 8 }} onClick={() => setSelected(new Set())}>Clear</button>
          </div>
          <ImportList servers={shown} selected={selected} onToggle={toggle} showUsage={source === "kiro"} />
          <div style={{ ...muted, fontSize: 12, marginTop: 4 }}>
            {scan.length} found in {preview?.files.length ?? 0} {label} file{preview?.files.length === 1 ? "" : "s"}.
          </div>
        </>
      )}
      {done && <div role="status" data-testid="mcp-import-results" style={{ fontSize: 13, marginTop: 6 }}>{done}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button type="button" className="vs-btn" data-testid="mcp-import-add" disabled={busy || selected.size === 0} onClick={() => void add()}>
          {busy ? "Adding…" : `Add selected (switched off)${selected.size > 0 ? ` · ${selected.size}` : ""}`}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="mcp-import-close" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

/* --------------------------------- section -------------------------------- */

export function McpSection() {
  const [servers, setServers] = useState<McpServerPublic[] | undefined>();
  const [presets, setPresets] = useState<McpPreset[]>([]);
  const [mode, setMode] = useState<{ kind: "add" } | { kind: "edit"; id: string } | undefined>();
  const [importing, setImporting] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const presetsId = useId();
  const load = useCallback(() => {
    api.listMcpServers().then((s) => { setServers(s); setErr(undefined); }).catch((e) => setErr(errMessage(e)));
  }, []);
  useEffect(() => {
    load();
    api.listMcpPresets().then(setPresets).catch(() => setPresets([]));
  }, [load]);
  const editing = mode?.kind === "edit" ? servers?.find((s) => s.id === mode.id) : undefined;
  // Tools board "Import from Kiro": opens Settings here with the import panel already open.
  const settingsFocus = useStore((s) => s.settingsFocus);
  const clearOverlayFocus = useStore((s) => s.clearOverlayFocus);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (settingsFocus !== "mcp-import") return;
    setImporting(true);
    sectionRef.current?.scrollIntoView?.({ block: "start" });
    clearOverlayFocus();
  }, [settingsFocus, clearOverlayFocus]);

  return (
    <section ref={sectionRef} data-testid="mcp-section" aria-labelledby="mcp-heading" style={{ marginTop: 18 }}>
      <h3 id="mcp-heading" style={{ fontSize: 15, marginBottom: 4 }}>MCP servers</h3>
      <p style={{ ...muted, marginTop: 0 }}>MCP servers give your agents extra tools, such as reading mail, searching documents or driving a browser.</p>
      <div className="vs-card" data-testid="mcp-guide" style={{ padding: 10, marginBottom: 10 }}>
        <ol style={{ margin: "0 0 8px", paddingLeft: 20, fontSize: 14, lineHeight: 1.6 }}>
          <li><strong>Pick a server</strong> (import from Kiro or Claude Code, choose a preset, or add your own).</li>
          <li><strong>Test it.</strong> Press Test on its row to check it starts and see its tools.</li>
          <li>
            <strong>Switch it on.</strong> Tick <em>Switched on</em>. Leave <em>Make available to the default agent</em> ticked so the
            default agent ({DEFAULT_AGENT_NAME}) can use it, or add it to another agent&apos;s <em>MCP servers</em> list (agent editor below).
          </li>
        </ol>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="vs-btn" data-testid="mcp-import-open" aria-expanded={importing} onClick={() => setImporting(!importing)}>
            {importing ? "Close Import" : "Import from Kiro / Claude Code"}
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="mcp-preset-jump" onClick={() => document.getElementById(presetsId)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            Choose a preset
          </button>
          {!mode && (
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="mcp-add-open" onClick={() => setMode({ kind: "add" })}>
              Add your own (advanced)
            </button>
          )}
        </div>
      </div>
      {importing && <ImportPanel onAdded={load} onClose={() => setImporting(false)} />}
      {err && <div role="alert" style={errText}>Could not load MCP servers: {err}</div>}
      {mode?.kind === "add" && <ServerForm onCancel={() => setMode(undefined)} onDone={() => { setMode(undefined); load(); }} />}
      {editing && <ServerForm key={editing.id} editing={editing} onCancel={() => setMode(undefined)} onDone={() => { setMode(undefined); load(); }} />}
      <h4 style={{ fontSize: 14, marginBottom: 6 }}>Your servers</h4>
      <ul style={{ listStyle: "none", margin: "4px 0 0", padding: 0 }} aria-label="Configured MCP servers">
        {servers?.map((s) => <ServerRow key={s.id} s={s} onChanged={load} onEdit={() => setMode({ kind: "edit", id: s.id })} />)}
      </ul>
      {servers && servers.length === 0 && <p style={muted}>No MCP servers yet. Start with step 1 above.</p>}
      <p style={{ ...muted, fontSize: 12 }}>
        Values you enter or import (keys, tokens, ids) are stored as secrets on this machine and are never shown again.
      </p>
      <p style={{ ...muted, fontSize: 12 }} data-testid="mcp-cli-note">
        Agent CLIs: Claude Code is given the enabled servers through a temporary config file (in chat only the agent's allowed
        servers; in builds only servers offered to CI builds). Antigravity CLI, Codex CLI and Kiro CLI use their own MCP configuration
        for now.
      </p>
      <h4 id={presetsId} style={{ fontSize: 14, marginBottom: 6 }}>Presets</h4>
      <p style={{ ...muted, marginTop: 0, fontSize: 12 }}>Each preset is added switched off; fill in your own details, test it, then switch it on.</p>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Public presets">
        {presets.map((p) => <PresetCard key={p.id} preset={p} added={presetAdded(p, servers)} onAdded={load} />)}
      </ul>
    </section>
  );
}
