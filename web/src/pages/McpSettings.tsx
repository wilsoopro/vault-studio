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
 *
 * Setup brief item 2 ("Connect an app"): the first view is one import line
 * (scanned on open: "Found N apps already set up in ... Add them here?" Add all
 * of them / Choose which, or "No apps found" with Look again), six app cards with one Connect
 * button each, the added servers with an On/Off switch, and the full preset
 * list ("More apps") under a search box. Connect creates the server from its
 * preset, the server tests it and switches it on only if the test passes
 * (POST /mcp/servers/:id/connect). The launch line, licence, pinned version
 * and docs link sit under each card's Details fold; the three-step guide,
 * the raw form, the secrets note and the agent-CLI note sit under Advanced.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { McpImportCandidate, McpImportResult, McpImportSource, McpPreset, McpPresetField, McpServerPublic, McpTestResult } from "@shared/types";
import { DEFAULT_AGENT_NAME } from "@shared/types";
import { programOf } from "@shared/mcp-known";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";
import { api, type McpServerInput } from "../api/client";
import { useStore } from "../store";
import { ConfirmDialog, Field } from "../components/ops";
import { ImportList, canImport, filterCandidates, serverStateWord, toneColor, transportLabel } from "../components/McpImportList";
import {
  AppCardView,
  CONNECT_APPS,
  ImportLineView,
  SOURCE_LABEL,
  cardState,
  connectFix,
  filterPresets,
  importDoneText,
  presetHelp,
  shortError,
  type CardOp,
  type ConnectApp,
  type ImportFound,
  type ImportScan,
} from "../components/McpConnect";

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
  const label = kind === "env" ? "Environment variables (named settings the program reads)" : "Headers (named values sent with every request)";
  const set = (i: number, patch: Partial<ValueRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <fieldset style={{ border: "1px solid var(--border)", borderRadius: 6, padding: "6px 10px", margin: "0 0 8px" }}>
      <legend style={{ fontSize: 12, color: "var(--text-dim)" }}>{label}. Values are kept in a private file and never shown again.</legend>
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
            {r.stored || r.needed ? (r.remove ? "Keep this value" : "Remove this value") : "Delete this row"}
          </button>
        </div>
      ))}
      <button type="button" className="vs-btn-ghost vs-btn" data-testid={`${testId}-add`} onClick={() => onChange([...rows, { key: "", value: "", stored: false, remove: false }])}>
        Add a {kind === "env" ? "variable" : "header"}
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
    <form onSubmit={(e) => void save(e)} aria-label={editing ? `Edit ${editing.name}` : "Add an app by hand"} data-testid="mcp-form" className="vs-card" style={{ padding: 10, marginBottom: 10 }}>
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
          <Field label="Command that starts the app (a program name, or where the program is)" htmlFor={ids.command}>
            <input id={ids.command} className="vs-input mono" data-testid="mcp-form-command" placeholder="e.g. npx" value={command} onChange={(e) => setCommand(e.target.value)} />
          </Field>
          <Field label="Arguments (the extra words after the command; one per line)" htmlFor={ids.args}>
            <textarea id={ids.args} className="vs-textarea mono" rows={3} data-testid="mcp-form-args" placeholder={"e.g.\n-y\n@modelcontextprotocol/server-filesystem"} value={args} onChange={(e) => setArgs(e.target.value)} />
          </Field>
          <ValueRows kind="env" rows={env} onChange={setEnv} testId="mcp-form-env" />
        </>
      ) : (
        <>
          <Field label="Web address of the app (an https:// link, or http:// on this computer)" htmlFor={ids.url}>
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
        <button type="submit" className="vs-btn" data-testid="mcp-form-save">{editing ? "Save this app" : "Add this app"}</button>
        <button type="button" className="vs-btn-ghost vs-btn" onClick={onCancel}>Cancel</button>
      </div>
      {!editing && <p style={{ ...muted, fontSize: 12, marginBottom: 0 }}>A new app starts switched off. Test it, then switch it on.</p>}
    </form>
  );
}

/* ------------------------------- preset form ------------------------------ */

/**
 * The only values Connect asks for: a new server's required fields (its
 * sign-in or key), or the ones an already-added server is still missing.
 * Optional fields keep their safe defaults (Google starts read-only) and can
 * be changed later with Edit.
 */
/**
 * How the form shows a preset field: masked unless the preset marks it plain
 * (a region, a profile name). An unmarked field is treated as a secret.
 */
export function presetFieldInputType(field: Pick<McpPresetField, "plain">): "text" | "password" {
  return field.plain === true ? "text" : "password";
}

