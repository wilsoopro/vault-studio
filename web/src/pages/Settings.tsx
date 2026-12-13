/**
 * web/src/pages/Settings.tsx — Settings overlay.
 *
 * Layout (2026-12-12): four real tabs (Tools & connections, Workspace,
 * Assistant, Look & devices). Each shows one Basics section at a time, picked
 * in the left list (a tick marks a finished section), and a closed Advanced
 * fold. Hidden tabs and sections stay mounted, so no form loses its edits.
 * One sticky Save at the bottom sends the main form (ProvidersEditor: AI
 * defaults, safety level, provider cards, prices). The rules are in
 * ../lib/settings-layout.ts, the frame in ../components/SettingsChrome.tsx.
 *
 * Providers & defaults are fully EDITABLE here (ProvidersEditor): per-provider
 * connection fields, a 'Test connection' button, the default provider/model, and
 * the default approval mode. Saves persist to $VAULT_STUDIO_HOME/config.json
 * (API keys to a separate 0600 secret file, never echoed back) and apply without
 * a restart. The agent editor creates/edits/duplicates agents, and the plugin
 * panel host renders the example panel from the plugin API. Phase 3 item 8
 * adds the MCP section (./McpSettings.tsx) and each agent's MCP allow list.
 * qr-pair adds "Log in my phone" (../components/PhonePair.tsx). Wave 1 adds
 * Home (../components/HomeSettingsSection.tsx): greeting name, timezone,
 * notes vault, intro automations and restoring the view intros. S2 adds
 * Folders (../components/FoldersSection.tsx): the workspace roots edited
 * live with a folder picker, and the Command Centre's sync repos. Import my
 * skills adds Skills (../components/SkillsSection.tsx): accepted skills with
 * enable/delete, and importing the user's own skill folders after a review.
 * Edition 3 (B) adds JARVIS (../components/JarvisSettingsSection.tsx): the
 * orb, hotkey and voice switches (per browser) and Import actions.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { AgentSpec, CliId, CliStatus, ModelPrice } from "@shared/types";
import { CLI_CONFIG_DIR_VAR } from "@shared/cli-engines";
import { SETTINGS_LEAVE_QUESTION, useStore } from "../store";
import { useModalFocus } from "../lib/modalFocus";
import { api, type CliSaveBody } from "../api/client";
import { CliEngineRow } from "../components/CliEngineRow";
import { ShellIsolationNote } from "../components/cards";
import { McpSection } from "./McpSettings";
import { ThemePicker } from "../components/ThemePicker";
import { PhonePairSection } from "../components/PhonePairSection";
import { UpdateSection } from "../components/UpdateSection";
import { HomeSettingsSection } from "../components/HomeSettingsSection";
import { FoldersSection } from "../components/FoldersSection";
import { SkillsSection } from "../components/SkillsSection";
import { DataPrivacySection, RetentionSection } from "../components/DataSettingsSection";
import { JarvisSettingsSection } from "../components/JarvisSettingsSection";
import { SlackerSettingsSection } from "../components/SlackerSettingsSection";
import { ConfirmDialog } from "../components/ops";
import { ToolsBoard } from "../components/ToolsBoard";
import { BedrockSignInCard } from "../components/BedrockSignInCard";
import { fillAwsProfiles, mainFormFromConfig, mergeMainForm, type MainFormValues } from "../lib/main-form";
import { createSaveRegistry } from "../lib/settings-save";
import { SettingsSaveContext, useSettingsSave } from "../components/useSettingsSave";
import { AgentSafetyView, SafetyLevelView, SafetyYoloView } from "../components/SafetyLevel";
import { CliSignInRows } from "../components/CliSignInRows";
import { useSettingsFocus } from "../components/useSettingsFocus";
import { checkClis, onCliStatus, publishCliRow } from "../lib/cli-status";
import { makeCliDefault, orderedClis } from "../lib/setup-wizard";
import type { ToolTarget } from "../lib/tool-board";
import { modelLookFailed, modelLookText, type ModelLookState } from "../lib/settings-words";
import {
  SETTINGS_TABS,
  SAVED_NOTE_MS,
  firstSection,
  focusPlace,
  mainFormDirty,
  sectionsDone,
  toolTargetPlace,
  type SaveBarState,
  type SettingsPlace,
  type SettingsSectionId,
  type SettingsTabId,
} from "../lib/settings-layout";
import { SettingsRailView, SettingsSaveBarView, SettingsSectionPanel, SettingsTabPanel } from "../components/SettingsChrome";
import { useSetupFacts } from "../components/useSetupFacts";
import { useToolFacts } from "../lib/tool-facts";
import { DEMO_AI_HELP, DEMO_AI_NAME, demoAiName, demoModelFieldLabel, isDemoAi, providerTypeWord } from "../lib/demo-ai";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";
import { AppsChoiceView, ToolsChoiceView, type AppChoice } from "../components/AgentAccess";
import { ALL_APPS, appsModeOf, appsTextFor, idsText, parseIds, storedApps, storedTools, toolsModeOf, toolsTextFor, type AppsMode, type ToolsMode } from "../lib/agent-access";

/** The one help line under a field (12 words at most; settings-words.test.ts checks every `data-help` line). */
const helpLine = { fontSize: 12, color: "var(--text-faint)", marginTop: 2 } as const;

function emptyAgent(): AgentSpec {
  // No `tools` list: a new agent starts on "All tools" (an empty list would mean none).
  return { name: "", description: "", systemPrompt: "", mcpServers: [], approvalMode: "ask" };
}

/** The tools part of the form key: "All tools" and an empty list both show no text, and are not the same. */
function toolsKey(mode: ToolsMode, text: string): string {
  return mode === "all" ? "(all tools)" : text;
}

/** The agent form's values as one comparable string (the editable fields only). */
export function agentFormKey(a: AgentSpec, toolsText: string, mcpText: string): string {
  return JSON.stringify([a.name, a.description, a.systemPrompt, a.approvalMode, toolsText, mcpText]);
}

