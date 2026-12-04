/**
 * web/src/lib/tabs.ts — pure helpers for the multi-chat tab strip (overhaul
 * package G). A tab is one open chat session; the pane grid still decides what
 * each pane shows, and the tabs are the navigator over every open session (see
 * the store's openTab / closeTab / activateTab). Kept free of React and the
 * store so the rules (cap, eviction, reorder, restore) are unit-tested.
 */

export interface Tab {
  /** Same as sessionId: one tab per session. */
  id: string;
  sessionId: string;
  title: string;
  /** The session's engine (provider name) for the badge, when known. */
  provider?: string;
  /** A background run finished (`done`) since the tab was last looked at. */
  unread: boolean;
  /** Epoch ms the tab was last shown in a pane (eviction picks the oldest). */
  lastSeenAt: number;
}

/** The most tabs open at once. */
export const MAX_TABS = 12;

/** sessionStorage key for the open tab ids (order kept) and the active one. */
export const TABS_STORAGE_KEY = "vault-studio.tabs";

export type AddTabResult =
  | { ok: true; tabs: Tab[]; evicted?: Tab }
  | { ok: false; tabs: Tab[] };

/**
 * Add `tab` at the end, or refresh it in place when already open (title and
 * provider updated, position kept). At `max`, the least recently seen tab that
 * is not `busy` (shown in a pane, or streaming) is evicted to make room; when
 * every tab is busy the add is refused and `tabs` is returned unchanged.
 */
export function addTab(tabs: Tab[], tab: Tab, busy: ReadonlySet<string>, max = MAX_TABS): AddTabResult {
  const at = tabs.findIndex((t) => t.id === tab.id);
  if (at >= 0) {
    const next = tabs.slice();
    const prev = next[at]!;
    next[at] = { ...prev, title: tab.title, ...(tab.provider ? { provider: tab.provider } : {}) };
    return { ok: true, tabs: next };
  }
  if (tabs.length < max) return { ok: true, tabs: [...tabs, tab] };
  const evictable = tabs.filter((t) => !busy.has(t.id));
  if (evictable.length === 0) return { ok: false, tabs };
  const victim = evictable.reduce((a, b) => (b.lastSeenAt < a.lastSeenAt ? b : a));
  return { ok: true, tabs: [...tabs.filter((t) => t.id !== victim.id), tab], evicted: victim };
}

/** True when another tab can be opened (room left, or one can be evicted). */
export function canOpenTab(tabs: Tab[], busy: ReadonlySet<string>, max = MAX_TABS): boolean {
  return tabs.length < max || tabs.some((t) => !busy.has(t.id));
}

/**
 * The tab to show after closing `id` from a pane: the right-hand neighbour,
 * else the left one, skipping any in `exclude` (already shown elsewhere).
 */
export function neighbourAfterClose(tabs: Tab[], id: string, exclude: ReadonlySet<string> = new Set()): Tab | undefined {
  const at = tabs.findIndex((t) => t.id === id);
  if (at < 0) return undefined;
  const ok = (t: Tab | undefined): t is Tab => Boolean(t) && t!.id !== id && !exclude.has(t!.id);
  for (let i = at + 1; i < tabs.length; i++) if (ok(tabs[i])) return tabs[i];
  for (let i = at - 1; i >= 0; i--) if (ok(tabs[i])) return tabs[i];
  return undefined;
}

/** Move the tab at `from` to index `to` (clamped). Out-of-range `from` is a no-op. */
export function moveTab(tabs: Tab[], from: number, to: number): Tab[] {
  if (from < 0 || from >= tabs.length) return tabs;
  const dest = Math.max(0, Math.min(tabs.length - 1, to));
  if (dest === from) return tabs;
  const next = tabs.slice();
  const [moved] = next.splice(from, 1);
  next.splice(dest, 0, moved!);
  return next;
}

/** Put the unread dot on one tab; the same array when it already has one (or is not open). */
export function markUnread(tabs: Tab[], id: string): Tab[] {
  const at = tabs.findIndex((t) => t.id === id);
  if (at < 0 || tabs[at]!.unread) return tabs;
  const next = tabs.slice();
  next[at] = { ...tabs[at]!, unread: true };
  return next;
}

/** The tab was looked at (shown in a pane): clear its dot and stamp lastSeenAt. */
export function markSeen(tabs: Tab[], ids: ReadonlySet<string>, now: number): Tab[] {
  if (!tabs.some((t) => ids.has(t.id))) return tabs;
  return tabs.map((t) => (ids.has(t.id) ? { ...t, unread: false, lastSeenAt: now } : t));
}

export interface StoredTabs {
  ids: string[];
  active?: string;
}

/** Save the open tab ids (in order) and the active one. A blocked storage is ignored. */
export function persistTabs(storage: Storage | undefined, tabs: Tab[], active: string | undefined): void {
  if (!storage) return;
  try {
    const body: StoredTabs = { ids: tabs.map((t) => t.id), ...(active ? { active } : {}) };
    storage.setItem(TABS_STORAGE_KEY, JSON.stringify(body));
  } catch {
    /* private mode / quota: tabs just do not survive a reload */
  }
}

/** Read the saved tabs; anything malformed reads as none. Ids are de-duplicated and capped. */
export function readStoredTabs(storage: Storage | undefined, max = MAX_TABS): StoredTabs {
  if (!storage) return { ids: [] };
  try {
    const raw = storage.getItem(TABS_STORAGE_KEY);
    if (!raw) return { ids: [] };
    const parsed = JSON.parse(raw) as { ids?: unknown; active?: unknown };
    const ids = Array.isArray(parsed.ids) ? [...new Set(parsed.ids.filter((x): x is string => typeof x === "string" && x.length > 0))].slice(0, max) : [];
    const active = typeof parsed.active === "string" && ids.includes(parsed.active) ? parsed.active : undefined;
    return { ids, ...(active ? { active } : {}) };
  } catch {
    return { ids: [] };
  }
}

/**
 * Rebuild tabs from the saved ids, keeping only sessions that still exist
 * (`known` = the server's session list). The active id falls back to the
 * first restored tab.
 */
export function restoreTabs(
  stored: StoredTabs,
  known: ReadonlyArray<{ id: string; title: string; provider?: string }>,
  now: number,
): { tabs: Tab[]; active?: string } {
  const byId = new Map(known.map((s) => [s.id, s]));
  const tabs: Tab[] = [];
  for (const id of stored.ids) {
    const s = byId.get(id);
    if (!s) continue;
    tabs.push({ id, sessionId: id, title: s.title, ...(s.provider ? { provider: s.provider } : {}), unread: false, lastSeenAt: now });
  }
  const active = stored.active && tabs.some((t) => t.id === stored.active) ? stored.active : tabs[0]?.id;
  return { tabs, ...(active ? { active } : {}) };
}