export function fieldsToAsk(preset: McpPreset, server: McpServerPublic | undefined): McpPresetField[] {
  const all = [...preset.env, ...(preset.headers ?? [])];
  return server ? all.filter((f) => server.missing.includes(f.key)) : all.filter((f) => f.required);
}

/** Typed values -> the env / headers body of a preset (an http preset takes headers). */
function presetValues(preset: McpPreset, values: Record<string, string>, addPrefix: boolean): { env?: Record<string, string>; headers?: Record<string, string> } {
  // S6: an http preset (GitHub) asks for header values instead of env.
  const headerFields = new Map((preset.headers ?? []).map((f) => [f.key, f]));
  const filled = Object.entries(values).filter(([, v]) => v.trim() !== "");
  if (preset.transport !== "http") return { env: Object.fromEntries(filled.filter(([k]) => !headerFields.has(k))) };
  const headers = Object.fromEntries(
    filled
      .filter(([k]) => headerFields.has(k))
      .map(([k, v]) => {
        // Creating from a preset adds the prefix (e.g. "Bearer ") on the server; an edit has to add it here.
        const prefix = addPrefix ? headerFields.get(k)?.valuePrefix : undefined;
        return [k, prefix && !v.trimStart().toLowerCase().startsWith(prefix.toLowerCase()) ? `${prefix}${v.trim()}` : v];
      }),
  );
  return { headers };
}