export function AgentEditor() {
  const agents = useStore((s) => s.agents);
  const saveAgent = useStore((s) => s.saveAgent);
  const deleteAgent = useStore((s) => s.deleteAgent);
  const [draft, setDraft] = useState<AgentSpec>(emptyAgent());
  // Each list is a choice plus the ids as typed (lib/agent-access.ts); the
  // text is what the "Type the names instead" box shows.
  const [toolsMode, setToolsMode] = useState<ToolsMode>("all");
  const [toolsText, setToolsText] = useState("");
  // Item 8: the agent's MCP allow list (server ids), enforced by the server.
  const [mcpMode, setMcpMode] = useState<AppsMode>("none");
  const [mcpText, setMcpText] = useState("");
  // The user's connected apps, by name, for the tick list (undefined until read).
  const [apps, setApps] = useState<AppChoice[] | undefined>();
  useEffect(() => {
    api.listMcpServers().then(
      (servers) => setApps(servers.map((s) => ({ id: s.id, name: s.name }))),
      // The list is a convenience: the typed box still works without it.
      () => setApps([]),
    );
  }, []);
  const [err, setErr] = useState<string | undefined>();
  // The line after "Save a copy" or a delete, so neither ends in silence.
  const [done, setDone] = useState<string | undefined>();
  // Deleting an agent cannot be undone: it asks once.
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The composer's agent menu "Manage agents..." opens Settings here.
  const sectionRef = useRef<HTMLElement>(null);
  useSettingsFocus("agents", sectionRef);

  // What the form showed when it was last loaded or saved: "unsaved" is measured from here.
  const [stored, setStored] = useState(() => agentFormKey(emptyAgent(), toolsKey("all", ""), ""));

  function load(a: AgentSpec) {
    const mode = toolsModeOf(a.tools);
    const tools = idsText(a.tools ?? []);
    const mcp = idsText(a.mcpServers ?? []);
    setDraft({ ...a });
    setToolsMode(mode);
    setToolsText(tools);
    setMcpMode(appsModeOf(a.mcpServers));
    setMcpText(mcp);
    setErr(undefined);
    setDone(undefined);
    setStored(agentFormKey(a, toolsKey(mode, tools), mcp));
  }

  function pickToolsMode(mode: ToolsMode): void {
    setToolsMode(mode);
    setToolsText(toolsTextFor(mode, toolsText));
  }
  /** A tick or a typed name: the list is now the user's own choice. */
  function changeToolsText(text: string): void {
    setToolsText(text);
    setToolsMode("choose");
  }
  function pickMcpMode(mode: AppsMode): void {
    setMcpMode(mode);
    setMcpText(appsTextFor(mode, mcpText));
  }
  function changeMcpText(text: string): void {
    setMcpText(text);
    setMcpMode(parseIds(text).includes(ALL_APPS) ? "all" : "choose");
  }

  /** Delete the agent in the form (after the confirm), then show an empty form. */
  async function remove(): Promise<void> {
    const name = draft.name;
    setConfirmDelete(false);
    try {
      await deleteAgent(name);
      load(emptyAgent());
      setDone(`Deleted ${name}.`);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  /** Save the form. Answers undefined when saved, else the reason (also shown under the form). */
  async function save(duplicate = false): Promise<string | undefined> {
    try {
      // "All tools" is stored as no `tools` list at all; an empty list would mean no tools.
      const tools = storedTools(toolsMode, toolsText);
      const mcpServers = storedApps(mcpMode, mcpText);
      const { tools: _was, ...rest } = draft;
      const spec: AgentSpec = { ...rest, name: duplicate ? `${draft.name}-copy` : draft.name, ...(tools ? { tools } : {}), mcpServers };
      if (!spec.name) {
        setErr("Give the agent a name first.");
        return "Agents: give the agent a name first.";
      }
      await saveAgent(spec);
      setErr(undefined);
      setDone(duplicate ? `Saved a copy named ${spec.name}.` : undefined);
      if (duplicate) setDraft(spec);
      // The form now matches what is stored.
      setStored(agentFormKey(duplicate ? spec : draft, toolsKey(toolsMode, toolsText), mcpText));
      return undefined;
    } catch (e) {
      setErr((e as Error).message);
      return `Agents: ${(e as Error).message}`;
    }
  }

  // Inside Settings the sticky Save sends this form too (and the leave guard
  // sees its edits); on the Connections page it keeps its own Save button.
  const dirty = agentFormKey(draft, toolsKey(toolsMode, toolsText), mcpText) !== stored;
  // Only an agent that exists can be deleted (a new, unsaved name has nothing to delete).
  const saved = draft.name !== "" && agents.some((a) => a.name === draft.name);
  const hosted = useSettingsSave("agents", dirty, async () => {
    const problem = await save(false);
    if (problem) throw new Error(problem);
  });

  return (
    <section data-testid="agent-editor" style={{ marginTop: 18 }} ref={sectionRef}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Agents</h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>An agent is a saved helper with its own instructions and tools.</p>
      <div style={{ display: "flex", gap: 16 }}>
        <div style={{ width: 180, flexShrink: 0 }}>
          <div style={{ fontSize: 12, color: "var(--text-dim)", marginBottom: 4 }}>Your agents</div>
          <div data-help style={helpLine}>Press a name to change that agent.</div>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {agents.map((a) => (
              <li key={a.name} style={{ marginBottom: 4 }}>
                <button type="button" className="vs-link" data-testid={`agent-load-${a.name}`} onClick={() => load(a)}>{a.name}</button>
              </li>
            ))}
          </ul>
          <button type="button" className="vs-btn-ghost vs-btn" style={{ marginTop: 8 }} data-testid="agent-new" onClick={() => load(emptyAgent())}>New agent</button>
        </div>
        <div style={{ flex: 1 }}>
          <label htmlFor="agent-name-input" style={{ fontSize: 12, color: "var(--text-dim)" }}>Agent name</label>
          <input id="agent-name-input" className="vs-input" data-testid="agent-name" placeholder="e.g. researcher" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <div data-help style={helpLine}>The name you pick in chat.</div>
          <label htmlFor="agent-description-input" style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 8, display: "block" }}>What is it for?</label>
          <input id="agent-description-input" className="vs-input" data-testid="agent-description" placeholder="e.g. Reads my notes and answers questions" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          <div data-help style={helpLine}>One line that reminds you what this agent does.</div>
          <label htmlFor="agent-prompt-input" style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 8, display: "block" }}>Instructions for the AI</label>
          <textarea id="agent-prompt-input" className="vs-textarea" rows={4} data-testid="agent-prompt" placeholder="e.g. You are a careful helper. Keep answers short." value={draft.systemPrompt} onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })} />
          <div data-help style={helpLine}>Say how it should behave. It reads this in every chat.</div>
          {/* Picked, not typed: the raw lists are under "Type the names instead" (components/AgentAccess.tsx). */}
          <ToolsChoiceView mode={toolsMode} text={toolsText} onMode={pickToolsMode} onText={changeToolsText} />
          <AppsChoiceView mode={mcpMode} text={mcpText} apps={apps} onMode={pickMcpMode} onText={changeMcpText} />
          {/* The select, and the chosen level's help line as visible text (components/SafetyLevel.tsx). */}
          <AgentSafetyView value={draft.approvalMode} onChange={(approvalMode) => setDraft({ ...draft, approvalMode })} />
          {err && <div role="alert" data-testid="agent-error" style={{ color: "var(--danger)", marginTop: 8 }}>{err}</div>}
          {done && !err && <div role="status" data-testid="agent-done" style={{ color: "var(--text-dim)", fontSize: 13, marginTop: 8 }}>✓ {done}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            {/* Inside Settings the one sticky Save sends this form. */}
            {!hosted && <button type="button" className="vs-btn" data-testid="agent-save" onClick={() => void save(false)}>Save this agent</button>}
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="agent-duplicate" onClick={() => void save(true)}>Save a copy</button>
            <button type="button" className="vs-btn-danger vs-btn" data-testid="agent-delete" disabled={!saved} onClick={() => setConfirmDelete(true)}>Delete this agent</button>
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={confirmDelete}
        testId="agent-delete-confirm"
        title={`Delete the agent ${draft.name}?`}
        confirmLabel="Delete this agent"
        tone="danger"
        onConfirm={() => void remove()}
        onCancel={() => setConfirmDelete(false)}
      >
        Its instructions and settings are removed for good. This cannot be undone.
      </ConfirmDialog>
    </section>
  );
}

/**
 * ProvidersEditor — editable provider settings. Every provider setting is
 * customisable here (nothing personal is baked into the repo): Bedrock region /
 * profile / cross-account role ARN / custom endpoint, OpenAI-compatible baseURL,
 * and API keys for Anthropic / OpenAI (written to the data home at mode 0600 and
 * NEVER echoed back — the field shows a masked "set" placeholder). The default
 * provider + default model are chosen here and persisted to config.json
 * (validated server-side, atomic write) and applied without a restart. The
 * default model is picked from the provider's live model list (Show my models) or
 * typed as a free-text override — no model id is hardcoded.
 */
type ProviderDraft = {
  type: string;
  region?: string;
  profile?: string;
  roleArn?: string;
  endpoint?: string;
  baseURL?: string;
  /** type "cli": which agent CLI serves this provider. */
  cli?: string;
  /** type "cli" (two accounts for one CLI): this entry's own program / config folder; blank = shared settings. */
  binaryPath?: string;
  configDir?: string;
  /** New key the user typed; undefined = leave stored key unchanged, "" = clear. */
  apiKey?: string;
};

const BEDROCK_FIELDS: { key: keyof ProviderDraft; label: string; placeholder: string; hint?: string }[] = [
  { key: "region", label: "AWS region", placeholder: "e.g. us-east-1" },
  { key: "profile", label: "AWS profile name", placeholder: "e.g. my-aws-profile", hint: "The named login in your AWS settings. Blank uses your usual AWS login." },
  { key: "roleArn", label: "Role to switch to (optional, role ARN)", placeholder: "e.g. arn:aws:iam::<account-id>:role/BedrockUser", hint: "Leave blank unless your AWS admin gave you a role." },
  { key: "endpoint", label: "Custom web address for Bedrock (its endpoint; optional)", placeholder: "e.g. https://bedrock-runtime.us-east-1.amazonaws.com", hint: "Leave blank. Only needed for a private AWS network." },
];

/**
 * Set when Settings hosts the editor: where the safety level and the
 * Advanced blocks are drawn. The sticky Save reaches this form through the
 * save registry (components/useSettingsSave.ts), like the other forms.
 */
export interface MainFormHost {
  safetySlot: HTMLElement | null;
  /** Assistant > Advanced: the YOLO tick. */
  yoloSlot: HTMLElement | null;
  advancedSlot: HTMLElement | null;
  /** Open an agent tool's full row (Tools & connections > Advanced). */
  onOpenCli: (id: CliId) => void;
  /** A connection test ended: the ticks in the left list are read again. */
  onTested: () => void;
}

