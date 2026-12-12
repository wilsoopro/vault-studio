/**
 * web/src/lib/model-picker.ts — the composer's model picker as pure helpers
 * (design 2026-12-11, D4-D6, D9, D11, D12): how one provider's list is held
 * across answers, grouping and search, the badges on a row, what the chip and
 * the rail say about a list, and the favourites / recent / last-used picks
 * kept in this browser. No DOM and no store: ModelPicker.tsx and store.ts
 * call these, and model-picker.test.ts drives them directly.
 */
import type { Model, ModelListResponse, ModelListStatus } from "@shared/types";
import { DEMO_AI_NAME, demoModelName } from "./demo-ai";

/** localStorage key for favourites, recent and last-used picks (this browser only). */
export const PICKER_PREFS_KEY = "vault-studio.model-picker";
/** Recent picks kept, newest first. */
export const MAX_RECENT = 6;
/** Favourites kept (a bound on what one browser stores, not a product limit). */
export const MAX_FAVOURITES = 40;
/** Rows a family group shows before "Show N more". */
export const GROUP_PREVIEW = 3;
/** A family needs this many models to get its own header; smaller ones go under Other. */
export const MIN_FAMILY = 3;
/** A list older than this is read again when the picker opens or the window regains focus. */
export const MODEL_LIST_MAX_AGE_MS = 60_000;
/** While the picker is open, a list that is not live is read again this often (Kiro Crew's interval). */
export const MODEL_LIST_RETRY_MS = 8_000;

/* ------------------------------------------------------------------ *
 * One provider's list, as the store holds it
 * ------------------------------------------------------------------ */

/** The client's view of one provider's model list (store.modelLists). */
export interface ModelListState {
  /** What the picker shows: the newest list, or the last good one after a failed read. */
  models: Model[];
  /** How the last answer said the list was read; undefined until one arrives. */
  status?: ModelListStatus;
  /** Why the last read gave no list, or the fix. */
  detail?: string;
  /** signed-out: the CLI's own sign-in command, to copy. */
  command?: string;
  /** When the shown list was read from the provider (a good list only). */
  fetchedAt?: number;
  /** When the app last asked, whatever the answer (for the 60 s rule). */
  checkedAt?: number;
  /** A read is in flight. */
  loading: boolean;
  /** The shown list is an older good one, kept because the last read failed. */
  stale: boolean;
}

export const EMPTY_MODEL_LIST: ModelListState = { models: [], loading: false, stale: false };

/** A good answer: the provider listed its models (now or from the server's cache). */
export function goodStatus(status: ModelListStatus | undefined): boolean {
  return status === "live" || status === "cached";
}

/**
 * The list after an answer. A good answer replaces the list. A failed one
 * keeps the last good list, marked stale, so a passing failure never empties
 * the picker; `replace` (provider settings just changed, so the old list may
 * belong to another account) takes the failed answer as it is.
 */
export function nextModelList(prev: ModelListState | undefined, res: ModelListResponse, now: number, replace = false): ModelListState {
  if (goodStatus(res.status)) {
    return { models: res.models, status: res.status, fetchedAt: res.fetchedAt ?? now, checkedAt: now, loading: false, stale: false };
  }
  const extra = { ...(res.detail ? { detail: res.detail } : {}), ...(res.command ? { command: res.command } : {}) };
  if (!replace && prev?.fetchedAt !== undefined && prev.models.length > 0) {
    return { models: prev.models, status: res.status, ...extra, fetchedAt: prev.fetchedAt, checkedAt: now, loading: false, stale: true };
  }
  return { models: res.models, status: res.status, ...extra, checkedAt: now, loading: false, stale: false };
}

/** The list is a fresh, good answer (nothing to retry). */
export function listIsGood(l: ModelListState | undefined): boolean {
  return Boolean(l && goodStatus(l.status) && !l.stale);
}

/** The list was answered and is not good: the open picker keeps asking. */
export function listNeedsRetry(l: ModelListState | undefined): boolean {
  return Boolean(l && l.status !== undefined && !listIsGood(l));
}

