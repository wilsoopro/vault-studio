/**
 * web/src/lib/drafts.test.ts — chat drafts: storage reading and pruning, the
 * pane-switch move rules, and what gets saved.
 */
import { describe, expect, it } from "vitest";
import {
  CREATING_CHAT,
  DRAFTS_STORAGE_KEY,
  DRAFT_MAX_AGE_MS,
  MAX_DRAFTS,
  MAX_DRAFT_CHARS,
  NEW_CHAT_DRAFT,
  collectDraftTexts,
  draftTexts,
  nextStoredDrafts,
  readStoredDrafts,
  stashDraft,
  switchPaneDraft,
  writeStoredDrafts,
} from "./drafts";

function memory(initial?: string): Storage & { data: Record<string, string> } {
  const data: Record<string, string> = initial === undefined ? {} : { [DRAFTS_STORAGE_KEY]: initial };
  return {
    data,
    get length() {
      return Object.keys(data).length;
    },
    clear: () => Object.keys(data).forEach((k) => delete data[k]),
    getItem: (k) => (k in data ? data[k]! : null),
    key: (i) => Object.keys(data)[i] ?? null,
    removeItem: (k) => void delete data[k],
    setItem: (k, v) => void (data[k] = String(v)),
  };
}

describe("readStoredDrafts", () => {
  it("reads well-formed entries and skips the rest", () => {
    const raw = JSON.stringify({ a: { text: "hello", at: 5 }, b: { text: "  ", at: 5 }, c: { text: 3, at: 5 }, d: "x", e: { text: "ok", at: "now" } });
    expect(readStoredDrafts(memory(raw))).toEqual({ a: { text: "hello", at: 5 } });
  });

  it("never throws on bad JSON, a non-object, or blocked storage", () => {
    expect(readStoredDrafts(memory("{not json"))).toEqual({});
    expect(readStoredDrafts(memory("[1,2]"))).toEqual({});
    expect(readStoredDrafts(undefined)).toEqual({});
    const blocked = { getItem: () => { throw new Error("SecurityError"); } };
    expect(readStoredDrafts(blocked)).toEqual({});
  });
});

describe("nextStoredDrafts", () => {
  it("keeps the time of an unchanged draft and stamps a changed one", () => {
    const next = nextStoredDrafts({ a: { text: "same", at: 10 }, b: { text: "old", at: 10 } }, { a: "same", b: "new" }, 99);
    expect(next).toEqual({ a: { text: "same", at: 10 }, b: { text: "new", at: 99 } });
  });

  it("drops blank, oversized and expired drafts and keys no longer present", () => {
    const now = DRAFT_MAX_AGE_MS + 1000;
    const next = nextStoredDrafts({ old: { text: "stale", at: 0 }, gone: { text: "x", at: now } }, { blank: "   ", big: "x".repeat(MAX_DRAFT_CHARS + 1), old: "stale", fresh: "hi" }, now);
    expect(Object.keys(next)).toEqual(["fresh"]);
  });

  it("keeps only the most recently edited MAX_DRAFTS", () => {
    const previous: Record<string, { text: string; at: number }> = {};
    const texts: Record<string, string> = {};
    for (let i = 0; i < MAX_DRAFTS + 5; i++) {
      previous[`s${i}`] = { text: `t${i}`, at: i };
      texts[`s${i}`] = `t${i}`;
    }
    const next = nextStoredDrafts(previous, texts, MAX_DRAFTS + 5);
    expect(Object.keys(next)).toHaveLength(MAX_DRAFTS);
    expect(next.s0).toBeUndefined();
    expect(next[`s${MAX_DRAFTS + 4}`]).toBeDefined();
  });
});

describe("writeStoredDrafts", () => {
  it("writes the map, removes the key when empty, and ignores a full storage", () => {
    const s = memory();
    writeStoredDrafts(s, { a: { text: "x", at: 1 } });
    expect(JSON.parse(s.data[DRAFTS_STORAGE_KEY]!)).toEqual({ a: { text: "x", at: 1 } });
    writeStoredDrafts(s, {});
    expect(s.data[DRAFTS_STORAGE_KEY]).toBeUndefined();
    const full = { setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => undefined };
    expect(() => writeStoredDrafts(full, { a: { text: "x", at: 1 } })).not.toThrow();
  });

  it("round-trips through readStoredDrafts and draftTexts", () => {
    const s = memory();
    writeStoredDrafts(s, { a: { text: "x", at: 1 } });
    expect(draftTexts(readStoredDrafts(s))).toEqual({ a: "x" });
  });
});