export function ProvidersEditor({ host }: { host?: MainFormHost } = {}) {
  const config = useStore((s) => s.config);
  const modelsByProvider = useStore((s) => s.modelsByProvider);
  const reloadModels = useStore((s) => s.reloadModels);
  const saveConfig = useStore((s) => s.saveConfig);
  const testProvider = useStore((s) => s.testProvider);

  const [drafts, setDrafts] = useState<Record<string, ProviderDraft>>({});
  const [defaultProvider, setDefaultProvider] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [approvalDefault, setApprovalDefault] = useState("ask");
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState("bedrock");
  // Item 8: optional per-model prices (USD per 1,000,000 tokens), keyed by model
  // id. Entirely user-supplied — no model id or price is hardcoded. Seeded from
  // config and saved alongside the rest, so saving providers never wipes them.
  const [modelPrices, setModelPrices] = useState<Record<string, ModelPrice>>({});
  const [newPriceModel, setNewPriceModel] = useState("");
  const [priceImportMsg, setPriceImportMsg] = useState<string | undefined>();
  const priceFileRef = useRef<HTMLInputElement>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; text: string }>>({});
  // What "Show my models" found: shown in the Model label, so it adds no row.
  const [modelLook, setModelLook] = useState<ModelLookState>({ kind: "idle" });
  const [saveMsg, setSaveMsg] = useState<string | undefined>();
  // What "unsaved changes" is measured from: the stored config as this form
  // shows it (with the AWS profile autofill applied, see below).
  const [baseline, setBaseline] = useState<MainFormValues | undefined>();
  // The form's current values and baseline, for the seed effect below (set after each render).
  const formRef = useRef<{ values: MainFormValues; baseline: MainFormValues | undefined } | undefined>(undefined);
  // Fix3 (review W2 NEW 1): the shell's OS sandbox on this host, for the approval-mode help line.
  const [shellSandbox, setShellSandbox] = useState<"bwrap" | "none" | undefined>();
  useEffect(() => {
    let live = true;
    api
      .getBuildSandbox()
      .then((s) => {
        if (live) setShellSandbox(s.mode);
      })
      .catch(() => {
        if (live) setShellSandbox("none");
      });
    return () => {
      live = false;
    };
  }, []);
  // S1 onboarding: "Set up a provider" opens Settings scrolled to this section.
  const settingsFocus = useStore((s) => s.settingsFocus);
  const clearOverlayFocus = useStore((s) => s.clearOverlayFocus);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (settingsFocus !== "providers" || !sectionRef.current) return;
    sectionRef.current.scrollIntoView?.({ block: "start" });
    clearOverlayFocus();
  }, [settingsFocus, config, clearOverlayFocus]);

  useEffect(() => {
    formRef.current = { values: { providers: drafts, defaultProvider, defaultModel, approvalDefault, modelPrices }, baseline };
  });
  // Fill the form from the stored config whenever it changes. With unsaved
  // edits in the form (a sibling section saved: the AWS Bedrock card, the
  // setup wizard) the edits are KEPT: every field the user did not touch
  // follows the new config, every field they changed keeps their value
  // (lib/main-form.ts). Without edits this is a plain re-seed.
  useEffect(() => {
    if (!config) return;
    const next = mainFormFromConfig(config);
    const cur = formRef.current;
    showForm(cur?.baseline ? mergeMainForm(cur.baseline, cur.values, next) : next, next);
  }, [config]);
  /** Put `form` in the fields; "unsaved changes" is measured from `stored` from here on. */
  function showForm(form: MainFormValues, stored: MainFormValues): void {
    setDrafts(form.providers);
    setDefaultProvider(form.defaultProvider);
    setDefaultModel(form.defaultModel);
    setApprovalDefault(form.approvalDefault);
    setModelPrices(form.modelPrices);
    setBaseline(stored);
  }

  /** "Show my models": read the chosen AI's model list and say what came back. */
  async function showModels(provider: string) {
    setModelLook({ kind: "looking" });
    try {
      setModelLook({ kind: "found", count: (await reloadModels(provider)).length });
    } catch {
      setModelLook({ kind: "found", count: 0 });
    }
  }

  function patch(name: string, field: keyof ProviderDraft, value: string) {
    setDrafts((d) => ({ ...d, [name]: { ...d[name]!, [field]: value } }));
  }

  function addProvider() {
    const name = newName.trim();
    if (!name || drafts[name]) return;
    setDrafts((d) => ({ ...d, [name]: newType === "cli" ? { type: newType, cli: "claude" } : { type: newType } }));
    setNewName("");
    if (!defaultProvider) setDefaultProvider(name);
  }

  function removeProvider(name: string) {
    setDrafts((d) => {
      const copy = { ...d };
      delete copy[name];
      return copy;
    });
  }

  function patchPrice(model: string, field: keyof ModelPrice, value: string) {
    const num = Number(value);
    setModelPrices((p) => ({
      ...p,
      [model]: { inputPerMTok: 0, outputPerMTok: 0, ...p[model], [field]: Number.isFinite(num) && num >= 0 ? num : 0 },
    }));
  }

  function addPrice() {
    const model = newPriceModel.trim();
    if (!model || modelPrices[model]) return;
    setModelPrices((p) => ({ ...p, [model]: { inputPerMTok: 0, outputPerMTok: 0 } }));
    setNewPriceModel("");
  }

  function removePrice(model: string) {
    setModelPrices((p) => {
      const copy = { ...p };
      delete copy[model];
      return copy;
    });
  }

  // Overhaul W1-A: import a price file (Vault Studio `modelPrices`, the older
  // dashboard `usage.prices`, or a bare map). The server validates, merges and
  // saves it; the imported entries are then merged into this form's draft so
  // a later "Save settings" keeps them.
  async function importPricesFile(file: File | undefined) {
    if (!file) return;
    setPriceImportMsg(undefined);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        throw new Error("the file is not valid JSON");
      }
      const r = await api.importPrices(parsed);
      setModelPrices((p) => ({ ...p, ...r.prices }));
      setPriceImportMsg(`✓ Imported ${r.imported} price${r.imported === 1 ? "" : "s"}; ${r.total} model${r.total === 1 ? "" : "s"} priced. Saved.`);
    } catch (e) {
      setPriceImportMsg(`Import failed: ${(e as Error).message}`);
    }
  }

  // S1 onboarding: load the price file that ships with Studio (public AWS
  // Bedrock list prices). Same server-side import as a picked file.
  async function loadBundledPrices() {
    setPriceImportMsg(undefined);
    try {
      const doc = await api.getBundledPrices();
      const r = await api.importPrices(doc);
      setModelPrices((p) => ({ ...p, ...r.prices }));
      const asOf = doc.asOf ? ` (as of ${doc.asOf})` : "";
      setPriceImportMsg(`✓ Added ${r.imported} built-in price${r.imported === 1 ? "" : "s"}${asOf}; ${r.total} model${r.total === 1 ? "" : "s"} priced. Saved.`);
    } catch (e) {
      setPriceImportMsg(`Load failed: ${(e as Error).message}`);
    }
  }

  async function doTest(name: string) {
    setTestResult((r) => ({ ...r, [name]: { ok: false, text: "Checking…" } }));
    try {
      const res = await testProvider(name, drafts[name]);
      if (res.ok) {
        const n = res.models?.length ?? 0;
        // A cli entry reports its own install + sign-in probe instead of a model count.
        const text = res.detail
          ? `${res.detail} This does not prove a working reply: send one short chat to be sure.`
          : `The service listed ${n} model${n === 1 ? "" : "s"}. This does not prove your sign-in, your permission to use them, your quota or a working reply.`;
        setTestResult((r) => ({ ...r, [name]: { ok: true, text } }));
      } else {
        setTestResult((r) => ({ ...r, [name]: { ok: false, text: res.error ?? "connection failed" } }));
      }
    } catch (e) {
      setTestResult((r) => ({ ...r, [name]: { ok: false, text: (e as Error).message } }));
    }
    // The "signed in" tick follows a test, passed or not.
    host?.onTested();
  }

  // Tools & connections (D): one REAL short prompt through the SAVED provider,
  // after a confirm that names the model and the possible cost.
  const [chatAsk, setChatAsk] = useState<{ name: string; model: string } | undefined>();
  function chatModelFor(name: string): string | undefined {
    if (config && name === config.defaultProvider && config.defaultModel) return config.defaultModel;
    return modelsByProvider[name]?.[0]?.id;
  }
  function unsavedChanges(name: string): boolean {
    const saved = config?.providers[name];
    const d = drafts[name];
    if (!saved || !d) return true;
    const keys = ["type", "region", "profile", "roleArn", "endpoint", "baseURL", "cli", "binaryPath", "configDir"] as const;
    return keys.some((k) => (d[k] ?? "") !== ((saved as unknown as Record<string, unknown>)[k] ?? "")) || Boolean(d.apiKey);
  }
  function askChatTest(name: string) {
    if (unsavedChanges(name)) {
      setTestResult((r) => ({ ...r, [name]: { ok: false, text: "Press Save changes first. The test message uses the saved settings." } }));
      return;
    }
    const model = chatModelFor(name);
    if (!model) {
      setTestResult((r) => ({ ...r, [name]: { ok: false, text: "Pick a model first: under Your AI choose this AI, press Show my models, pick one, then press Save changes." } }));
      return;
    }
    setChatAsk({ name, model });
  }
  async function runChatTest(name: string, model: string) {
    setTestResult((r) => ({ ...r, [name]: { ok: false, text: `Sending one short message to ${model}…` } }));
    try {
      const res = await api.testProviderChat(name, model);
      const secs = (res.ms / 1000).toFixed(1);
      if (res.ok) {
        const usage = res.usage ? `, ${res.usage.in} in / ${res.usage.out} out tokens` : "";
        setTestResult((r) => ({ ...r, [name]: { ok: true, text: `Chat works with ${model}: replied "${res.reply}" in ${secs} s${usage}.` } }));
      } else {
        setTestResult((r) => ({ ...r, [name]: { ok: false, text: `Chat failed with ${model}: ${res.error ?? "no reply"}` } }));
      }
    } catch (e) {
      setTestResult((r) => ({ ...r, [name]: { ok: false, text: (e as Error).message } }));
    }
  }

  // Tools & connections (C): profile NAMES from the AWS config file, offered
  // as suggestions in the Bedrock profile field (typing any name still works).
  const [awsProfiles, setAwsProfiles] = useState<string[]>([]);
  const [awsRegions, setAwsRegions] = useState<Record<string, string>>({});
  const [awsFilled, setAwsFilled] = useState<Record<string, boolean>>({});
  const hasBedrock = Object.values(drafts).some((d) => d.type === "bedrock");
  useEffect(() => {
    if (!hasBedrock) return;
    let live = true;
    api.getAwsStatus()
      .then((s) => { if (live) { setAwsProfiles(s.profiles); setAwsRegions(s.regions ?? {}); } })
      .catch(() => { if (live) setAwsProfiles([]); });
    return () => { live = false; };
  }, [hasBedrock]);
  // A Bedrock provider with no profile cannot list models (the cause of an
  // empty model picker), so fill blank fields from the AWS config file.
  useEffect(() => {
    const { providers, filled } = fillAwsProfiles(drafts, awsProfiles, awsRegions);
    if (filled.length === 0) return;
    setDrafts(providers);
    // The same fill goes into the baseline: values Studio filled in are not
    // the user's edits, so a Settings nobody touched never opens as "unsaved".
    setBaseline((b) => (b ? { ...b, providers: fillAwsProfiles(b.providers, awsProfiles, awsRegions).providers } : b));
    setAwsFilled((f) => ({ ...f, ...Object.fromEntries(filled.map((n) => [n, true])) }));
  }, [awsProfiles, awsRegions, drafts]);

  async function refreshAwsLogin(name: string) {
    try {
      const r = await api.awsLogin();
      // Not Windows: no window can be opened, so the line names the command to run.
      const text =
        r.opened === false && r.command
          ? `Run "${r.command}" in your terminal, then press Test connection.`
          : "A sign-in window opened. Finish there, close it, then press Test connection.";
      setTestResult((prev) => ({ ...prev, [name]: { ok: true, text } }));
    } catch (e) {
      setTestResult((r) => ({ ...r, [name]: { ok: false, text: (e as Error).message } }));
    }
  }

  async function save() {
    setSaveMsg(undefined);
    try {
      const providers: Record<string, ProviderDraft> = {};
      for (const [name, d] of Object.entries(drafts)) {
        // Only send apiKey when the user typed one (or explicitly cleared it);
        // otherwise omit so the stored secret is left untouched.
        const entry: ProviderDraft = { ...d };
        if (entry.apiKey === undefined) delete entry.apiKey;
        providers[name] = entry;
      }
      await saveConfig({
        providers,
        defaultProvider,
        ...(defaultModel.trim() ? { defaultModel: defaultModel.trim() } : {}),
        approvalDefault,
        modelPrices,
      });
      // After this form's own save the stored config IS the form: show it
      // whole (a typed key is cleared from its field), not merged with it.
      const stored = useStore.getState().config;
      if (stored) {
        const next = mainFormFromConfig(stored);
        showForm(next, next);
      }
      setSaveMsg("Saved. It works now, no restart needed.");
    } catch (e) {
      setSaveMsg(`Error: ${(e as Error).message}`);
      // The sticky Save bar shows the reason; a stand-alone editor shows saveMsg.
      throw e;
    }
  }

  // The one sticky Save (Settings) reads these; a stand-alone editor keeps its own button.
  const dirty = baseline !== undefined && mainFormDirty(baseline, { providers: drafts, defaultProvider, defaultModel, approvalDefault, modelPrices });
  useSettingsSave("main", dirty, save);

  if (!config) return null;
  const models = modelsByProvider[defaultProvider] ?? [];

  /*
   * Safety level: shown in Assistant > Basics when Settings hosts the editor.
   * Three plain choices; YOLO is a separate tick under Advanced (the host's
   * Assistant > Advanced fold, or a fold right here when stand-alone).
   */
  const yolo = <SafetyYoloView value={approvalDefault} onChange={setApprovalDefault} />;
  const safety = (
    <div data-testid="safety-section" style={{ marginBottom: 14 }}>
      <SafetyLevelView value={approvalDefault} onChange={setApprovalDefault} />
      <ShellIsolationNote mode={shellSandbox} approval={approvalDefault} />
      {!host && (
        <details data-testid="safety-advanced" style={{ marginTop: 6 }}>
          <summary style={{ fontSize: 13, cursor: "pointer" }}>Advanced</summary>
          {yolo}
        </details>
      )}
    </div>
  );

  /**
   * Stand-alone: the block stays in place. Hosted by Settings: it is drawn in
   * the host's slot (another tab or the Advanced fold) while its state stays
   * here, so one Save still sends the whole form.
   */
  const place = (slot: HTMLElement | null | undefined, node: ReactNode): ReactNode =>
    host ? (slot ? createPortal(node, slot) : null) : node;

  return (
    <section data-testid="providers-section" ref={sectionRef}>
      {/* The heading and, beside it, the agent tools found on this computer (signed in or not; a press opens
          the tool's full row under Advanced). One line on a wide screen, so the first screen still fits. */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 16px", alignItems: "baseline", marginBottom: 4 }}>
        <h3 style={{ fontSize: 15, margin: 0 }}>Your AI</h3>
        {host && <CliSignInRows onOpen={host.onOpenCli} />}
      </div>
      <p style={{ color: "var(--text-dim)", fontSize: 13, marginTop: 0, marginBottom: 6 }}>Choose the AI that answers your chats.</p>

      {/* Global defaults */}
      <div className="vs-settings-pair" style={{ marginBottom: 10 }}>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Which AI should new chats use?</label>
          <select
            className="vs-select"
            data-testid="default-provider"
            value={defaultProvider}
            onChange={(e) => {
              setDefaultProvider(e.target.value);
              setModelLook({ kind: "idle" });
              void reloadModels(e.target.value);
            }}
          >
            {Object.keys(drafts).map((n) => (
              <option key={n} value={n}>{demoAiName(n, drafts[n]) ?? n}</option>
            ))}
          </select>
        </div>
        <div>
        <label style={{ fontSize: 12, color: "var(--text-dim)" }}>
          {/* The demo AI: the field below holds its id, so the label still says "Model", then the plain name and what it does (no extra row). */}
          {isDemoAi(drafts[defaultProvider]) ? (
            <span data-testid="demo-ai-help">
              {demoModelFieldLabel(defaultModel)} <span style={{ color: "var(--text-faint)" }}>{DEMO_AI_HELP}</span>
            </span>
          ) : (
            <>
              Which model?{" "}
              <span role="status" data-testid="default-model-status" data-state={modelLook.kind} style={{ color: modelLookFailed(modelLook) ? "var(--danger)" : "var(--text-faint)" }}>
                {modelLookText(modelLook)}
              </span>
            </>
          )}
        </label>
        <div style={{ display: "flex", gap: 8 }}>
          <input
            className="vs-input"
            data-testid="default-model"
            list="vs-default-model-list"
            placeholder="Pick from the list (blank: choose in each chat)"
            value={defaultModel}
            onChange={(e) => setDefaultModel(e.target.value)}
          />
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="default-model-load" disabled={modelLook.kind === "looking"} onClick={() => void showModels(defaultProvider)}>
            Show my models
          </button>
        </div>
        <datalist id="vs-default-model-list">
          {models.map((m) => (
            <option key={m.id} value={m.id}>{m.label ?? m.id}</option>
          ))}
        </datalist>
        <datalist id="vs-aws-profile-list">
          {awsProfiles.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
        <ConfirmDialog
          open={Boolean(chatAsk)}
          testId="provider-chat-test-confirm"
          title={chatAsk ? `Send one test message to ${chatAsk.model}?` : "Send one test message?"}
          confirmLabel="Send the test message"
          onConfirm={() => {
            const ask = chatAsk;
            setChatAsk(undefined);
            if (ask) void runChatTest(ask.name, ask.model);
          }}
          onCancel={() => setChatAsk(undefined)}
        >
          This sends one short real message (&quot;Reply with the single word OK.&quot;) through the saved {chatAsk?.name} settings. It may
          cost a small amount on that account. It proves a reply works, not that every model or tool will.
        </ConfirmDialog>
        </div>
      </div>

      {place(host?.safetySlot, safety)}
      {host && place(host.yoloSlot, yolo)}

      {/* AWS Bedrock sign-in: adds the Bedrock provider when there is none, edits it when there is. */}
      <BedrockSignInCard {...(Object.values(config.providers).some((p) => p.type === "bedrock") ? {} : { heading: "Add AWS Bedrock" })} {...(host ? { onTested: host.onTested } : {})} />

      {/* Provider cards, add a provider, model prices: under Advanced when Settings hosts the editor. */}
      {place(host?.advancedSlot, (
      <div data-testid="providers-advanced" data-words="advanced">
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Providers and prices</h3>
      <p style={{ color: "var(--text-dim)", fontSize: 13, marginTop: 0 }}>
        A provider is an AI service that answers your chats, such as AWS Bedrock. Changes work as soon as you press Save changes, with no restart.
        They are kept in <span className="mono">$VAULT_STUDIO_HOME/config.json</span>.
        API keys (the secret codes from your AI service) go in a separate private file and are never shown again.
      </p>
      {/* Per-provider editors */}
      {Object.entries(drafts).map(([name, d]) => (
        <div key={name} data-testid={`provider-edit-${name}`} className="vs-card" style={{ padding: 12, marginBottom: 10 }}>
          {awsFilled[name] && (
            <div data-testid={`provider-${name}-autofilled`} style={{ fontSize: 12, color: "var(--accent, var(--text-dim))", marginBottom: 6 }}>
              Filled in the AWS profile and region from your AWS settings. Press Save changes, then Test connection.
            </div>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <strong data-testid={`provider-chip-${name}`}>{demoAiName(name, d) ?? name}</strong>
            <span className="vs-chip">{providerTypeWord(d.type)}</span>
            <div style={{ flex: 1 }} />
            <button type="button" className="vs-btn-ghost vs-btn" data-testid={`provider-test-${name}`} title="Asks this AI service for its list of models. No message is sent." onClick={() => void doTest(name)}>
              Test connection
            </button>
            {d.type === "bedrock" && (
              <button type="button" className="vs-btn-ghost vs-btn" data-testid={`provider-aws-login-${name}`} title="Opens your AWS sign-in (aws sso login, or aws configure) in a window. Use it when the test says expired." onClick={() => void refreshAwsLogin(name)}>
                Refresh AWS sign-in
              </button>
            )}
            {d.type !== "mock" && d.type !== "cli" && (
              <button
                type="button"
                className="vs-btn-ghost vs-btn"
                data-testid={`provider-chat-test-${name}`}
                title="Sends one short real message. May cost a small amount."
                onClick={() => askChatTest(name)}
              >
                Send one test message
              </button>
            )}
            {name !== config.defaultProvider && (
              <button type="button" className="vs-btn-danger vs-btn" data-testid={`provider-remove-${name}`} title="Takes this card away. Nothing is removed until you press Save changes." onClick={() => removeProvider(name)}>
                Remove this AI service
              </button>
            )}
          </div>

          {d.type === "bedrock" &&
            BEDROCK_FIELDS.map((f) => (
              <div key={f.key} style={{ marginBottom: 6 }}>
                <label style={{ fontSize: 12, color: "var(--text-dim)" }}>{f.label}</label>
                <input
                  className="vs-input"
                  data-testid={`provider-${name}-${f.key}`}
                  placeholder={f.placeholder}
                  {...(f.key === "profile" && awsProfiles.length > 0 ? { list: "vs-aws-profile-list" } : {})}
                  value={(d[f.key] as string | undefined) ?? ""}
                  onChange={(e) => patch(name, f.key, e.target.value)}
                />
                {f.hint && <div style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 2 }}>{f.hint}</div>}{f.key === "profile" && awsProfiles.length > 0 && (
                  <div data-testid={`provider-${name}-profile-hint`} style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 2 }}>
                    {awsProfiles.length} profile{awsProfiles.length === 1 ? "" : "s"} found in your AWS config. Pick one or type a name.
                  </div>
                )}
              </div>
            ))}

          {d.type === "openai-compatible" && (
            <div style={{ marginBottom: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Web address of the AI service (its base URL)</label>
              <input
                className="vs-input"
                data-testid={`provider-${name}-baseURL`}
                placeholder="e.g. https://api.openai.com/v1 or http://localhost:11434/v1"
                value={d.baseURL ?? ""}
                onChange={(e) => patch(name, "baseURL", e.target.value)}
              />
            </div>
          )}

          {(d.type === "anthropic" || d.type === "openai-compatible") && (
            <div style={{ marginBottom: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-dim)" }}>
                API key (the secret code from your AI service){" "}
                <span style={{ color: "var(--text-faint)" }}>
                  {config.providers[name]?.hasApiKey ? "(saved. Leave blank to keep it, or type a new one.)" : "(not set yet)"}
                </span>
              </label>
              <input
                className="vs-input"
                type="password"
                autoComplete="off"
                data-testid={`provider-${name}-apiKey`}
                placeholder={config.providers[name]?.hasApiKey ? "•••••••• stored" : "e.g. sk-… (kept private, never shown again)"}
                value={d.apiKey ?? ""}
                onChange={(e) => patch(name, "apiKey", e.target.value)}
              />
            </div>
          )}

          {d.type === "mock" && <div style={{ color: "var(--text-faint)", fontSize: 13 }}>{DEMO_AI_HELP}</div>}

          {d.type === "cli" && (
            <div style={{ marginBottom: 6 }}>
              <label style={{ fontSize: 12, color: "var(--text-dim)" }}>
                Agent CLI (an AI program on this computer that you signed in to) <span style={{ color: "var(--text-faint)" }}>It only reads, in the first of your folders.</span>
              </label>
              <select className="vs-select" data-testid={`provider-${name}-cli`} value={d.cli ?? "claude"} onChange={(e) => patch(name, "cli", e.target.value)}>
                {CLI_CHOICES.map((c) => (
                  <option key={c.id} value={c.id}>{c.label}</option>
                ))}
              </select>
              {/* Two accounts for one CLI (2026-11-01): a second entry for the same
                  CLI with its own program and sign-in folder, e.g. a personal Claude
                  Code next to a work one. Both blank = the shared Agent CLIs settings. */}
              <details style={{ marginTop: 6 }} data-testid={`provider-${name}-cli-own`} open={Boolean(d.binaryPath || d.configDir)}>
                <summary style={{ fontSize: 12, color: "var(--text-dim)", cursor: "pointer" }}>Second account for this CLI (optional)</summary>
                <p style={{ margin: "6px 0", fontSize: 12, color: "var(--text-faint)" }}>
                  To run this entry as a separate sign-in, give it its own config folder: sign in once with the CLI itself with
                  that folder set ({CLI_CONFIG_DIR_VAR[(d.cli ?? "claude") as CliId] ?? "its config variable"}), then enter the same folder here.
                  Easier: {SP.agentClis} &gt; <em>Add a second account</em> does these steps for you.
                  A separate program path is only needed when the second account uses a different install of the CLI.
                  Studio never performs the sign-in. Each sign-in sees only what you send it.
                </p>
                <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Config folder (optional)</label>
                <input
                  className="vs-input"
                  data-testid={`provider-${name}-configDir`}
                  placeholder={`e.g. C:\\Users\\you\\.claude-personal (absolute path; blank = the CLI's usual folder)`}
                  value={d.configDir ?? ""}
                  onChange={(e) => patch(name, "configDir", e.target.value)}
                />
                <label style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 6, display: "block" }}>Program path (optional)</label>
                <input
                  className="vs-input"
                  data-testid={`provider-${name}-binaryPath`}
                  placeholder="absolute path to the CLI program for this entry; blank = the shared Agent CLIs setting"
                  value={d.binaryPath ?? ""}
                  onChange={(e) => patch(name, "binaryPath", e.target.value)}
                />
              </details>
            </div>
          )}

          {testResult[name] && (
            <div
              data-testid={`provider-test-result-${name}`}
              style={{ marginTop: 6, fontSize: 13, color: testResult[name]!.ok ? "var(--ok, #3fb950)" : "var(--danger)" }}
            >
              {testResult[name]!.ok ? "✓ " : "✗ "}
              {testResult[name]!.text}
            </div>
          )}
        </div>
      ))}

      {/* Add a provider (any type, by name): folded away, the Bedrock card above covers the common case. */}
      <details data-testid="add-provider-advanced" style={{ marginBottom: 12 }}>
      <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--text-dim)", marginBottom: 8 }}>Add another AI service (provider)</summary>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 12 }}>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>A name for it (your own label)</label>
          <input className="vs-input" data-testid="add-provider-name" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. work-bedrock" />
        </div>
        <div>
          <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Which kind of AI service?</label>
          <select className="vs-select" data-testid="add-provider-type" value={newType} onChange={(e) => setNewType(e.target.value)}>
            {([["bedrock", "AWS Bedrock"], ["anthropic", "Anthropic API key"], ["openai-compatible", "OpenAI-compatible server"], ["mock", DEMO_AI_NAME], ["cli", "Agent CLI"]] as const).map(([t, words]) => (
              <option key={t} value={t}>{words}</option>
            ))}
          </select>
        </div>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="add-provider" disabled={!newName.trim() || Boolean(drafts[newName.trim()])} onClick={addProvider}>Add this AI service</button>
      </div>
      <p style={{ color: "var(--text-faint)", fontSize: 12, marginTop: -6 }}>
        This puts a new card above. Fill it in, then press Save changes.
      </p>
      </details>

      {/* Model prices (optional — enables the Usage report's cost estimate) */}
      <section data-testid="model-prices-section" style={{ marginTop: 6, marginBottom: 16 }}>
        <h4 style={{ fontSize: 14, marginBottom: 4 }}>Model prices (optional)</h4>
        <p style={{ color: "var(--text-dim)", fontSize: 13, marginTop: 0 }}>
          Set a price per model to see a cost estimate in the Usage report. Prices are US dollars per 1,000,000 tokens (a token is a piece of a word; AI services charge by them).
          Nothing is filled in for you. Use the built-in price list adds public AWS Bedrock prices. Leave this empty to show token counts only.
        </p>
        {Object.entries(modelPrices).map(([model, price]) => (
          <div key={model} data-testid={`model-price-${model}`} style={{ display: "flex", gap: 8, alignItems: "flex-end", marginBottom: 6 }}>
            <div style={{ flex: 1 }}>
              <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Model</label>
              <input className="vs-input" data-testid={`model-price-${model}-id`} value={model} readOnly />
            </div>
            <div>
              <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Input price ($ per 1M tokens)</label>
              <input
                className="vs-input"
                type="number"
                min={0}
                step="any"
                data-testid={`model-price-${model}-in`}
                value={price.inputPerMTok}
                onChange={(e) => patchPrice(model, "inputPerMTok", e.target.value)}
              />
            </div>
            <div>
              <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Output price ($ per 1M tokens)</label>
              <input
                className="vs-input"
                type="number"
                min={0}
                step="any"
                data-testid={`model-price-${model}-out`}
                value={price.outputPerMTok}
                onChange={(e) => patchPrice(model, "outputPerMTok", e.target.value)}
              />
            </div>
            <button type="button" className="vs-btn-danger vs-btn" data-testid={`model-price-${model}-remove`} title="Takes this price away. Nothing is removed until you press Save changes." onClick={() => removePrice(model)}>Remove this price</button>
          </div>
        ))}
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
          <div style={{ flex: 1 }}>
            <label style={{ fontSize: 12, color: "var(--text-dim)" }}>Model to price (its ID: the name your AI service uses for it)</label>
            <input
              className="vs-input"
              data-testid="add-model-price"
              list="vs-default-model-list"
              placeholder="e.g. anthropic.claude-3-haiku-20240307-v1:0"
              value={newPriceModel}
              onChange={(e) => setNewPriceModel(e.target.value)}
            />
          </div>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="add-model-price-btn" onClick={addPrice}>Add a price for this model</button>
        </div>
        {/* Overhaul W1-A: bulk import from a JSON file (saved on import). */}
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="import-prices-btn" onClick={() => priceFileRef.current?.click()}>
            Import prices from a file (JSON)
          </button>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="load-bundled-prices-btn" title="Public AWS Bedrock list prices that come with Studio" onClick={() => void loadBundledPrices()}>
            Use the built-in price list
          </button>
          <input
            ref={priceFileRef}
            type="file"
            accept="application/json,.json"
            data-testid="import-prices-file"
            aria-label="Import prices from a file (JSON)"
            tabIndex={-1}
            hidden
            onChange={(e) => {
              const input = e.currentTarget;
              void importPricesFile(input.files?.[0]).finally(() => {
                input.value = "";
              });
            }}
          />
          {priceImportMsg && <span role="status" data-testid="import-prices-result" style={{ fontSize: 13, color: "var(--text-dim)" }}>{priceImportMsg}</span>}
        </div>
      </section>
      </div>
      ))}

      {/* Hosted by Settings, the one sticky Save at the bottom sends this form. */}
      {!host && (
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <button type="button" className="vs-btn" data-testid="settings-save" onClick={() => void save().catch(() => {})}>Save</button>
        {saveMsg && <span data-testid="settings-save-result" style={{ fontSize: 13, color: "var(--text-dim)" }}>{saveMsg}</span>}
      </div>
      )}
    </section>
  );
}