/** The pane's model is a real pick that a fresh, good list does not offer (shown amber, never swapped). */
export function pickIsMissing(l: ModelListState | undefined, model: string | undefined): boolean {
  return Boolean(model && l && listIsGood(l) && l.models.length > 0 && !l.models.some((m) => m.id === model));
}

/* ------------------------------------------------------------------ *
 * Families, grouping and search
 * ------------------------------------------------------------------ */

/** Families named from the id or label when the provider sends none (Kiro, OpenAI-compatible, Anthropic). */
const FAMILY_RULES: readonly (readonly [RegExp, string])[] = [
  [/claude|\b(opus|sonnet|haiku|fable)\b/i, "Claude"],
  [/\bgpt|\bchatgpt|\bo[1-9](\b|-)|codex/i, "GPT"],
  [/gemini|gemma/i, "Gemini"],
  [/llama/i, "Llama"],
  [/mistral|mixtral|codestral|ministral|magistral|devstral|pixtral/i, "Mistral"],
  [/qwen|qwq/i, "Qwen"],
  [/deepseek/i, "DeepSeek"],
  [/grok/i, "Grok"],
  [/\bnova\b/i, "Nova"],
  [/titan/i, "Titan"],
  [/kimi/i, "Kimi"],
  [/\bglm/i, "GLM"],
  [/minimax/i, "MiniMax"],
  [/\bcommand(\b|-)/i, "Command"],
  [/\bphi-?\d/i, "Phi"],
];

/** The model's family: the provider's own (Bedrock: the vendor), else one named from its id or label. */
export function modelFamily(m: Model): string | undefined {
  if (m.family) return m.family;
  const text = `${m.id} ${m.label ?? ""}`;
  for (const [re, name] of FAMILY_RULES) if (re.test(text)) return name;
  return undefined;
}

/** The provider's own default row, and Auto: always listed first. */
export function isTopRow(m: Model): boolean {
  return m.isDefault === true || m.id.toLowerCase() === "auto";
}

export interface ModelGroup {
  /** Stable key for expand state ("" for an unheaded list). */
  key: string;
  /** Header text; undefined for a provider whose models form no families. */
  title?: string;
  /** The rows shown now. */
  models: Model[];
  /** Rows in the group. */
  total: number;
  /** Rows behind "Show N more". */
  hidden: number;
}

export interface GroupedModels {
  top: Model[];
  groups: ModelGroup[];
}

/**
 * D5: the provider's default row and Auto first; then each family with
 * MIN_FAMILY or more models under its own header, in the order the provider
 * lists them, showing GROUP_PREVIEW rows and "Show N more"; the rest under
 * Other. A provider with no families is one plain list. A group is shown whole
 * when it is expanded, when only one row would be hidden, or when it holds the
 * selected model, so the current pick is always on screen.
 */
export function groupModels(models: readonly Model[], opts: { expanded?: ReadonlySet<string>; selected?: string } = {}): GroupedModels {
  const top = models.filter(isTopRow).sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)));
  const rest = models.filter((m) => !isTopRow(m));
  // Map keeps first-appearance order, which is the order the provider lists them.
  const byFamily = new Map<string, Model[]>();
  for (const m of rest) {
    const f = modelFamily(m) ?? "";
    const list = byFamily.get(f);
    if (list) list.push(m);
    else byFamily.set(f, [m]);
  }
  const families = [...byFamily.keys()].filter((f) => f !== "" && byFamily.get(f)!.length >= MIN_FAMILY);
  if (families.length === 0) {
    return { top, groups: rest.length > 0 ? [{ key: "", models: rest, total: rest.length, hidden: 0 }] : [] };
  }
  const headed = new Set(families);
  const other = rest.filter((m) => !headed.has(modelFamily(m) ?? ""));
  const raw: { key: string; title: string; all: Model[] }[] = families.map((f) => ({ key: f, title: f, all: byFamily.get(f)! }));
  if (other.length > 0) raw.push({ key: "other", title: "Other", all: other });
  const groups = raw.map(({ key, title, all }): ModelGroup => {
    const whole = opts.expanded?.has(key) === true || all.length <= GROUP_PREVIEW + 1 || all.slice(GROUP_PREVIEW).some((m) => m.id === opts.selected);
    const shown = whole ? all : all.slice(0, GROUP_PREVIEW);
    return { key, title, models: shown, total: all.length, hidden: all.length - shown.length };
  });
  return { top, groups };
}