describe("switchPaneDraft", () => {
  it("stashes the leaving chat's draft and loads the entering chat's", () => {
    const r = switchPaneDraft({ b: "for b" }, "a", "b", "for a");
    expect(r).toEqual({ box: "for b", stash: { a: "for a" } });
  });

  it("an empty box removes the leaving chat's stashed draft", () => {
    expect(switchPaneDraft({ a: "stale" }, "a", "b", "")).toEqual({ box: "", stash: {} });
  });

  it("text typed into an empty pane comes along into a chat with no draft", () => {
    expect(switchPaneDraft({}, undefined, "b", "typed first")).toEqual({ box: "typed first", stash: {} });
  });

  it("...but a chat with its own draft keeps it, and the typed text waits as the new-chat draft", () => {
    expect(switchPaneDraft({ b: "b's draft" }, undefined, "b", "typed first")).toEqual({ box: "b's draft", stash: { [NEW_CHAT_DRAFT]: "typed first" } });
  });

  it("a pane that becomes empty shows the new-chat draft", () => {
    expect(switchPaneDraft({ [NEW_CHAT_DRAFT]: "waiting" }, "a", undefined, "a's text")).toEqual({ box: "waiting", stash: { a: "a's text" } });
  });

  it("re-opening the chat a pane already shows changes nothing", () => {
    expect(switchPaneDraft({ a: "x" }, "a", "a", "box")).toEqual({ box: "box", stash: { a: "x" } });
  });

  it("an empty pane with an empty box opening a chat keeps the waiting new-chat draft", () => {
    expect(switchPaneDraft({ [NEW_CHAT_DRAFT]: "waiting", b: "for b" }, undefined, "b", "")).toEqual({ box: "for b", stash: { [NEW_CHAT_DRAFT]: "waiting" } });
  });
});

describe("stashDraft", () => {
  it("keeps text and removes a blank", () => {
    expect(stashDraft({}, "a", "x")).toEqual({ a: "x" });
    expect(stashDraft({ a: "x" }, "a", "  ")).toEqual({});
  });
});

describe("collectDraftTexts", () => {
  it("overlays each pane's box on the stash", () => {
    expect(collectDraftTexts({ a: "stashed", c: "other" }, [{ sessionId: "a", draft: "live" }, { sessionId: "b", draft: "" }])).toEqual({ a: "live", b: "", c: "other" });
  });

  it("an empty box in an empty pane keeps the stashed new-chat draft; a typed one replaces it", () => {
    expect(collectDraftTexts({ [NEW_CHAT_DRAFT]: "kept" }, [{ draft: "" }])).toEqual({ [NEW_CHAT_DRAFT]: "kept" });
    expect(collectDraftTexts({ [NEW_CHAT_DRAFT]: "old" }, [{ draft: "new" }])).toEqual({ [NEW_CHAT_DRAFT]: "new" });
  });

  it("two panes on one chat: the box with text wins", () => {
    expect(collectDraftTexts({}, [{ sessionId: "a", draft: "" }, { sessionId: "a", draft: "text" }])).toEqual({ a: "text" });
    expect(collectDraftTexts({}, [{ sessionId: "a", draft: "text" }, { sessionId: "a", draft: "" }])).toEqual({ a: "text" });
  });

  it("a pane still opening a chat saves its box under that chat", () => {
    expect(collectDraftTexts({ a: "a's draft" }, [{ sessionId: "a", opening: "b", draft: "typed for b" }])).toEqual({ a: "a's draft", b: "typed for b" });
    expect(collectDraftTexts({}, [{ opening: "b", draft: "" }])).toEqual({ b: "" });
  });

  it("a box whose new chat is still being created saves as the new-chat draft", () => {
    expect(collectDraftTexts({}, [{ sessionId: "a", opening: CREATING_CHAT, draft: "first words" }])).toEqual({ [NEW_CHAT_DRAFT]: "first words" });
    expect(collectDraftTexts({ [NEW_CHAT_DRAFT]: "kept" }, [{ opening: CREATING_CHAT, draft: "" }])).toEqual({ [NEW_CHAT_DRAFT]: "kept" });
  });
});