/** The agent CLIs a `type: "cli"` provider can use (ids match shared CLI_IDS). */
const CLI_CHOICES = [
  { id: "claude", label: "Claude Code" },
  { id: "antigravity", label: "Antigravity CLI (Google account)" },
  { id: "codex", label: "Codex CLI" },
  { id: "kiro", label: "Kiro CLI" },
];

/**
 * Settings > Providers > Agent CLIs (phase 3, item 4): each CLI's install /
 * version / login state, the CLI's OWN login command when it is not logged in,
 * a binary override for installs outside PATH, and the CI build-engine toggle.
 * W1-B: plus "Use for chat" (adds / removes its provider), the opt-in "Use my
 * own agents & plugins", a "How to sign in by hand" expander and the honest capability
 * label — one CliEngineRow per CLI.
 * S7: exported for the tests. The setup wizard's Sign in step signs in to
 * the same tools and shares makeCliDefault with this section.
 * There is deliberately no login, token or key field anywhere here: the app
 * only runs the user's already-logged-in binary.
 */
export function CliToolsSection() {
  const refreshConfig = useStore((s) => s.refreshConfig);
  const config = useStore((s) => s.config);
  // The tool chat uses by default, when the default provider is an agent CLI.
  const defaultEntry = config?.providers[config.defaultProvider];
  const defaultCli = defaultEntry?.type === "cli" ? defaultEntry.cli : undefined;
  const [busyId, setBusyId] = useState<string | undefined>();
  // A tool whose sign-in window is open: coming back to Studio checks again.
  const signingIn = useRef(false);
  const [clis, setClis] = useState<CliStatus[] | undefined>();
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [loadErr, setLoadErr] = useState<string | undefined>();
  const clisRef = useRef<CliStatus[] | undefined>(undefined);
  clisRef.current = clis;

  async function load() {
    setLoadErr(undefined);
    try {
      // Shared with the Tools board: one probe per Settings open, not two.
      const list = await checkClis();
      setClis(list);
      setPaths(Object.fromEntries(list.map((c) => [c.id, c.binaryPath ?? ""])));
    } catch (e) {
      setLoadErr((e as Error).message);
    }
  }
  useEffect(() => {
    void load();
    // Back from a tool's sign-in window: check again without a click.
    const onFocus = (): void => {
      if (!signingIn.current) return;
      signingIn.current = false;
      void load();
    };
    window.addEventListener("focus", onFocus);
    // "Check all" on the board refreshes these rows too (paths keep what the user typed).
    const off = onCliStatus((list) => setClis(list));
    return () => {
      window.removeEventListener("focus", onFocus);
      off();
    };
  }, []);

  async function save(id: string, body: CliSaveBody) {
    setMsg((m) => ({ ...m, [id]: { ok: true, text: "checking…" } }));
    try {
      const next = await api.saveCli(id, body);
      const merged = (clisRef.current ?? []).map((c) => (c.id === id ? next : c));
      setClis(merged);
      // The Tools board's chips (Used for chat / builds) follow at once.
      publishCliRow(next, clisRef.current);
      setMsg((m) => ({ ...m, [id]: { ok: true, text: "Saved. It works now, no restart needed." } }));
      // W1-B: the chat toggle adds / removes a provider and the own-config
      // option changes its picker label; re-read the config so the provider
      // picker and the Providers form above see it now.
      if ("chatEnabled" in body || "useOwnConfig" in body || "agentName" in body) await refreshConfig();
    } catch (e) {
      setMsg((m) => ({ ...m, [id]: { ok: false, text: (e as Error).message } }));
    }
  }

  async function login(id: string) {
    try {
      await api.cliLogin(id);
      signingIn.current = true;
      setMsg((m) => ({ ...m, [id]: { ok: true, text: "A sign-in window opened. Finish there, then come back: Studio checks again by itself (or press Check again)." } }));
    } catch (e) {
      setMsg((m) => ({ ...m, [id]: { ok: false, text: (e as Error).message } }));
    }
  }

  /** Make default: turn chat on, check the tool is installed and signed in, then make it the chat default. */
  async function makeDefault(id: CliId) {
    setBusyId(id);
    setMsg((m) => ({ ...m, [id]: { ok: true, text: "checking…" } }));
    try {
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
      publishCliRow(done.cli, clisRef.current);
      // A chat pane with no conversation yet follows the new default at once.
      const st = useStore.getState();
      for (const p of st.panes) if (!p.sessionId) st.patchPane(p.id, { provider: done.provider, model: "default" });
      setMsg((m) => ({ ...m, [id]: { ok: true, text: `Done. New chats use ${done.cli.label} from now on.` } }));
    } catch (e) {
      setMsg((m) => ({ ...m, [id]: { ok: false, text: (e as Error).message } }));
    } finally {
      setBusyId(undefined);
    }
  }

  // Two accounts for one CLI (2026-11-01), self-serve: the row's two steps.
  // Step 2 adds a provider, so the Providers form and the chat picker are re-read.
  function accountActions(id: string) {
    return {
      signIn: async (label: string, binaryPath: string) => {
        const r = await api.cliAccountSignIn(id, { label, ...(binaryPath ? { binaryPath } : {}) });
        return `A sign-in window opened for "${label}". Sign in there (the folder is ${r.configDir}), close it, then press 2. Check and add.`;
      },
      add: async (label: string, binaryPath: string) => {
        const r = await api.cliAccountAdd(id, { label, ...(binaryPath ? { binaryPath } : {}) });
        await refreshConfig();
        const auth = r.auth === "ok" ? "signed in" : "installed (sign-in state cannot be checked for this CLI)";
        return `Added provider "${r.name}" (${auth}). Pick it in the dropdown above the chat composer.`;
      },
    };
  }

  return (
    <section data-testid="cli-tools-section" style={{ marginTop: 6, marginBottom: 16 }}>
      <h4 style={{ fontSize: 14, marginBottom: 4 }}>Agent CLIs</h4>
      <p style={{ color: "var(--text-dim)", fontSize: 13, marginTop: 0 }}>
        Agent CLIs are AI programs installed on this computer, such as Claude Code. This list shows whether each is signed in. Press{" "}
        <strong>Sign in</strong> and finish in the window that opens; Studio checks again when you come back. <strong>Make default</strong> makes
        a tool the one new chats use. Signing in happens in the tool&apos;s own window: Studio never sees your password.
      </p>
      {loadErr && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>Could not check your AI programs: {loadErr}</div>}
      {!clis && !loadErr && <div role="status" style={{ color: "var(--text-faint)", fontSize: 13 }}>Checking which AI programs are installed…</div>}
      {clis && orderedClis(clis).map((c) => (
        <CliEngineRow
          key={c.id}
          cli={c}
          path={paths[c.id] ?? ""}
          {...(msg[c.id] ? { msg: msg[c.id]! } : {})}
          onPath={(v) => setPaths((p) => ({ ...p, [c.id]: v }))}
          onSave={(body) => void save(c.id, body)}
          onLogin={() => void login(c.id)}
          isDefault={defaultCli === c.id && config?.defaultProvider === (c.chatProvider ?? c.id)}
          onMakeDefault={() => void makeDefault(c.id)}
          busy={busyId !== undefined}
          accounts={accountActions(c.id)}
          bedrockChosen={defaultEntry?.type === "bedrock"}
        />
      ))}
      <button type="button" className="vs-btn-ghost vs-btn" data-testid="cli-refresh" onClick={() => void load()}>
        Check all tools again
      </button>
    </section>
  );
}