/** One provider's rows, for search and the Favourites / Recent views. */
export interface ProviderModels {
  provider: string;
  label: string;
  models: Model[];
}

/** The search words, lower case ("son 4.5" -> ["son", "4.5"]). */
export function queryTokens(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every word appears somewhere in the model's id, label, family or provider name. */
export function modelMatches(m: Model, providerLabel: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = `${m.id} ${m.label ?? ""} ${modelFamily(m) ?? ""} ${providerLabel}`.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

/** D6: every provider's matching rows, word by word, grouped by provider; providers with no match are left out. */
export function searchModels(lists: readonly ProviderModels[], query: string): ProviderModels[] {
  const tokens = queryTokens(query);
  return lists
    .map((l) => ({ ...l, models: l.models.filter((m) => modelMatches(m, l.label, tokens)) }))
    .filter((l) => l.models.length > 0);
}

export type ModelQueryResult =
  | { kind: "pick"; provider: string; model: string }
  | { kind: "several"; count: number }
  | { kind: "none" };

/**
 * D16: what `/model <words>` does. An exact id or label on the current
 * provider is picked; else an exact id or label on exactly one provider; else
 * the search: one match is picked, several open the picker, none says so.
 */
export function resolveModelQuery(lists: readonly ProviderModels[], current: string | undefined, query: string): ModelQueryResult {
  const q = query.trim().toLowerCase();
  if (!q) return { kind: "none" };
  const exact = (m: Model) => m.id.toLowerCase() === q || (m.label ?? "").toLowerCase() === q;
  const here = lists.find((l) => l.provider === current)?.models.find(exact);
  if (here && current) return { kind: "pick", provider: current, model: here.id };
  const exacts = lists.flatMap((l) => l.models.filter(exact).map((m) => ({ provider: l.provider, model: m.id })));
  if (exacts.length === 1) return { kind: "pick", ...exacts[0]! };
  const found = searchModels(lists, query).flatMap((l) => l.models.map((m) => ({ provider: l.provider, model: m.id })));
  if (found.length === 1) return { kind: "pick", ...found[0]! };
  return found.length > 1 ? { kind: "several", count: found.length } : { kind: "none" };
}

/** A typed id the picker may offer as "Use <id>" on a provider whose list does not carry it. */
export function plausibleModelId(text: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,199}$/.test(text.trim());
}

/* ------------------------------------------------------------------ *
 * Badges and short texts
 * ------------------------------------------------------------------ */

/** Kiro's baseline: Auto costs 1.0 credit per unit; every other rate is relative to it. */
export const CREDIT_BASELINE = 1;

/**
 * A credit multiplier the way Kiro publishes its rates: at least one decimal,
 * at most two (1 -> "1.0x", 2.2 -> "2.2x", 0.06 -> "0.06x"). A rate below
 * 0.005 keeps one significant digit, so a cheap model never reads "0x" (free).
 */
export function formatMultiplier(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (rounded === 0) return `${Number(value.toPrecision(1))}x`;
  const oneDecimal = Math.round(rounded * 10) / 10 === rounded;
  return `${rounded.toFixed(oneDecimal ? 1 : 2)}x`;
}

/** The badge's tint: cheaper than Auto, about the same (up to 1.5x), or dearer (the bands Kiro Crew uses). */
export function costTier(value: number): "budget" | "standard" | "premium" {
  if (value < CREDIT_BASELINE) return "budget";
  return value > 1.5 ? "premium" : "standard";
}

/** A context window in short form: 1000000 -> "1M", 200000 -> "200K", 8192 -> "8K". */
export function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) || m >= 10 ? Math.round(m) : Math.round(m * 10) / 10}M`;
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

/** How long ago a list was read ("just now", "40 s ago", "3 min ago", "2 h ago"). */
export function formatAge(ms: number): string {
  if (ms < 5_000) return "just now";
  if (ms < 60_000) return `${Math.floor(ms / 1000)} s ago`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} min ago`;
  return `${Math.floor(ms / 3_600_000)} h ago`;
}