function ConnectForm({ preset, fields, testId, onSubmit, onCancel }: { preset: McpPreset; fields: McpPresetField[]; testId: string; onSubmit: (values: Record<string, string>) => void; onCancel: () => void }) {
  const base = useId();
  const [values, setValues] = useState<Record<string, string>>({});
  const ready = fields.every((f) => (values[f.key] ?? "").trim() !== "");
  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready) onSubmit(values);
  }
  return (
    <form onSubmit={submit} aria-label={`Connect ${preset.name}`} data-testid={`${testId}-form`} style={{ marginTop: 8 }}>
      {fields.map((f) => (
        <Field key={f.key} label={f.label} htmlFor={`${base}-${f.key}`}>
          <input
            id={`${base}-${f.key}`}
            type={presetFieldInputType(f)}
            autoComplete={f.plain === true ? "off" : "new-password"}
            className="vs-input mono"
            data-testid={`mcp-preset-field-${f.key}`}
            aria-required="true"
            value={values[f.key] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
          />
        </Field>
      ))}
      <div style={{ display: "flex", gap: 8 }}>
        <button type="submit" className="vs-btn" data-testid={`${testId}-submit`} disabled={!ready}>Connect</button>
        <button type="button" className="vs-btn-ghost vs-btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/**
 * The server a preset's card acts on: ONLY one created from that preset. Its
 * launch line is the preset's own (vetted, pinned), so Connect may write the
 * typed key into it and start it.
 */
export function presetServer(preset: McpPreset, servers: readonly McpServerPublic[] | undefined): McpServerPublic | undefined {
  return servers?.find((s) => s.preset === preset.id);
}

/**
 * A server that was NOT made from the preset but launches the same bare
 * program, e.g. one imported from Kiro under its Kiro name, or added by hand.
 * Its command line is whatever that tool had, not the one Details shows, so
 * a card never connects it or writes a key into it: the card says "Already
 * added, see Your apps" and the row there is the place to act.
 */
export function presetLookalike(preset: McpPreset, servers: readonly McpServerPublic[] | undefined): McpServerPublic | undefined {
  if (!servers || presetServer(preset, servers)) return undefined;
  const program = preset.transport === "stdio" ? programOf(preset.command) : undefined;
  if (program === undefined) return undefined;
  // By program, or by the Kiro name (an import keeps it as its id) when a wrapper launches the program.
  return servers.find((s) => s.preset === undefined && (s.id === program || (s.transport === "stdio" && programOf(s.command) === program)));
}

/** A preset counts as added when it has its own server or a look-alike. Stops the same server being added twice. */
export function presetAdded(preset: McpPreset, servers: readonly McpServerPublic[] | undefined): boolean {
  return presetServer(preset, servers) !== undefined || presetLookalike(preset, servers) !== undefined;
}

/** The server behind a "Connect an app" card: its own preset's, or one from a preset that also covers the app. */
export function appServer(app: ConnectApp, presets: readonly McpPreset[], servers: readonly McpServerPublic[] | undefined): McpServerPublic | undefined {
  for (const id of [app.presetId, ...(app.also ?? [])]) {
    const preset = presets.find((p) => p.id === id);
    const server = preset && presetServer(preset, servers);
    if (server) return server;
  }
  return undefined;
}

/** Whether a server that only launches the same program stands in for an app card (see presetLookalike). */
export function appLookalike(app: ConnectApp, presets: readonly McpPreset[], servers: readonly McpServerPublic[] | undefined): boolean {
  if (appServer(app, presets, servers)) return false;
  return [app.presetId, ...(app.also ?? [])].some((id) => {
    const preset = presets.find((p) => p.id === id);
    return preset !== undefined && presetLookalike(preset, servers) !== undefined;
  });
}

/** S6: what a preset runs: its launch line, or the hosted URL an http preset dials. */
export function presetLaunchLine(preset: McpPreset): string {
  return preset.transport === "http" ? (preset.url ?? "") : [preset.command ?? "", ...preset.args].join(" ").trim();
}

/**
 * Everything a card keeps out of the first view: the full description, what
 * it runs (launch line or hosted URL), licence, pinned version, docs link,
 * the one-time setup step and the caveats.
 */
export function PresetDetails({ preset, lead }: { preset: McpPreset; lead?: string }) {
  return (
    <>
      {lead && <div style={{ marginTop: 4 }}>{lead}</div>}
      <div style={{ marginTop: 4 }}>{preset.description}</div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}>
        {/* Feature C: a local-pack preset came from the user's out-of-repo file. */}
        {preset.source === "local" && (
          <span className="vs-chip" data-testid={`mcp-preset-local-${preset.id}`}>Local pack</span>
        )}
        {/* A bare-program preset: whether it is on this machine's PATH. */}
        {preset.installed === true && <span className="vs-chip" data-testid={`mcp-preset-installed-${preset.id}`} style={{ color: "var(--ok, var(--text))" }}>Found on this machine</span>}
        {preset.installed === false && <span className="vs-chip" data-testid={`mcp-preset-installed-${preset.id}`}>Not found on this machine</span>}
        {preset.licence && <span className="vs-chip">licence: {preset.licence}</span>}
        {/* Fix round F1 (n2): the launch line runs exactly this version. */}
        {preset.version !== undefined && <span className="vs-chip" data-testid={`mcp-preset-version-${preset.id}`}>version {preset.version} (pinned)</span>}
        {preset.transport === "http" && <span className="vs-chip" data-testid={`mcp-preset-hosted-${preset.id}`}>hosted (remote)</span>}
        {preset.deprecated && (
          <span className="vs-chip" data-testid={`mcp-preset-deprecated-${preset.id}`} style={{ color: "var(--danger)" }}>deprecated</span>
        )}
      </div>
      <div className="mono" style={{ fontSize: 12, marginTop: 4, wordBreak: "break-all" }}>{presetLaunchLine(preset)}</div>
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
    </>
  );
}

/**
 * One connectable card (an app card, or a preset under "More apps"). Connect
 * asks only for the values it must have, creates the server from the preset
 * (switched off), then the server tests it and switches it on only if the
 * test passes. A failure shows one red line and one fix; the server stays off.
 */
export function PresetCard({
  preset,
  server,
  onChanged,
  app,
  initialOp,
  lookalike = false,
  op: sharedOp,
  onOp,
}: {
  preset: McpPreset;
  /** The server this preset already has, if any. */
  server: McpServerPublic | undefined;
  onChanged: () => void;
  /** Set for one of the six app cards: its own name, help line and test id. */
  app?: ConnectApp;
  /** For view tests: start in this state. */
  initialOp?: CardOp;
  /** A server that only launches the same program exists: the card points to Your apps and offers no Connect. */
  lookalike?: boolean;
  /**
   * The page's ONE Connect state for this preset, shared by every card that
   * uses it (the three Google cards). Left out, the card keeps its own.
   */
  op?: CardOp | undefined;
  onOp?: (op: CardOp | undefined) => void;
}) {
  const [ownOp, setOwnOp] = useState<CardOp | undefined>(initialOp);
  const op = onOp ? sharedOp : ownOp;
  const setOp = onOp ?? setOwnOp;
  const testId = app ? `mcp-app-${app.id}` : `mcp-preset-${preset.id}`;
  const fields = fieldsToAsk(preset, server);
  const state = cardState(server, op, true, { card: testId, lookalike });

  async function connect(values: Record<string, string> = {}) {
    // One Connect per preset at a time, and never onto a server the preset did not make.
    if (op?.kind === "testing" || (server && server.preset !== preset.id) || (!server && lookalike)) return;
    setOp({ kind: "testing" });
    try {
      let target = server;
      if (!target) target = await api.createMcpFromPreset(preset.id, presetValues(preset, values, false));
      else if (Object.keys(values).length > 0) target = await api.updateMcpServer(target.id, presetValues(preset, values, true));
      // Tested by the server; switched on (and offered to the default agent) only when the test passes.
      const result = await api.connectMcpServer(target.id, true);
      setOp(result.enabled ? undefined : { kind: "failed", error: result.test.error ?? "the test did not pass", card: testId });
    } catch (e) {
      setOp({ kind: "failed", error: errMessage(e), card: testId });
    } finally {
      onChanged();
    }
  }

  return (
    <AppCardView
      testId={testId}
      name={app?.name ?? preset.name}
      help={app?.help ?? presetHelp(preset)}
      state={state}
      fix={state.kind === "failed" ? connectFix(preset, state.error) : undefined}
      onConnect={() => (fields.length > 0 ? setOp({ kind: "form", card: testId }) : void connect())}
      form={<ConnectForm preset={preset} fields={fields} testId={testId} onSubmit={(v) => void connect(v)} onCancel={() => setOp(undefined)} />}
      details={<PresetDetails preset={preset} lead={app?.detail} />}
    />
  );
}

/** An app with no preset yet: shown, but switched off, so the list never has a silent gap. */
export function ComingSoonCard({ app }: { app: ConnectApp }) {
  return <AppCardView testId={`mcp-app-${app.id}`} name={app.name} help={app.help} state={{ kind: "soon" }} />;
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
    ? { text: "On, but no agent may use it yet, so no chat can reach it.", warn: true }
    : { text: "Used by: no agent yet", warn: false };
}

/** The one fix under a failed switch to On, picked from the error text (a row has no Connect button to press again). */
export function switchOnFix(s: Pick<McpServerPublic, "transport" | "command">, error: string): string {
  return connectFix({ transport: s.transport, ...(s.command ? { command: s.command } : {}) }, error).replace(/then press Connect again\.$/, "then switch it on again.");
}

export function ServerRow({ s, onChanged, onEdit, initialOnFail }: { s: McpServerPublic; onChanged: () => void; onEdit: () => void; /** For view tests: start with this failure shown. */ initialOnFail?: string }) {
  const enableId = useId();
  const defaultAgentId = useId();
  const [test, setTest] = useState<McpTestResult | "testing" | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wanted, setWanted] = useState<boolean | undefined>();
  // Why the last switch to On did not happen (the test failed): one red line with one fix.
  const [onFail, setOnFail] = useState<string | undefined>(initialOnFail);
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
    setOnFail(undefined);
    try {
      if (enabled) {
        // On goes through Connect: the server tests it first and switches it
        // on only if the test passes, so an imported tool never goes live
        // untested. A failure leaves it off and shows one red line and one fix.
        const result = await api.connectMcpServer(s.id, offerDefault ? toDefault : undefined);
        if (!result.enabled) setOnFail(result.test.error ?? "the test did not pass");
      } else {
        // Off stays direct: nothing to test.
        await api.enableMcpServer(s.id, false);
      }
    } catch (e) {
      if (enabled) setOnFail(errMessage(e));
      else setErr(errMessage(e));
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
  const on = wanted ?? s.enabled;
  return (
    <li className="vs-card" data-testid={`mcp-server-${s.id}`} style={{ padding: 10, marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <strong style={{ minWidth: 0, overflowWrap: "anywhere" }}>{s.name}</strong>
        <span className="vs-chip" data-testid={`mcp-status-${s.id}`} style={{ whiteSpace: "normal", overflowWrap: "anywhere", ...(toneColor[state.tone] ? { color: toneColor[state.tone] } : {}) }}>{state.text}</span>
        {s.enabled && s.status.connected && (
          <span className="vs-chip" data-testid={`mcp-tools-${s.id}`}>{s.status.tools.length} tool{s.status.tools.length === 1 ? "" : "s"}</span>
        )}
        <div style={{ flex: 1 }} />
        {/* The whole "exclude" control: one On/Off switch per server. */}
        <label htmlFor={enableId} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
          <input id={enableId} type="checkbox" role="switch" data-testid={`mcp-enable-${s.id}`} aria-label={`${s.name} on or off`} checked={on} aria-checked={on} aria-busy={busy} onChange={(e) => void toggle(e.target.checked)} />
          {on ? "On" : "Off"}
        </label>
      </div>
      {s.missing.length > 0 && <div style={{ ...errText, fontSize: 12, marginTop: 4 }}>Open Details, press Edit this app and fill in {s.missing.join(", ")} before switching it on.</div>}
      {usage?.warn && (
        <div data-testid={`mcp-used-by-${s.id}`} role="alert" style={{ ...errText, fontSize: 12, marginTop: 4, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span>{usage.text}</span>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-add-default-${s.id}`} onClick={() => void addToDefault()}>
            Let the default agent use it
          </button>
        </div>
      )}
      {s.deprecated && <div data-testid={`mcp-deprecated-${s.id}`} style={{ ...errText, fontSize: 12, marginTop: 4 }}>Deprecated: {s.deprecated}</div>}
      {err && <div role="alert" style={errText}>{err}</div>}
      {onFail && (
        <>
          <div role="alert" data-testid={`mcp-on-error-${s.id}`} style={{ ...errText, marginTop: 4, overflowWrap: "anywhere" }}>Could not switch on: {shortError(onFail)}</div>
          <div data-testid={`mcp-on-fix-${s.id}`} style={muted}>{switchOnFix(s, onFail)}</div>
        </>
      )}
      <details data-testid={`mcp-details-${s.id}`} style={{ ...muted, marginTop: 4 }}>
        <summary>Details</summary>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
          <span className="vs-chip mono">{s.id}</span>
          <span className="vs-chip" title="How it connects">{transportLabel(s.transport)}</span>
          {s.source && <span className="vs-chip">from {s.source === "kiro" ? "Kiro" : "Claude Code"}</span>}
          {offerDefault && (
            <label htmlFor={defaultAgentId} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
              <input id={defaultAgentId} type="checkbox" data-testid={`mcp-default-agent-${s.id}`} checked={toDefault} onChange={(e) => setToDefault(e.target.checked)} />
              Let the default agent use it
            </label>
          )}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-test-${s.id}`} aria-label={`Test ${s.name}`} disabled={test === "testing"} onClick={() => void runTest()}>
            {test === "testing" ? "Testing…" : "Test this app"}
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid={`mcp-edit-${s.id}`} aria-label={`Edit ${s.name}`} onClick={onEdit}>Edit this app</button>
          <button type="button" className="vs-btn-danger vs-btn" data-testid={`mcp-remove-${s.id}`} aria-label={`Remove ${s.name}`} onClick={() => setConfirmRemove(true)}>Remove this app</button>
        </div>
        <div className="mono" style={{ fontSize: 12, marginTop: 4, wordBreak: "break-all" }}>
          {s.transport === "stdio" ? [s.command, ...s.args].join(" ") : s.url}
        </div>
        {(s.envKeys.length > 0 || s.headerKeys.length > 0) && (
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }} data-testid={`mcp-keys-${s.id}`}>
            {[...s.envKeys, ...s.headerKeys].map((k) => <span key={k} className="vs-chip mono">{k} · set</span>)}
          </div>
        )}
        {usage && !usage.warn && <div data-testid={`mcp-used-by-${s.id}`} style={{ fontSize: 12, marginTop: 4 }}>{usage.text}</div>}
        {s.builds && <div style={{ fontSize: 12 }}>Offered to CI builds (Claude Code).</div>}
        {test && test !== "testing" && (
          <div role="status" data-testid={`mcp-test-result-${s.id}`} style={{ ...(test.ok ? muted : errText), marginTop: 4 }}>
            {test.ok ? `✓ Working, in ${(test.durationMs / 1000).toFixed(1)} s. Its tools: ${test.tools?.map((t) => t.name).join(", ") || "none"}` : `Not working: ${test.error}`}
          </div>
        )}
      </details>
      <ConfirmDialog
        open={confirmRemove}
        testId={`mcp-remove-confirm-${s.id}`}
        title={`Remove ${s.name}?`}
        confirmLabel="Remove this app"
        tone="danger"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmRemove(false)}
      >
        The app is stopped, its tools disappear from every agent, and its saved sign-in details are deleted.
      </ConfirmDialog>
    </li>
  );
}

/* ------------------------------ import panel ------------------------------ */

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
export function ImportPanel({ onAdded, onClose, initialSource = "kiro" }: { onAdded: () => void; onClose: () => void; initialSource?: McpImportSource }) {
  const filterId = useId();
  const [source, setSource] = useState<McpImportSource>(initialSource);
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
      setDone(n > 0 ? `✓ Added ${n}, switched off. Test each one under Your apps before you switch it on.` : "Nothing was added.");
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
        <strong>Show apps from</strong>
        {(["kiro", "claude"] as const).map((s) => (
          <button key={s} type="button" className={s === source ? "vs-btn" : "vs-btn-ghost vs-btn"} data-testid={`mcp-import-${s}`} aria-pressed={s === source} disabled={busy} onClick={() => pick(s)}>
            {SOURCE_LABEL[s]}
          </button>
        ))}
      </div>
      <p style={{ ...muted, fontSize: 12, margin: "4px 0 8px" }}>
        These apps are already set up for {label} on this computer. Tick the ones you want. They are added switched off.
        Their sign-in details are copied to a private file on this computer and never shown again. Nothing is started.
      </p>
      {err && <div role="alert" style={errText}>Could not read {label}&apos;s settings: {err}</div>}
      {!scan && !err && <div role="status" style={muted}>Looking for {label}&apos;s settings…</div>}
      {scan && scan.length === 0 && <div style={muted} data-testid="mcp-import-empty">No apps found in {label}&apos;s settings. Connect an app below instead.</div>}
      {scan && scan.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap", marginBottom: 6 }}>
            <div style={{ flex: 1, minWidth: 180 }}>
              <Field label="Search this list" htmlFor={filterId}>
                <input id={filterId} className="vs-input" data-testid="mcp-import-filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
              </Field>
            </div>
            <button type="button" className="vs-btn-ghost vs-btn" style={{ marginBottom: 8 }} data-testid="mcp-import-select-all" onClick={() => setSelected(new Set(shown.filter(canImport).map((c) => c.name)))}>
              Tick all shown
            </button>
            <button type="button" className="vs-btn-ghost vs-btn" style={{ marginBottom: 8 }} onClick={() => setSelected(new Set())}>Untick all</button>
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
          {busy ? "Adding…" : `Add the ticked apps (switched off)${selected.size > 0 ? ` · ${selected.size}` : ""}`}
        </button>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="mcp-import-close" onClick={onClose}>Close this list</button>
      </div>
    </div>
  );
}

/* --------------------------------- section -------------------------------- */

/**
 * Everything the first view leaves out: the three steps by hand, the raw
 * "add your own" form, where typed values are kept, and how agent CLIs get
 * the servers. Closed until asked for.
 */
function AdvancedFold({ adding, onAdd, onDone, onCancel }: { adding: boolean; onAdd: () => void; onDone: () => void; onCancel: () => void }) {
  return (
    <details data-testid="mcp-advanced" style={{ marginTop: 10 }}>
      <summary style={{ fontSize: 14, cursor: "pointer" }}>Add an app by hand</summary>
      <p style={{ ...muted, fontSize: 12, margin: "8px 0 0" }}>
        For an app that is not in the lists above. An app here is an MCP server: a small program or web address that gives your AI extra tools.
      </p>
      <div className="vs-card" data-testid="mcp-guide" style={{ padding: 10, margin: "8px 0 10px" }}>
        <ol style={{ margin: 0, paddingLeft: 20, fontSize: 14, lineHeight: 1.6 }}>
          <li><strong>Pick an app</strong> (one found in Kiro or Claude Code, one of the cards above, or your own below).</li>
          <li><strong>Test it.</strong> Open Details on its row and press Test this app to check it starts and see its tools. Connect does this for you.</li>
          <li>
            <strong>Switch it on.</strong> Turn its switch <em>On</em>. Under Details, leave <em>Let the default agent use it</em> ticked so the
            default agent ({DEFAULT_AGENT_NAME}) can use it, or tick it for another agent under <em>Which connected apps may it use?</em> ({SP.agents}).
          </li>
        </ol>
      </div>
      {adding ? (
        <ServerForm onCancel={onCancel} onDone={onDone} />
      ) : (
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="mcp-add-open" onClick={onAdd}>Add my own app</button>
      )}
      <p style={{ ...muted, fontSize: 12 }}>
        Sign-in details you enter or import (keys, tokens, IDs) are kept in a private file on this computer and are never shown again.
      </p>
      <p style={{ ...muted, fontSize: 12 }} data-testid="mcp-cli-note">
        Agent CLIs (AI programs such as Claude Code): Claude Code is given the apps that are switched on through a temporary settings file (in chat
        only the apps its agent may use; in builds only apps offered to CI builds). Antigravity CLI, Codex CLI and Kiro CLI use their own app
        settings for now.
      </p>
    </details>
  );
}

const IMPORT_SOURCES: readonly McpImportSource[] = ["kiro", "claude"];

/** One tool's dry run as the import line counts it: what can still be added, and everything it found. */
export function importFound(result: McpImportResult): ImportFound {
  const rows = importCandidates(result);
  return { source: result.source, fresh: rows.filter(canImport).length, total: rows.length };
}

/**
 * What "Yes" will add, per tool: every id that can be imported, with an id
 * found in two tools (the same server set up in Kiro and in Claude Code)
 * kept only for the first tool that has it. The second copy could never be
 * added (the id is taken by then), so it is neither counted nor sent.
 */
export function importPlan(results: readonly McpImportResult[]): { source: McpImportSource; ids: string[]; total: number }[] {
  const taken = new Set<string>();
  return results.map((result) => {
    const rows = importCandidates(result);
    const ids = rows.filter(canImport).map((c) => c.id).filter((id) => !taken.has(id));
    for (const id of ids) taken.add(id);
    return { source: result.source, ids, total: rows.length };
  });
}

/** The import line's counts for several tools' dry runs, with no id counted twice (see importPlan). */
export function importFoundAll(results: readonly McpImportResult[]): ImportFound[] {
  return importPlan(results).map((p) => ({ source: p.source, fresh: p.ids.length, total: p.total }));
}

/**
 * Run the plan one tool after the other. A tool whose import fails stops the
 * run, but what earlier tools added is still reported, with the reason.
 */
export async function runImportPlan(
  plan: readonly { source: McpImportSource; ids: string[] }[],
  importIds: (source: McpImportSource, ids: string[]) => Promise<number>,
): Promise<{ added: number; failure?: string }> {
  let added = 0;
  for (const step of plan) {
    if (step.ids.length === 0) continue;
    try {
      added += await importIds(step.source, step.ids);
    } catch (e) {
      return { added, failure: errMessage(e) };
    }
  }
  return { added };
}

/**
 * `active`: the section is on screen (Settings shows one section at a time
 * and keeps the others mounted). Nothing is read until it is first shown:
 * the two import scans, the preset list and the server list all wait.
 */
export function McpSection({ active = true, onChanged }: { active?: boolean; /** A server was connected, switched, added or removed (Settings re-reads its ticks). */ onChanged?: () => void } = {}) {
  const [servers, setServers] = useState<McpServerPublic[] | undefined>();
  // Undefined until the list arrives, so the cards never flash "Coming soon" while loading.
  const [presets, setPresets] = useState<McpPreset[] | undefined>();
  const [mode, setMode] = useState<{ kind: "add" } | { kind: "edit"; id: string } | undefined>();
  const [importing, setImporting] = useState(false);
  const [pickSource, setPickSource] = useState<McpImportSource>("kiro");
  const [err, setErr] = useState<string | undefined>();
  const [query, setQuery] = useState("");
  const [scan, setScan] = useState<ImportScan>({ kind: "loading" });
  const [importBusy, setImportBusy] = useState(false);
  const [importDone, setImportDone] = useState<string | undefined>();
  const scanned = useRef<McpImportResult[]>([]);
  const presetsId = useId();
  const searchId = useId();
  const read = useCallback(() => {
    api.listMcpServers().then((s) => { setServers(s); setErr(undefined); }).catch((e) => setErr(errMessage(e)));
  }, []);
  // After a change made here: read the list again and tell the host.
  const changed = useRef(onChanged);
  useEffect(() => {
    changed.current = onChanged;
  });
  const load = useCallback(() => {
    read();
    changed.current?.();
  }, [read]);
  // The scan on open: a dry run of both tools' settings. Nothing is added and nothing is started.
  const rescan = useCallback(() => {
    setScan({ kind: "loading" });
    Promise.all(IMPORT_SOURCES.map((s) => api.importMcp(s, { dryRun: true })))
      .then((results) => {
        scanned.current = results;
        setScan({ kind: "done", found: importFoundAll(results) });
      })
      .catch((e) => setScan({ kind: "error", message: errMessage(e) }));
  }, []);
  // Read once, when the section is first shown (never while it is only mounted behind another section).
  const [started, setStarted] = useState(active);
  useEffect(() => {
    if (active) setStarted(true);
  }, [active]);
  useEffect(() => {
    if (!started) return;
    read();
    rescan();
    api.listMcpPresets().then(setPresets).catch(() => setPresets([]));
  }, [started, read, rescan]);
  // One Connect state per preset id, shared by the cards that use the same preset.
  const [ops, setOps] = useState<Record<string, CardOp | undefined>>({});
  const opProps = (presetId: string) => ({ op: ops[presetId], onOp: (op: CardOp | undefined) => setOps((cur) => ({ ...cur, [presetId]: op })) });

  /** "Yes": add every server the scan found. Like every import they are added switched off. */
  async function addAllFound() {
    setImportBusy(true);
    const r = await runImportPlan(importPlan(scanned.current), async (source, ids) => (await api.importMcp(source, { dryRun: false, ids })).created?.length ?? 0);
    // A failure part-way still says what was added before it.
    setImportDone(importDoneText(r.added, r.failure));
    rescan();
    setImportBusy(false);
    load();
  }
  /** "Pick": the checklist, opened on the first tool that has something new. */
  function openChecklist() {
    const first = scan.kind === "done" ? (scan.found.find((f) => f.fresh > 0) ?? scan.found.find((f) => f.total > 0)) : undefined;
    setPickSource(first?.source ?? "kiro");
    setImporting(true);
  }
  const shown = filterPresets(presets ?? [], query);
  const editing = mode?.kind === "edit" ? servers?.find((s) => s.id === mode.id) : undefined;
  // Tools board "Import from Kiro": opens Settings here with the import panel already open.
  const settingsFocus = useStore((s) => s.settingsFocus);
  const clearOverlayFocus = useStore((s) => s.clearOverlayFocus);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (settingsFocus !== "mcp-import" && settingsFocus !== "apps") return;
    // "apps" only lands here; the import panel opens for "mcp-import" alone.
    if (settingsFocus === "mcp-import") setImporting(true);
    sectionRef.current?.scrollIntoView?.({ block: "start" });
    clearOverlayFocus();
  }, [settingsFocus, clearOverlayFocus]);

  return (
    <section ref={sectionRef} data-testid="mcp-section" aria-labelledby="mcp-heading" style={{ marginTop: 18 }}>
      <h3 id="mcp-heading" style={{ fontSize: 15, marginBottom: 4 }}>Connect an app</h3>
      <p style={{ ...muted, marginTop: 0 }}>Apps give your assistant extra tools, such as mail and files.</p>
      <ImportLineView scan={scan} busy={importBusy} done={importDone} onYes={() => void addAllFound()} onPick={openChecklist} onRescan={rescan} />
      {importing && <ImportPanel key={pickSource} initialSource={pickSource} onAdded={() => { load(); rescan(); }} onClose={() => setImporting(false)} />}
      {err && <div role="alert" style={errText}>Could not load your apps: {err}</div>}
      {!presets && <p role="status" style={muted} data-testid="mcp-apps-loading">Loading apps…</p>}
      {presets && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="Apps you can connect" data-testid="mcp-apps">
          {CONNECT_APPS.map((app) => {
            const own = presets.find((p) => p.id === app.presetId);
            if (!own) return <ComingSoonCard key={app.id} app={app} />;
            const server = appServer(app, presets, servers);
            // A server made from another preset that covers this app (Drive) keeps that preset's fields.
            const preset = presets.find((p) => p.id === server?.preset) ?? own;
            return <PresetCard key={app.id} app={app} preset={preset} server={server} lookalike={appLookalike(app, presets, servers)} onChanged={load} {...opProps(preset.id)} />;
          })}
        </ul>
      )}
      <h4 style={{ fontSize: 14, marginBottom: 6 }}>Your apps</h4>
      {editing && <ServerForm key={editing.id} editing={editing} onCancel={() => setMode(undefined)} onDone={() => { setMode(undefined); load(); }} />}
      <ul style={{ listStyle: "none", margin: "4px 0 0", padding: 0 }} aria-label="Your apps">
        {servers?.map((s) => <ServerRow key={s.id} s={s} onChanged={load} onEdit={() => setMode({ kind: "edit", id: s.id })} />)}
      </ul>
      {!servers && !err && <p role="status" style={muted}>Loading your apps…</p>}
      {servers && servers.length === 0 && <p style={muted} data-testid="mcp-servers-empty">No apps connected yet. Press Connect on one above.</p>}
      <h4 id={presetsId} style={{ fontSize: 14, marginBottom: 6 }}>More apps</h4>
      <Field label="Search apps" htmlFor={searchId}>
        <input id={searchId} type="search" className="vs-input" data-testid="mcp-preset-search" placeholder="Name or what it does" value={query} onChange={(e) => setQuery(e.target.value)} />
      </Field>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }} aria-label="More apps">
        {shown.map((p) => <PresetCard key={p.id} preset={p} server={presetServer(p, servers)} lookalike={presetLookalike(p, servers) !== undefined} onChanged={load} {...opProps(p.id)} />)}
      </ul>
      {presets && shown.length === 0 && (
        <p role="status" style={muted} data-testid="mcp-preset-none">{query.trim() ? "No apps match." : "No more apps to show."}</p>
      )}
      <AdvancedFold adding={mode?.kind === "add"} onAdd={() => setMode({ kind: "add" })} onDone={() => { setMode(undefined); load(); }} onCancel={() => setMode(undefined)} />
    </section>
  );
}
