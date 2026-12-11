/**
 * web/src/lib/model-picker.test.ts — the model picker's rules (design
 * 2026-12-11): how a list survives a failed read, grouping and search over
 * a full-size Kiro listing (26 rows), the badges, the status texts, and the
 * picks kept in this browser.
 */
import { describe, expect, it } from "vitest";
import type { Model, ModelListResponse } from "@shared/types";
import {
  EMPTY_PICKER_PREFS,
  MAX_RECENT,
  PICKER_PREFS_KEY,
  buildPickerSections,
  costTier,
  formatAge,
  formatContext,
  formatMultiplier,
  groupModels,
  isFavourite,
  listIsGood,
  listNeedsRetry,
  listNotice,
  listSummary,
  listTone,
  modelFamily,
  nextModelList,
  pickIsMissing,
  plausibleModelId,
  providerDisplayName,
  providerHue,
  providerInitial,
  readPickerPrefs,
  recordPick,
  resolveModelQuery,
  searchModels,
  toggleFavourite,
  writePickerPrefs,
  type ModelListState,
  type ProviderModels,
} from "./model-picker";

/** A 26-row Kiro listing (the default row plus 25 models with credit rates), as the server sends it. */
const KIRO_RATES: [string, number][] = [
  ["auto", 1], ["preview-large", 1.2], ["claude-opus-5.5", 2], ["claude-sonnet-5.5", 1.3], ["claude-haiku-5.5", 0.06],
  ["gpt-5.6-sol", 4.4], ["gpt-5.6-terra", 2.2], ["gpt-5.6-luna", 0.6], ["grok-4.7", 2.7], ["kimi-k3", 2.4],
  ["claude-opus-5", 2.2], ["claude-sonnet-5", 1.3], ["claude-opus-4.8", 2.2], ["claude-opus-4.7", 2.2], ["claude-sonnet-4.6", 1.3],
  ["claude-opus-4.5", 2.2], ["claude-sonnet-4.5", 1.3], ["claude-fable-5.2", 6], ["claude-haiku-4.5", 0.4], ["deepseek-3.2", 0.25],
  ["minimax-m2.5", 0.25], ["minimax-m2.1", 0.15], ["glm-5", 0.5], ["qwen3-coder-next", 0.05], ["tiny-beta-1m", 0.01],
];
const KIRO: Model[] = [
  { id: "default", label: "Kiro CLI (its own default model)", provider: "cli:kiro", isDefault: true },
  ...KIRO_RATES.map(([id, creditMultiplier]): Model => ({ id, label: id, provider: "cli:kiro", creditMultiplier })),
];
const MOCK: Model[] = [
  { id: "mock-small", label: "Mock Small" },
  { id: "mock-large", label: "Mock Large" },
];
const LISTS: ProviderModels[] = [
  { provider: "kiro", label: "Kiro CLI", models: KIRO },
  { provider: "mock", label: "Mock", models: MOCK },
];

const live = (models: Model[], at = 1000): ModelListResponse => ({ models, status: "live", fetchedAt: at });