/** The row's text: its label, else its id. */
export function modelText(m: Model | undefined, id?: string): string {
  // The demo AI's ids ("mock-small") never show raw, even before its list loads.
  return m?.label ?? demoModelName(m?.id ?? id) ?? m?.id ?? id ?? "";
}

/* ------------------------------------------------------------------ *
 * What the picker lists, in order
 * ------------------------------------------------------------------ */

/** The rail's choice: one provider's models, or the Favourites / Recent picks across providers. */
export type PickerView = { kind: "provider"; provider: string } | { kind: "favourites" } | { kind: "recent" };

export interface PickerRow {
  /** Unique within the picker (provider, model id, and the typed row). */
  key: string;
  provider: string;
  providerLabel: string;
  model: string;
  /** The provider's row, when its list carries the model. */
  m?: Model;
  /** "Use <typed id>": a model id the list does not carry. */
  typed?: true;
}

export interface PickerSection {
  key: string;
  title?: string;
  /** Models in the group (shown in the header). */
  count?: number;
  rows: PickerRow[];
  /** "Show N more": the expand key and how many rows it reveals. */
  more?: { key: string; hidden: number; title: string };
}

/** The key "Show N more" stores for one provider's group. */
export function groupExpandKey(provider: string, group: string): string {
  return `${provider}\u0000${group}`;
}

function rowFor(lists: readonly ProviderModels[], ref: ModelRef): PickerRow {
  const list = lists.find((l) => l.provider === ref.provider);
  const m = list?.models.find((x) => x.id === ref.model);
  return { key: `${ref.provider}\u0000${ref.model}`, provider: ref.provider, providerLabel: list?.label ?? ref.provider, model: ref.model, ...(m ? { m } : {}) };
}

/**
 * The picker's sections, top to bottom, for what the rail and the search box
 * say. Search covers every provider, one section each, and adds "Use <id>" on
 * the chosen provider when the typed text looks like an id its list does not
 * carry (a provider that lists no models can still be used).
 */
