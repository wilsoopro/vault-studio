/**
 * web/src/components/TabStrip.tsx — overhaul G: the multi-chat tab strip above
 * the pane grid. One tab per open chat session: title, engine badge, a spinner
 * while it streams, an unread dot when a background run finished since it was
 * last shown, and a close button. "+" opens a new chat in the active pane.
 *
 * Tabs are the navigator; the panes still choose their own session (see
 * DESIGN-multichat.md and the store's activateTab / closeTab). Closing a tab
 * stops listening to its session; it never deletes it.
 *
 * Keyboard (WAI-ARIA tabs, manual activation): Left/Right/Home/End move focus,
 * Enter/Space opens, Shift+Left/Right moves the tab, Delete closes it. The
 * global shortcuts (Alt+Shift+T / W / 1..9) live in App.tsx. Drag a tab to
 * reorder it.
 *
 * `TabStripView` is the presentational part (unit-tested with react-dom/server);
 * `TabStrip` connects it to the store.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { tabsHaveRoom, useStore } from "../store";
import { MAX_TABS, type Tab } from "../lib/tabs";
import { providerDisplayName } from "../lib/model-picker";

export interface TabStripViewProps {
  tabs: Tab[];
  activeTabId?: string;
  /** Session ids with a run in flight (spinner). */
  streaming: ReadonlySet<string>;
  /** Session ids shown in some pane (a quieter "shown" marker in multi-pane layouts). */
  shown: ReadonlySet<string>;
  canAdd: boolean;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onMove: (from: number, to: number) => void;
  /** The name shown for a tab's provider (the demo AI reads "Demo AI"); default: the provider's own name. */
  engineLabel?: (provider: string) => string;
}

export function TabStripView(props: TabStripViewProps) {
  const { tabs, activeTabId, streaming, shown, canAdd, onActivate, onClose, onNew, onMove, engineLabel } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  // Roving tabindex: the active tab is the Tab stop; with no active tab, the first.
  const stopId = tabs.some((t) => t.id === activeTabId) ? activeTabId : tabs[0]?.id;

  // Keep the active tab visible in the sideways-scrolling strip (a phone shows
  // only two or three tabs at once).
  useEffect(() => {
    if (!activeTabId) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(activeTabId)}"]`);
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  function focusTab(index: number) {
    const el = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index];
    el?.focus();
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1;
    const tab = tabs[index];
    if (!tab) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const dest = e.key === "ArrowRight" ? (index === last ? 0 : index + 1) : index === 0 ? last : index - 1;
      if (e.shiftKey) {
        const to = e.key === "ArrowRight" ? Math.min(last, index + 1) : Math.max(0, index - 1);
        onMove(index, to);
        // Keep focus on the moved tab once React has re-rendered the strip.
        requestAnimationFrame(() => focusTab(to));
      } else {
        focusTab(dest);
      }
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      focusTab(e.key === "Home" ? 0 : last);
    } else if (e.key === "Delete") {
      e.preventDefault();
      onClose(tab.id);
      requestAnimationFrame(() => focusTab(Math.min(index, last - 1)));
    }
  }

  return (
    <div className="vs-tabstrip" data-testid="tab-strip">
      <div ref={listRef} className="vs-tablist" role="tablist" aria-label="Open chats">
        {tabs.map((t, i) => {
          const active = t.id === activeTabId;
          const busy = streaming.has(t.id);
          return (
            <div
              key={t.id}
              role="presentation"
              className="vs-tab"
              data-testid="chat-tab"
              data-session-id={t.id}
              data-active={active}
              data-shown={shown.has(t.id)}
              data-streaming={busy}
              data-unread={t.unread}
              data-drop-target={dragFrom !== null && dragFrom !== i}
              draggable
              onDragStart={(e) => {
                setDragFrom(i);
                e.dataTransfer.effectAllowed = "move";
                // Firefox needs data set for a drag to start at all.
                e.dataTransfer.setData("text/plain", t.id);
              }}
              onDragOver={(e) => {
                if (dragFrom === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragFrom !== null && dragFrom !== i) onMove(dragFrom, i);
                setDragFrom(null);
              }}
              onDragEnd={() => setDragFrom(null)}
            >
              <button
                type="button"
                role="tab"
                className="vs-tab-main"
                aria-selected={active}
                tabIndex={t.id === stopId ? 0 : -1}
                title={`${t.title}${i < 9 ? ` (Alt+Shift+${i + 1})` : ""}`}
                onClick={() => onActivate(t.id)}
                onKeyDown={(e) => onTabKey(e, i)}
              >
                {busy && <span className="vs-tab-spinner" data-testid="chat-tab-spinner" aria-hidden="true" />}
                <span className="vs-tab-title">{t.title}</span>
                {t.provider && <span className="vs-tab-engine" data-testid="chat-tab-engine">{engineLabel ? engineLabel(t.provider) : t.provider}</span>}
                {t.unread && <span className="vs-tab-dot" data-testid="chat-tab-unread" aria-hidden="true" />}
                {(busy || t.unread) && <span className="vs-sr-only">{busy ? ", replying" : ", new reply"}</span>}
              </button>
              {/* Out of the Tab order (Delete on the tab closes it); one
                  pointer target per tab, not nested in the tab button. */}
              <button
                type="button"
                className="vs-tab-close"
                data-testid="chat-tab-close"
                tabIndex={-1}
                aria-label={`Close ${t.title}`}
                title={busy ? "Close (stops following this reply; the chat is kept)" : "Close tab (the chat is kept)"}
                onClick={() => onClose(t.id)}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="vs-tab-new"
        data-testid="chat-tab-new"
        aria-label="New chat tab"
        title={canAdd ? "New chat (Alt+Shift+T)" : `${MAX_TABS} chats are open and every one is shown or replying: close one first`}
        disabled={!canAdd}
        onClick={onNew}
      >
        +
      </button>
    </div>
  );
}

export function TabStrip() {
  const tabs = useStore((s) => s.tabs);
  const activeTabId = useStore((s) => s.activeTabId);
  const chats = useStore((s) => s.chats);
  const panes = useStore((s) => s.panes);
  const canAdd = useStore((s) => tabsHaveRoom(s));
  const providers = useStore((s) => s.config?.providers);
  // Inert behind the open phone sessions drawer (a modal), like PaneGrid.
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const { activateTab, closeTab, newTab, reorderTabs } = useStore();
  const streaming = new Set(tabs.filter((t) => chats[t.id]?.streaming).map((t) => t.id));
  const shown = new Set(panes.map((p) => p.sessionId).filter((x): x is string => Boolean(x)));
  return (
    <div inert={sidebarOpen} style={{ display: "contents" }}>
      <TabStripView
        tabs={tabs}
        activeTabId={activeTabId}
        streaming={streaming}
        shown={shown}
        canAdd={canAdd}
        onActivate={(id) => void activateTab(id)}
        onClose={closeTab}
        onNew={() => void newTab()}
        onMove={reorderTabs}
        engineLabel={(p) => providerDisplayName(p, providers?.[p])}
      />
    </div>
  );
}