describe("nextModelList: a failed read never empties the picker", () => {
  it("a good answer replaces the list", () => {
    const l = nextModelList(undefined, live(KIRO, 500), 600);
    expect(l).toEqual({ models: KIRO, status: "live", fetchedAt: 500, checkedAt: 600, loading: false, stale: false });
    expect(listIsGood(l)).toBe(true);
    expect(listNeedsRetry(l)).toBe(false);
  });

  it("a failure after a good list keeps it, marked stale, with the reason", () => {
    const good = nextModelList(undefined, live(KIRO, 500), 600);
    const failed = nextModelList(good, { models: [{ id: "default" }], status: "signed-out", detail: "Kiro CLI is not signed in.", command: "kiro-cli login" }, 9000);
    expect(failed.models).toBe(KIRO);
    expect(failed).toMatchObject({ status: "signed-out", stale: true, fetchedAt: 500, checkedAt: 9000, detail: "Kiro CLI is not signed in.", command: "kiro-cli login" });
    expect(listIsGood(failed)).toBe(false);
    expect(listNeedsRetry(failed)).toBe(true);
    // The next good read clears every trace of the failure.
    const healed = nextModelList(failed, live(MOCK, 9500), 9600);
    expect(healed).toEqual({ models: MOCK, status: "live", fetchedAt: 9500, checkedAt: 9600, loading: false, stale: false });
  });

  it("with no good list yet, the failed answer is shown as it is", () => {
    const l = nextModelList(undefined, { models: [], status: "error", detail: "expired token" }, 10);
    expect(l).toEqual({ models: [], status: "error", detail: "expired token", checkedAt: 10, loading: false, stale: false });
  });

  it("replace (provider settings changed) drops the old list on a failure", () => {
    const good = nextModelList(undefined, live(KIRO), 1);
    const l = nextModelList(good, { models: [], status: "error", detail: "bad key" }, 2, true);
    expect(l.models).toEqual([]);
    expect(l.stale).toBe(false);
  });

  it("a saved pick is 'missing' only when a fresh, good list lacks it", () => {
    const good = nextModelList(undefined, live(KIRO), 1);
    expect(pickIsMissing(good, "claude-opus-4.1")).toBe(true);
    expect(pickIsMissing(good, "claude-opus-5.5")).toBe(false);
    expect(pickIsMissing(good, undefined)).toBe(false);
    const stale = nextModelList(good, { models: [], status: "error" }, 2);
    expect(pickIsMissing(stale, "claude-opus-4.1")).toBe(false);
    expect(pickIsMissing(undefined, "x")).toBe(false);
  });
});

describe("families, grouping and search", () => {
  it("names families from Kiro's ids, and a provider's own family wins", () => {
    expect(modelFamily({ id: "claude-sonnet-5.5" })).toBe("Claude");
    expect(modelFamily({ id: "opus", label: "Opus" })).toBe("Claude");
    expect(modelFamily({ id: "gpt-5.6-luna" })).toBe("GPT");
    expect(modelFamily({ id: "o4-mini" })).toBe("GPT");
    expect(modelFamily({ id: "nova-lite-v1" })).toBe("Nova");
    expect(modelFamily({ id: "preview-large" })).toBeUndefined();
    expect(modelFamily({ id: "qwen3-coder-next" })).toBe("Qwen");
    expect(modelFamily({ id: "us.anthropic.claude-x", family: "Anthropic" })).toBe("Anthropic");
  });

  it("groups the real Kiro list: default and Auto first, Claude 12, GPT 3, Other 9", () => {
    const g = groupModels(KIRO);
    expect(g.top.map((m) => m.id)).toEqual(["default", "auto"]);
    expect(g.groups.map((x) => [x.title, x.total, x.models.length, x.hidden])).toEqual([
      ["Claude", 12, 3, 9],
      ["GPT", 3, 3, 0],
      ["Other", 9, 3, 6],
    ]);
    expect(g.groups[0]!.models.map((m) => m.id)).toEqual(["claude-opus-5.5", "claude-sonnet-5.5", "claude-haiku-5.5"]);
    // Every row is in exactly one place.
    expect(g.top.length + g.groups.reduce((n, x) => n + x.total, 0)).toBe(26);
  });

  it("an expanded group, or one holding the current pick, is shown whole", () => {
    expect(groupModels(KIRO, { expanded: new Set(["Claude"]) }).groups[0]!.hidden).toBe(0);
    const sel = groupModels(KIRO, { selected: "claude-haiku-4.5" });
    expect(sel.groups[0]!.models.map((m) => m.id)).toContain("claude-haiku-4.5");
    expect(sel.groups[0]!.hidden).toBe(0);
  });

  it("a provider with no families is one plain list", () => {
    expect(groupModels(MOCK)).toEqual({ top: [], groups: [{ key: "", models: MOCK, total: 2, hidden: 0 }] });
    expect(groupModels([])).toEqual({ top: [], groups: [] });
  });

  it("search matches word by word, across providers", () => {
    expect(searchModels(LISTS, "son 4.5").map((l) => [l.provider, l.models.map((m) => m.id)])).toEqual([["kiro", ["claude-sonnet-4.5"]]]);
    expect(searchModels(LISTS, "mock").map((l) => l.provider)).toEqual(["mock"]);
    expect(searchModels(LISTS, "SMALL")[0]!.models.map((m) => m.id)).toEqual(["mock-small"]);
    expect(searchModels(LISTS, "nothing-like-this")).toEqual([]);
  });

  it("/model: exact id on this provider, else one exact elsewhere, else a single match; several open the picker", () => {
    expect(resolveModelQuery(LISTS, "kiro", "claude-opus-5")).toEqual({ kind: "pick", provider: "kiro", model: "claude-opus-5" });
    expect(resolveModelQuery(LISTS, "kiro", "Mock Large")).toEqual({ kind: "pick", provider: "mock", model: "mock-large" });
    expect(resolveModelQuery(LISTS, "mock", "son 4.5")).toEqual({ kind: "pick", provider: "kiro", model: "claude-sonnet-4.5" });
    expect(resolveModelQuery(LISTS, "kiro", "sonnet")).toEqual({ kind: "several", count: 4 });
    expect(resolveModelQuery(LISTS, "kiro", "zzz")).toEqual({ kind: "none" });
    expect(resolveModelQuery(LISTS, "kiro", "  ")).toEqual({ kind: "none" });
  });

  it("only a plausible id is offered as 'Use <id>'", () => {
    expect(plausibleModelId("claude-x")).toBe(true);
    expect(plausibleModelId("ollama/qwen3:8b")).toBe(true);
    // A Bedrock profile ARN; the account part is built, so no account-id-shaped literal sits in the repo.
    expect(plausibleModelId(`arn:aws:bedrock:us-east-1:${"0".repeat(12)}:inference-profile/us.x`)).toBe(true);
    expect(plausibleModelId("two words")).toBe(false);
    expect(plausibleModelId("-flag")).toBe(false);
    expect(plausibleModelId("rm;ls")).toBe(false);
  });
});