export function buildPickerSections(input: {
  lists: readonly ProviderModels[];
  view: PickerView;
  query: string;
  prefs: PickerPrefs;
  expanded: ReadonlySet<string>;
  selected?: ModelRef | undefined;
  /** The provider "Use <id>" applies to while searching (the rail's provider, else the pane's). */
  typedTarget?: string | undefined;
  /**
   * D11: the selected model is a pick its provider's fresh list no longer
   * carries (pickIsMissing): it is listed first on that provider, so the pick
   * stays visible with its reason instead of silently disappearing.
   */
  selectedMissing?: boolean;
}): PickerSection[] {
  const { lists, view, prefs } = input;
  const q = input.query.trim();
  if (q) {
    const out: PickerSection[] = searchModels(lists, q).map((l) => ({
      key: l.provider,
      title: l.label,
      count: l.models.length,
      rows: l.models.map((m) => rowFor(lists, { provider: l.provider, model: m.id })),
    }));
    const target = input.typedTarget ? lists.find((l) => l.provider === input.typedTarget) : undefined;
    if (target && plausibleModelId(q) && !target.models.some((m) => m.id === q)) {
      out.push({ key: "typed", rows: [{ key: `typed\u0000${target.provider}`, provider: target.provider, providerLabel: target.label, model: q, typed: true }] });
    }
    return out;
  }
  if (view.kind === "favourites") return prefs.favourites.length > 0 ? [{ key: "favourites", rows: prefs.favourites.map((r) => rowFor(lists, r)) }] : [];
  if (view.kind === "recent") return prefs.recent.length > 0 ? [{ key: "recent", rows: prefs.recent.map((r) => rowFor(lists, r)) }] : [];
  const list = lists.find((l) => l.provider === view.provider);
  if (!list || list.models.length === 0) return [];
  const prefix = groupExpandKey(view.provider, "");
  const expanded = new Set([...input.expanded].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length)));
  const grouped = groupModels(list.models, { expanded, selected: input.selected?.provider === view.provider ? input.selected.model : undefined });
  const toRows = (models: readonly Model[]) => models.map((m) => rowFor(lists, { provider: view.provider, model: m.id }));
  const out: PickerSection[] = [];
  if (input.selectedMissing && input.selected?.provider === view.provider && !list.models.some((m) => m.id === input.selected!.model)) {
    out.push({ key: "missing", rows: [rowFor(lists, input.selected)] });
  }
  if (grouped.top.length > 0) out.push({ key: "top", rows: toRows(grouped.top) });
  for (const g of grouped.groups) {
    out.push({
      key: g.key || "all",
      ...(g.title ? { title: g.title, count: g.total } : {}),
      rows: toRows(g.models),
      ...(g.hidden > 0 ? { more: { key: groupExpandKey(view.provider, g.key), hidden: g.hidden, title: g.title ?? "" } } : {}),
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Provider names, marks and list status texts
 * ------------------------------------------------------------------ */

const CLI_NAMES: Readonly<Record<string, string>> = { kiro: "Kiro CLI", claude: "Claude Code", codex: "Codex CLI", antigravity: "Antigravity CLI" };
const TYPE_NAMES: Readonly<Record<string, string>> = { bedrock: "Bedrock", anthropic: "Anthropic", mock: DEMO_AI_NAME, "openai-compatible": "OpenAI-compatible" };

/**
 * A provider's short name on the chip and in the rail: a CLI entry named after
 * its CLI reads as that CLI ("Kiro CLI"), an entry named after its type reads
 * as the service ("Bedrock"), and any other name is the user's own.
 */
export function providerDisplayName(name: string, pc: { type?: string; cli?: string } | undefined): string {
  if (pc?.type === "cli" && pc.cli && name === pc.cli) return CLI_NAMES[pc.cli] ?? name;
  if (pc?.type && name === pc.type) return TYPE_NAMES[pc.type] ?? name;
  if (name === "openai" && pc?.type === "openai-compatible") return "OpenAI";
  return name;
}

/** Six fixed tints for provider marks; the same name always gets the same one. */
export const PROVIDER_HUES = 6;

export function providerHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % PROVIDER_HUES;
}

/** The letter on a provider's mark. */
export function providerInitial(label: string): string {
  const ch = label.trim().match(/[A-Za-z0-9]/)?.[0];
  return ch ? ch.toUpperCase() : "?";
}

export type ListTone = "ok" | "warn" | "error" | "loading" | "idle";

/** The dot beside a provider in the rail. */
export function listTone(l: ModelListState | undefined): ListTone {
  if (!l || l.status === undefined) return l?.loading ? "loading" : "idle";
  if (l.status === "signed-out" || (l.status === "error" && l.models.length === 0)) return "error";
  if (!listIsGood(l)) return "warn";
  return "ok";
}

function countText(n: number): string {
  return n === 1 ? "1 model" : `${n} models`;
}

/** The rail's second line for a provider. */
export function listSummary(l: ModelListState | undefined): string {
  if (!l || l.status === undefined) return l?.loading ? "Loading models..." : "Not loaded yet";
  if (l.stale) return `${countText(l.models.length)}, may be out of date`;
  switch (l.status) {
    case "live":
    case "cached":
      return `${countText(l.models.length)}, ready`;
    case "signed-out":
      return "Sign-in needed";
    case "fallback":
      return "Default model only";
    case "error":
      return "Could not load models";
  }
}

export interface ListNotice {
  tone: "warn" | "error";
  title: string;
  body?: string;
  /** A command to copy (a CLI's sign-in command). */
  command?: string;
}

/** The notice above a provider's rows, when its list is not a fresh, good one. */
export function listNotice(l: ModelListState | undefined, providerLabel: string): ListNotice | undefined {
  if (!l || l.status === undefined || listIsGood(l)) return undefined;
  if (l.stale) return { tone: "warn", title: "This list may be out of date.", ...(l.detail ? { body: l.detail } : {}) };
  switch (l.status) {
    case "signed-out":
      return {
        tone: "error",
        title: `${providerLabel} isn't signed in.`,
        body: l.command
          ? `Only its default model can be offered. Run ${l.command} in a terminal on the computer running Vault Studio, then Retry.`
          : `Only its default model can be offered. ${l.detail ?? ""}`.trim(),
        ...(l.command ? { command: l.command } : {}),
      };
    case "fallback":
      return { tone: "warn", title: "Only its default model is offered.", ...(l.detail ? { body: l.detail } : {}) };
    case "error":
      return { tone: "error", title: `Couldn't load ${providerLabel}'s models.`, ...(l.detail ? { body: l.detail } : {}) };
    default:
      return undefined;
  }
}

/* ------------------------------------------------------------------ *
 * Favourites, recent and last-used picks (this browser)
 * ------------------------------------------------------------------ */

export interface ModelRef {
  provider: string;
  model: string;
}

export interface PickerPrefs {
  favourites: ModelRef[];
  /** Newest first. */
  recent: ModelRef[];
  /** The model last picked on each provider (D11: restored when switching back). */
  lastUsed: Record<string, string>;
}

export const EMPTY_PICKER_PREFS: PickerPrefs = { favourites: [], recent: [], lastUsed: {} };

const sameRef = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.model === b.model;

function refsFrom(raw: unknown, max: number): ModelRef[] {
  if (!Array.isArray(raw)) return [];
  const out: ModelRef[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const { provider, model } = r as { provider?: unknown; model?: unknown };
    if (typeof provider !== "string" || typeof model !== "string" || !provider || !model || provider.length > 100 || model.length > 300) continue;
    const ref = { provider, model };
    if (!out.some((x) => sameRef(x, ref))) out.push(ref);
    if (out.length >= max) break;
  }
  return out;
}

/** The stored picks; a missing, unreadable or malformed entry gives empty lists, never a throw. */
export function readPickerPrefs(storage: Pick<Storage, "getItem"> | undefined): PickerPrefs {
  let raw: string | null;
  try {
    raw = storage?.getItem(PICKER_PREFS_KEY) ?? null;
  } catch {
    return EMPTY_PICKER_PREFS; // storage blocked
  }
  if (!raw) return EMPTY_PICKER_PREFS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return EMPTY_PICKER_PREFS;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_PICKER_PREFS;
  const p = parsed as { favourites?: unknown; recent?: unknown; lastUsed?: unknown };
  const lastUsed: Record<string, string> = {};
  if (p.lastUsed && typeof p.lastUsed === "object" && !Array.isArray(p.lastUsed)) {
    for (const [k, v] of Object.entries(p.lastUsed as Record<string, unknown>).slice(0, 50)) {
      if (typeof v === "string" && v && v.length <= 300 && k.length <= 100) lastUsed[k] = v;
    }
  }
  return { favourites: refsFrom(p.favourites, MAX_FAVOURITES), recent: refsFrom(p.recent, MAX_RECENT), lastUsed };
}

/** Save the picks; a blocked or full storage just means they won't stick. */
export function writePickerPrefs(storage: Pick<Storage, "setItem"> | undefined, prefs: PickerPrefs): void {
  try {
    storage?.setItem(PICKER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage blocked or full */
  }
}

export function isFavourite(prefs: PickerPrefs, ref: ModelRef): boolean {
  return prefs.favourites.some((f) => sameRef(f, ref));
}

/** Star or unstar a model; a new favourite goes last, as the user's own order. */
export function toggleFavourite(prefs: PickerPrefs, ref: ModelRef): PickerPrefs {
  const on = isFavourite(prefs, ref);
  const favourites = on ? prefs.favourites.filter((f) => !sameRef(f, ref)) : [...prefs.favourites, ref].slice(-MAX_FAVOURITES);
  return { ...prefs, favourites };
}

/** A pick: first in Recent, and the model this provider comes back to. */
export function recordPick(prefs: PickerPrefs, ref: ModelRef): PickerPrefs {
  return {
    ...prefs,
    recent: [ref, ...prefs.recent.filter((r) => !sameRef(r, ref))].slice(0, MAX_RECENT),
    lastUsed: { ...prefs.lastUsed, [ref.provider]: ref.model },
  };
}
