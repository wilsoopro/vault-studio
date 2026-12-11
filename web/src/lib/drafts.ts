/**
 * web/src/lib/drafts.ts — chat window UX: unsent message drafts, one per chat,
 * kept in this browser (localStorage) so a draft survives switching chats and
 * reloading the page. Pure helpers; the store (store.ts) calls them wherever a
 * pane changes the chat it shows.
 *
 * The store holds a "stash": the drafts of chats not shown in any pane. A
 * chat shown in a pane keeps its draft in that pane's box, and a draft typed
 * into an empty pane (no chat yet) is stashed under NEW_CHAT_DRAFT when the
 * pane opens a chat that has its own draft. Drafts never leave the browser.
 */

export const DRAFTS_STORAGE_KEY = "vault-studio.chat-drafts";
/** The stash key for a draft typed into an empty pane. A session id never contains ":" (server/store.ts validateSessionId). */
export const NEW_CHAT_DRAFT = ":new";
/** The chat a box belongs to while + New chat is still creating it (its id is not known yet). Saved as the new-chat draft. */
export const CREATING_CHAT = ":creating";
/** Drafts kept in storage, most recently edited first. */
export const MAX_DRAFTS = 50;
/** A longer draft (a pasted log, say) stays in memory only, so it cannot fill the browser's storage. */
export const MAX_DRAFT_CHARS = 100_000;
/** A draft not edited for this long is dropped from storage. */
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Saves to storage happen at most this long after a change. */
export const DRAFT_SAVE_DELAY_MS = 300;

export interface StoredDraft {
  readonly text: string;
  /** When the text last changed (epoch ms). */
  readonly at: number;
}
export type StoredDrafts = Readonly<Record<string, StoredDraft>>;
export type DraftTexts = Readonly<Record<string, string>>;

/** The stored drafts; a missing, unreadable or malformed entry is skipped, never thrown. */
export function readStoredDrafts(storage: Pick<Storage, "getItem"> | undefined): Record<string, StoredDraft> {
  let raw: string | null;
  try {
    raw = storage?.getItem(DRAFTS_STORAGE_KEY) ?? null;
  } catch {
    return {}; // storage blocked
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, StoredDraft> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const { text, at } = value as { text?: unknown; at?: unknown };
    if (typeof text !== "string" || !text.trim() || typeof at !== "number" || !Number.isFinite(at)) continue;
    out[key] = { text, at };
  }
  return out;
}

/** The texts of stored drafts, by key. */
export function draftTexts(stored: StoredDrafts): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, d] of Object.entries(stored)) out[key] = d.text;
  return out;
}

/**
 * The next stored map from the current texts (a blank text means no draft).
 * An unchanged text keeps its time; oversized and expired drafts are left
 * out; at most MAX_DRAFTS remain, the most recently edited.
 */
export function nextStoredDrafts(previous: StoredDrafts, texts: DraftTexts, now: number): Record<string, StoredDraft> {
  const entries: [string, StoredDraft][] = [];
  for (const [key, text] of Object.entries(texts)) {
    if (!text.trim() || text.length > MAX_DRAFT_CHARS) continue;
    const before = previous[key];
    const at = before && before.text === text ? before.at : now;
    if (now - at > DRAFT_MAX_AGE_MS) continue;
    entries.push([key, { text, at }]);
  }
  entries.sort((a, b) => b[1].at - a[1].at);
  return Object.fromEntries(entries.slice(0, MAX_DRAFTS));
}

/** Save the map; a blocked or full storage is ignored (drafts then last for this page only). */
export function writeStoredDrafts(storage: Pick<Storage, "setItem" | "removeItem"> | undefined, drafts: StoredDrafts): void {
  try {
    if (Object.keys(drafts).length === 0) storage?.removeItem(DRAFTS_STORAGE_KEY);
    else storage?.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(drafts));
  } catch {
    /* storage blocked or full */
  }
}

/** The stash with `text` kept under `key` (a blank text removes it). */
export function stashDraft(stash: DraftTexts, key: string, text: string): Record<string, string> {
  const next: Record<string, string> = { ...stash };
  if (text.trim()) next[key] = text;
  else delete next[key];
  return next;
}

/**
 * A pane switches from the chat `leaving` to the chat `entering` (undefined:
 * no chat) while its box holds `box`. Returns what the box shows next and the
 * stash after the move:
 *  - the box's text is stashed under the chat it belonged to, and the
 *    entering chat's stashed draft moves into the box;
 *  - text typed into an empty pane comes along into a chat that has no draft
 *    of its own (so typing first and then picking the chat to ask in loses
 *    nothing);
 *  - an empty box in an empty pane never erases the waiting new-chat draft.
 */
export function switchPaneDraft(
  stash: DraftTexts,
  leaving: string | undefined,
  entering: string | undefined,
  box: string,
): { box: string; stash: Record<string, string> } {
  if (leaving === entering) return { box, stash: { ...stash } };
  const inKey = entering ?? NEW_CHAT_DRAFT;
  const incoming = stash[inKey] ?? "";
  if (leaving === undefined && entering !== undefined && box.trim() && !incoming.trim()) {
    const next: Record<string, string> = { ...stash };
    delete next[inKey];
    return { box, stash: next };
  }
  const next = leaving === undefined && !box.trim() ? { ...stash } : stashDraft(stash, leaving ?? NEW_CHAT_DRAFT, box);
  delete next[inKey];
  return { box: incoming, stash: next };
}

/**
 * Every draft to save: the stash, overlaid with what each pane's box holds
 * for the chat it belongs to (the chat the pane is opening, else the one it
 * shows). An empty box in an empty pane does not erase the stashed new-chat
 * draft (that pane may be about to load it); where two panes hold the same
 * chat, a box with text wins over an empty one.
 */
export function collectDraftTexts(
  stash: DraftTexts,
  panes: ReadonlyArray<{ sessionId?: string | undefined; opening?: string | undefined; draft: string }>,
): Record<string, string> {
  const live: Record<string, string> = {};
  for (const p of panes) {
    const owner = p.opening ?? p.sessionId;
    const key = owner === undefined || owner === CREATING_CHAT ? NEW_CHAT_DRAFT : owner;
    if (key === NEW_CHAT_DRAFT && !p.draft.trim()) continue;
    if (!live[key]?.trim()) live[key] = p.draft;
  }
  return { ...stash, ...live };
}