describe("the picker's sections", () => {
  const base = { lists: LISTS, prefs: EMPTY_PICKER_PREFS, expanded: new Set<string>() };

  it("a provider view: top rows, then each group with its 'Show N more'", () => {
    const s = buildPickerSections({ ...base, view: { kind: "provider", provider: "kiro" }, query: "" });
    expect(s.map((x) => [x.key, x.title, x.rows.length, x.more?.hidden])).toEqual([
      ["top", undefined, 2, undefined],
      ["Claude", "Claude", 3, 9],
      ["GPT", "GPT", 3, undefined],
      ["other", "Other", 3, 6],
    ]);
    const open = buildPickerSections({ ...base, expanded: new Set([s[1]!.more!.key]), view: { kind: "provider", provider: "kiro" }, query: "" });
    expect(open[1]!.rows).toHaveLength(12);
    // Another provider's expand key does not open this one's group.
    const other = buildPickerSections({ ...base, expanded: new Set(["mock\u0000Claude"]), view: { kind: "provider", provider: "kiro" }, query: "" });
    expect(other[1]!.rows).toHaveLength(3);
  });

  it("search lists every provider's matches and offers the typed id on the chosen provider", () => {
    const s = buildPickerSections({ ...base, view: { kind: "provider", provider: "mock" }, query: "claude-x", typedTarget: "mock" });
    expect(s).toEqual([{ key: "typed", rows: [{ key: "typed\u0000mock", provider: "mock", providerLabel: "Mock", model: "claude-x", typed: true }] }]);
    // An id the list carries is a row, never a typed one.
    const exact = buildPickerSections({ ...base, view: { kind: "provider", provider: "mock" }, query: "mock-small", typedTarget: "mock" });
    expect(exact.map((x) => x.key)).toEqual(["mock"]);
  });

  it("a pick the fresh list no longer carries is listed first on its provider, never dropped", () => {
    const s = buildPickerSections({ ...base, view: { kind: "provider", provider: "mock" }, query: "", selected: { provider: "mock", model: "mock-xl" }, selectedMissing: true });
    expect(s[0]).toEqual({ key: "missing", rows: [{ key: "mock\u0000mock-xl", provider: "mock", providerLabel: "Mock", model: "mock-xl" }] });
    // Not on another provider's view, and not when the list does carry it.
    expect(buildPickerSections({ ...base, view: { kind: "provider", provider: "kiro" }, query: "", selected: { provider: "mock", model: "mock-xl" }, selectedMissing: true })[0]!.key).toBe("top");
    expect(buildPickerSections({ ...base, view: { kind: "provider", provider: "mock" }, query: "", selected: { provider: "mock", model: "mock-small" }, selectedMissing: true })[0]!.key).toBe("all");
  });

  it("favourites and recent list the picks across providers, keeping a pick its list no longer carries", () => {
    const prefs = recordPick(toggleFavourite(EMPTY_PICKER_PREFS, { provider: "kiro", model: "gone-model" }), { provider: "mock", model: "mock-large" });
    const fav = buildPickerSections({ ...base, prefs, view: { kind: "favourites" }, query: "" });
    expect(fav[0]!.rows.map((r) => [r.provider, r.model, Boolean(r.m)])).toEqual([["kiro", "gone-model", false]]);
    const recent = buildPickerSections({ ...base, prefs, view: { kind: "recent" }, query: "" });
    expect(recent[0]!.rows.map((r) => [r.providerLabel, r.m?.label])).toEqual([["Mock", "Mock Large"]]);
    expect(buildPickerSections({ ...base, view: { kind: "favourites" }, query: "" })).toEqual([]);
  });
});