function PluginPanelHost() {
  const [plugins, setPlugins] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    import("../api/client").then(({ api }) => api.getPlugins().then((r) => setPlugins(r.plugins)).catch(() => setPlugins([])));
  }, []);
  return (
    <section data-testid="plugin-host" style={{ marginTop: 18 }}>
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Panels (add-on screens)</h3>
      {plugins.length === 0 ? (
        <div style={{ color: "var(--text-faint)" }}>No panels yet. A panel shows here once an add-on that has one is installed.</div>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {plugins.map((p) => (
            <li key={p.id} data-testid={`plugin-${p.id}`}>
              {p.title} <span className="mono" style={{ color: "var(--text-faint)" }}>({p.id})</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Phase B: ONE settings editor, two hosts. `SettingsBody` holds every section;
 * the dialog (opened by older callers, e.g. a "Open Settings" button) and the
 * full page (`?view=settings`, the Settings destination) both render it, never
 * both at once (the dialog stays closed while the page is the current view),
 * so there is a single owner of each form's state.
 */
function SettingsBody({ page }: { page: boolean }) {
  const setSettings = useStore((s) => s.setSettings);
  const config = useStore((s) => s.config);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const rainEnabled = useStore((s) => s.rainEnabled);
  const setRainEnabled = useStore((s) => s.setRainEnabled);
  const openSetup = useStore((s) => s.openSetup);
  const setView = useStore((s) => s.setView);
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const settingsFocus = useStore((s) => s.settingsFocus);
  const phonePairPending = useStore((s) => s.phonePairPending);
  const setSettingsDirty = useStore((s) => s.setSettingsDirty);
  const settingsLeave = useStore((s) => s.settingsLeave);
  const leaveSettings = useStore((s) => s.leaveSettings);
  const answerSettingsLeave = useStore((s) => s.answerSettingsLeave);

  // Real tabs: one panel shown at a time. A focus target (openSettingsAt, the
  // phone-pair shortcut) picks its tab and opens Advanced when it lives there.
  // Each tab shows one Basics section at a time (the left list picks it).
  const startPlace: SettingsPlace = settingsFocus ? focusPlace(settingsFocus) : phonePairPending ? PHONE_PLACE : { tab: "tools", advanced: false };
  const [tab, setTab] = useState<SettingsTabId>(startPlace.tab);
  const [sections, setSections] = useState<Record<SettingsTabId, SettingsSectionId>>(() => ({
    tools: firstSection("tools"),
    workspace: firstSection("workspace"),
    assistant: firstSection("assistant"),
    look: firstSection("look"),
    ...(startPlace.section ? { [startPlace.tab]: startPlace.section } : {}),
  }));
  const [advancedOpen, setAdvancedOpen] = useState<Record<SettingsTabId, boolean>>(() => ({
    tools: false,
    workspace: false,
    assistant: false,
    look: false,
    [startPlace.tab]: startPlace.advanced,
  }));
  const show = useCallback((place: SettingsPlace) => {
    setTab(place.tab);
    const { section } = place;
    if (section) setSections((cur) => (cur[place.tab] === section ? cur : { ...cur, [place.tab]: section }));
    if (place.advanced) setAdvancedOpen((cur) => (cur[place.tab] ? cur : { ...cur, [place.tab]: true }));
  }, []);
  // Adjusted while rendering (not in an effect) so the target is on screen
  // before its own section scrolls to itself.
  const [seenFocus, setSeenFocus] = useState(settingsFocus);
  // The Site Decoder section is hidden while its program is missing, unless
  // the user asked for it ("Set its location" on the not-installed page): it
  // then stays for as long as this Settings is open, so the path can be typed.
  const [decoderAsked, setDecoderAsked] = useState(settingsFocus === "slacker");
  if (settingsFocus !== seenFocus) {
    setSeenFocus(settingsFocus);
    if (settingsFocus) show(focusPlace(settingsFocus));
    if (settingsFocus === "slacker") setDecoderAsked(true);
  }
  const [seenPair, setSeenPair] = useState(phonePairPending);
  if (phonePairPending !== seenPair) {
    setSeenPair(phonePairPending);
    if (phonePairPending) show(PHONE_PLACE);
  }

  // Ticks in the left list, from real state.
  const { facts, refresh: refreshFacts } = useSetupFacts();
  const { siteDecoder } = useToolFacts();
  const done = sectionsDone(facts);

  // The main form (ProvidersEditor) draws three of its blocks in these slots.
  const [safetySlot, setSafetySlot] = useState<HTMLElement | null>(null);
  const [yoloSlot, setYoloSlot] = useState<HTMLElement | null>(null);
  const [advancedSlot, setAdvancedSlot] = useState<HTMLElement | null>(null);
  // The one sticky Save: every form it covers (the main form, the agent
  // editor, Home and notes) reports its unsaved state and its save here.
  const [registry] = useState(createSaveRegistry);
  const [dirty, setDirty] = useState(false);
  useEffect(() => registry.subscribe(() => setDirty(registry.dirty())), [registry]);
  const [saveNote, setSaveNote] = useState<{ kind: "saving" | "saved" | "error"; error?: string } | undefined>();
  const savedTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(savedTimer.current), []);
  const saveState: SaveBarState = saveNote?.kind === "saving" ? "saving" : dirty ? (saveNote?.kind === "error" ? "error" : "dirty") : saveNote?.kind === "saved" ? "saved" : "clean";
  async function saveAll() {
    if (!registry.dirty()) return;
    window.clearTimeout(savedTimer.current);
    setSaveNote({ kind: "saving" });
    try {
      await registry.saveAll();
      setSaveNote({ kind: "saved" });
      savedTimer.current = window.setTimeout(() => setSaveNote(undefined), SAVED_NOTE_MS);
      refreshFacts();
    } catch (e) {
      setSaveNote({ kind: "error", error: (e as Error).message });
    }
  }
  // Leaving with unsaved changes: the store asks before an in-app move, the browser before a reload or close.
  useEffect(() => {
    setSettingsDirty(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, setSettingsDirty]);
  useEffect(() => () => setSettingsDirty(false), [setSettingsDirty]);

  // Moving between tabs and sections reads nothing: the ticks are re-read
  // only when something that can change them happened (a save, a connect).
  function pickTab(next: SettingsTabId) {
    setTab(next);
  }
  function pickSection(next: SettingsTabId, section: SettingsSectionId) {
    show({ tab: next, section, advanced: false });
  }
  function openToolTarget(t: ToolTarget) {
    if (t.kind === "userscripts") {
      // Two steps (close the dialog, change the view) but ONE question when
      // there are unsaved changes; refused, neither step happens.
      leaveSettings(() => {
        setSettings(false);
        setView("userscripts");
      });
      return;
    }
    // "Import from Kiro" on the MCP tile: the MCP section opens its import panel on this focus.
    if (t.kind === "mcp" && t.action === "import") openSettingsAt("mcp-import");
    const place = toolTargetPlace(t);
    if (place) show(place);
    // Wait a frame: the editor may sit under the Advanced fold that just opened.
    window.requestAnimationFrame(() => {
      const sel = toolTargetSelector(t);
      const el = sel ? document.querySelector<HTMLElement>(sel) : null;
      if (!el) return;
      el.scrollIntoView?.({ block: "start", behavior: "smooth" });
      // A CLI row and the provider cards are plain blocks: flash a ring so the eye lands on it.
      el.classList.add("vs-flash-target");
      window.setTimeout(() => el.classList.remove("vs-flash-target"), 1600);
    });
  }
  const mainFormHost: MainFormHost = { safetySlot, yoloSlot, advancedSlot, onOpenCli: (id) => openToolTarget({ kind: "cli", id }), onTested: refreshFacts };
  const toggleAdvanced = (id: SettingsTabId) => (open: boolean) => setAdvancedOpen((cur) => (cur[id] === open ? cur : { ...cur, [id]: open }));
  const title = (id: SettingsTabId) => SETTINGS_TABS.find((t) => t.id === id)!.title;
  return (
    <SettingsSaveContext.Provider value={registry}>
      {/* Asked once before a move away drops unsaved edits (the app's own dialog; a reload or close asks natively). */}
      <ConfirmDialog
        open={settingsLeave !== undefined}
        testId="settings-leave-confirm"
        title="Leave without saving?"
        confirmLabel="Leave without saving"
        tone="danger"
        onConfirm={() => answerSettingsLeave(true)}
        onCancel={() => answerSettingsLeave(false)}
      >
        {SETTINGS_LEAVE_QUESTION}
      </ConfirmDialog>
      <div className="vs-settings-head">
        {page ? <h1 style={{ margin: 0, flex: 1, fontSize: 20 }}>Settings</h1> : <h2 style={{ margin: 0, flex: 1, fontSize: 18 }}>Settings</h2>}
        {/* S7: the first-run setup wizard, again (each step shows what is set now). */}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="settings-run-setup" onClick={openSetup}>Run setup again</button>
        {/* Log out is in the left rail's footer (NavRail nav-logout), once, not repeated here. */}
        {!page && <button type="button" className="vs-btn-ghost vs-btn" data-testid="settings-close" onClick={() => setSettings(false)}>Close Settings</button>}
      </div>

      {config?.needsSetup && (
        <div data-testid="setup-prompt" className="vs-card" style={{ padding: 12, marginBottom: 12, borderLeft: "3px solid var(--accent)" }}>
          <strong>No AI is set up yet.</strong>
          <p style={{ margin: "6px 0 0", color: "var(--text-dim)", fontSize: 13 }}>
            Sign in under Your AI, or press Run setup again.
          </p>
        </div>
      )}

      <div className="vs-settings-layout">
      <SettingsRailView active={tab} sections={sections} done={done} onTab={pickTab} onSection={pickSection} />
      <div className="vs-settings-panels">

      {/* Tools & connections. Basics: the AI for new chats, AWS sign-in, apps. */}
      <SettingsTabPanel
        id="tools"
        title={title("tools")}
        active={tab === "tools"}
        advancedOpen={advancedOpen.tools}
        onAdvancedToggle={toggleAdvanced("tools")}
        basics={
          <>
            <SettingsSectionPanel id="ai" current={sections.tools}>
              <ProvidersEditor host={mainFormHost} />
            </SettingsSectionPanel>
            <SettingsSectionPanel id="apps" current={sections.tools}>
              {/* Its scans and lists are read when Apps is first shown, not on every Settings open. */}
              <McpSection active={tab === "tools" && sections.tools === "apps"} onChanged={refreshFacts} />
            </SettingsSectionPanel>
          </>
        }
        advanced={
          <>
            {/* The board of every tool, then the full editors it links to. */}
            <ToolsBoard autoCheck onOpen={openToolTarget} />
            {/* Provider cards, add a provider, model prices (drawn here by ProvidersEditor). */}
            <div ref={setAdvancedSlot} />
            <CliToolsSection />
            {/* Edition 3 (package A): the Slacker tab's CLI (env values go to secrets.json). */}
            {/* Shown when the Site Decoder program is on this computer (lib/tool-facts.ts), or when the user came here to say where it is. */}
            {(siteDecoder === true || decoderAsked) && <SlackerSettingsSection />}
            {/* Import my skills: accepted skills (list, enable, delete) and the import review. */}
            <SkillsSection />
          </>
        }
      />

      <SettingsTabPanel
        id="workspace"
        title={title("workspace")}
        active={tab === "workspace"}
        advancedOpen={advancedOpen.workspace}
        onAdvancedToggle={toggleAdvanced("workspace")}
        basics={
          <>
            <SettingsSectionPanel id="folders" current={sections.workspace}>
              {/* S2: the folders Studio may use (live, no restart) and the sync repos. */}
              <FoldersSection />
            </SettingsSectionPanel>
            <SettingsSectionPanel id="notes" current={sections.workspace}>
              {/* Wave 1: greeting, timezone, notes vault, intro. */}
              <HomeSettingsSection />
            </SettingsSectionPanel>
          </>
        }
        advanced={
          <>
            {/* Overhaul W3-H: session + capture retention, and where data lives. */}
            <RetentionSection />
            <DataPrivacySection />
          </>
        }
      />

      <SettingsTabPanel
        id="assistant"
        title={title("assistant")}
        active={tab === "assistant"}
        advancedOpen={advancedOpen.assistant}
        onAdvancedToggle={toggleAdvanced("assistant")}
        basics={
          <>
            {/* Safety level (the default approval mode), drawn here by ProvidersEditor; the sticky Save sends it. */}
            <SettingsSectionPanel id="safety" current={sections.assistant}>
              <section data-testid="safety-host">
                <h3 style={{ fontSize: 15, marginTop: 0, marginBottom: 4 }}>Safety level</h3>
                <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>Choose how much your AI may do without asking you first.</p>
                <div ref={setSafetySlot} />
              </section>
            </SettingsSectionPanel>
            <SettingsSectionPanel id="agents" current={sections.assistant}>
              <AgentEditor />
            </SettingsSectionPanel>
          </>
        }
        advanced={
          <>
            {/* YOLO (never ask): out of Basics, drawn here by ProvidersEditor; the sticky Save sends it. */}
            <div ref={setYoloSlot} data-testid="safety-yolo-host" />
            {/* Edition 3 (B): JARVIS orb / hotkey / voice (per browser) and Import actions. */}
            <JarvisSettingsSection />
            <PluginPanelHost />
          </>
        }
      />

      <SettingsTabPanel
        id="look"
        title={title("look")}
        active={tab === "look"}
        advancedOpen={advancedOpen.look}
        onAdvancedToggle={toggleAdvanced("look")}
        advanced={<UpdateSection />}
        basics={
          <>
        <SettingsSectionPanel id="appearance" current={sections.look}>
        {/* ui-themes: Appearance. Applies instantly and is remembered by this
            browser (localStorage), not saved to config.json. */}
        <section data-testid="appearance-section" style={{ marginBottom: 16 }}>
          <h3 style={{ fontSize: 15, marginBottom: 4 }}>Appearance</h3>
          <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>Choose how Studio looks on this device.</p>
          <ThemePicker value={theme} onChange={setTheme} />
          {/* Overhaul W3-H: the Matrix rain can be switched off (per browser). */}
          {theme === "matrix" && (
            <label style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8, fontSize: 13 }}>
              <input type="checkbox" data-testid="matrix-rain-toggle" checked={rainEnabled} onChange={(e) => setRainEnabled(e.target.checked)} />
              Show the falling-code background animation
            </label>
          )}
          <p data-help style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
            A press applies it at once. Remembered in this browser only.
          </p>
        </section>
        </SettingsSectionPanel>
        <SettingsSectionPanel id="phone" current={sections.look}>
        {/* qr-pair: sign a phone in with a one-time QR code. */}
        <PhonePairSection />
        </SettingsSectionPanel>
          </>
        }
      />

      </div>
      </div>

      {/* The one Save: AI defaults, safety level, providers, prices, the agent editor, Home and notes. */}
      <SettingsSaveBarView state={saveState} error={saveNote?.error} onSave={() => void saveAll()} />
    </SettingsSaveContext.Provider>
  );
}

/** "Log in my phone" (Cmd-K) lands here. */
const PHONE_PLACE: SettingsPlace = { tab: "look", section: "phone", advanced: false };

/** Where a board tile's "Set up" lands in Settings (the existing editor, unchanged). */
export function toolTargetSelector(t: ToolTarget): string | undefined {
  switch (t.kind) {
    case "cli": return `[data-testid="cli-row-${t.id}"]`;
    case "providers": return `[data-testid="providers-section"]`;
    case "mcp": return `[data-testid="mcp-section"]`;
    case "skills": return `[data-testid="skills-settings"]`;
    case "slacker": return `[data-testid="slacker-settings"]`;
    case "userscripts": return undefined;
  }
}

export function Settings() {
  const open = useStore((s) => s.settingsOpen);
  const view = useStore((s) => s.view);
  const setSettings = useStore((s) => s.setSettings);
  const cardRef = useRef<HTMLDivElement>(null);
  const shown = open && view !== "settings";
  useModalFocus(cardRef, shown);
  if (!shown) return null;
  return (
    <div className="vs-modal-backdrop" role="dialog" aria-modal="true" aria-label="Settings" data-testid="settings-page" onClick={() => setSettings(false)}>
      <div ref={cardRef} className="vs-card vs-scroll vs-settings-card vs-modal-card" style={{ width: "min(820px, 94vw)", maxHeight: "90vh", padding: 20 }} onClick={(e) => e.stopPropagation()}>
        <SettingsBody page={false} />
      </div>
    </div>
  );
}

/** The full-page host (`?view=settings`): the same body, in the page flow. */
export function SettingsPage() {
  const open = useStore((s) => s.settingsOpen);
  const setSettings = useStore((s) => s.setSettings);
  // An older caller asked for the dialog: the page IS the settings surface now,
  // so drop the request instead of leaving a dialog to pop up after leaving.
  useEffect(() => {
    if (open) setSettings(false);
  }, [open, setSettings]);
  return (
    <div className="vs-scroll vs-settings-card vs-settings-page" data-testid="settings-page" style={{ padding: 20, flex: 1, minHeight: 0 }}>
      <div className="vs-settings-page-inner">
        <SettingsBody page />
      </div>
    </div>
  );
}