describe("badges and short texts", () => {
  it("formats credit rates the way Kiro publishes them", () => {
    expect([1, 1.3, 2, 2.2, 4.4, 0.6, 0.25, 0.06, 0.05, 0.01, 2.25, 6].map(formatMultiplier)).toEqual([
      "1.0x", "1.3x", "2.0x", "2.2x", "4.4x", "0.6x", "0.25x", "0.06x", "0.05x", "0.01x", "2.25x", "6.0x",
    ]);
    // Never "0x" (that reads as free).
    expect(formatMultiplier(0.001)).toBe("0.001x");
  });

  it("tints by cost against Auto", () => {
    expect([0.06, 1, 1.3, 1.5, 2.2].map(costTier)).toEqual(["budget", "standard", "standard", "standard", "premium"]);
  });

  it("shortens context windows and ages", () => {
    expect([1_000_000, 1_048_576, 200_000, 128_000, 8192, 500].map(formatContext)).toEqual(["1M", "1M", "200K", "128K", "8K", "500"]);
    expect([1000, 40_000, 180_000, 7_200_000].map(formatAge)).toEqual(["just now", "40 s ago", "3 min ago", "2 h ago"]);
  });

  it("gives each provider a stable mark", () => {
    expect(providerHue("kiro")).toBe(providerHue("kiro"));
    for (const n of ["kiro", "bedrock", "mock", "anthropic", "ollama-local"]) expect(providerHue(n)).toBeGreaterThanOrEqual(0);
    expect(providerInitial("Kiro CLI")).toBe("K");
    expect(providerInitial(" ")).toBe("?");
    expect(providerDisplayName("kiro", { type: "cli", cli: "kiro" })).toBe("Kiro CLI");
    expect(providerDisplayName("claude-work", { type: "cli", cli: "claude" })).toBe("claude-work");
    expect(providerDisplayName("bedrock", { type: "bedrock" })).toBe("Bedrock");
    expect(providerDisplayName("openai", { type: "openai-compatible" })).toBe("OpenAI");
    expect(providerDisplayName("ollama", { type: "openai-compatible" })).toBe("ollama");
  });
});

describe("what the rail and the notice say", () => {
  const good: ModelListState = nextModelList(undefined, live(KIRO), 1);
  it("ready, loading, signed out, default only, failed, out of date", () => {
    expect([listTone(good), listSummary(good)]).toEqual(["ok", "26 models, ready"]);
    expect([listTone({ models: [], loading: true, stale: false }), listSummary({ models: [], loading: true, stale: false })]).toEqual(["loading", "Loading models..."]);
    const out = nextModelList(undefined, { models: [{ id: "default" }], status: "signed-out", detail: "Kiro CLI is not signed in. Run `kiro-cli login` in your own terminal.", command: "kiro-cli login" }, 2);
    expect([listTone(out), listSummary(out)]).toEqual(["error", "Sign-in needed"]);
    expect(listNotice(out, "Kiro CLI")).toEqual({
      tone: "error",
      title: "Kiro CLI isn't signed in.",
      body: "Only its default model can be offered. Run kiro-cli login in a terminal on the computer running Vault Studio, then Retry.",
      command: "kiro-cli login",
    });
    const fallback = nextModelList(undefined, { models: [{ id: "default" }], status: "fallback", detail: "Kiro CLI is not installed." }, 3);
    expect([listTone(fallback), listSummary(fallback), listNotice(fallback, "Kiro CLI")?.title]).toEqual(["warn", "Default model only", "Only its default model is offered."]);
    const failed = nextModelList(undefined, { models: [], status: "error", detail: "The security token included in the request is expired" }, 4);
    expect([listTone(failed), listSummary(failed), listNotice(failed, "Bedrock")]).toEqual(["error", "Could not load models", { tone: "error", title: "Couldn't load Bedrock's models.", body: "The security token included in the request is expired" }]);
    const stale = nextModelList(good, { models: [], status: "error", detail: "timed out" }, 5);
    expect([listTone(stale), listSummary(stale), listNotice(stale, "Kiro CLI")]).toEqual(["warn", "26 models, may be out of date", { tone: "warn", title: "This list may be out of date.", body: "timed out" }]);
    expect(listNotice(good, "Kiro CLI")).toBeUndefined();
    expect(listSummary(undefined)).toBe("Not loaded yet");
  });
});

describe("picks kept in this browser", () => {
  function memory(): Storage {
    const data = new Map<string, string>();
    return {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (k) => data.get(k) ?? null,
      key: (i) => [...data.keys()][i] ?? null,
      removeItem: (k) => void data.delete(k),
      setItem: (k, v) => void data.set(k, String(v)),
    };
  }

  it("round-trips, and a malformed or blocked store reads as empty", () => {
    const s = memory();
    const prefs = recordPick(toggleFavourite(EMPTY_PICKER_PREFS, { provider: "kiro", model: "claude-sonnet-5.5" }), { provider: "kiro", model: "auto" });
    writePickerPrefs(s, prefs);
    expect(readPickerPrefs(s)).toEqual(prefs);
    s.setItem(PICKER_PREFS_KEY, "{not json");
    expect(readPickerPrefs(s)).toEqual(EMPTY_PICKER_PREFS);
    s.setItem(PICKER_PREFS_KEY, JSON.stringify({ favourites: [{ provider: "kiro" }, "x", { provider: "a", model: "b" }, { provider: "a", model: "b" }], recent: 5, lastUsed: { kiro: 7, mock: "mock-small" } }));
    expect(readPickerPrefs(s)).toEqual({ favourites: [{ provider: "a", model: "b" }], recent: [], lastUsed: { mock: "mock-small" } });
    const blocked = { getItem: () => { throw new Error("blocked"); } };
    expect(readPickerPrefs(blocked)).toEqual(EMPTY_PICKER_PREFS);
    expect(() => writePickerPrefs({ setItem: () => { throw new Error("full"); } }, prefs)).not.toThrow();
  });

  it("a star toggles; a pick goes first in Recent (once) and is the provider's last-used model", () => {
    const ref = { provider: "kiro", model: "auto" };
    const on = toggleFavourite(EMPTY_PICKER_PREFS, ref);
    expect(isFavourite(on, ref)).toBe(true);
    expect(isFavourite(toggleFavourite(on, ref), ref)).toBe(false);
    let p = EMPTY_PICKER_PREFS;
    for (let i = 0; i < MAX_RECENT + 3; i++) p = recordPick(p, { provider: "kiro", model: `m${i}` });
    p = recordPick(p, { provider: "kiro", model: "m5" });
    expect(p.recent).toHaveLength(MAX_RECENT);
    expect(p.recent[0]).toEqual({ provider: "kiro", model: "m5" });
    expect(p.recent.filter((r) => r.model === "m5")).toHaveLength(1);
    expect(p.lastUsed).toEqual({ kiro: "m5" });
  });
});
