/**
 * web/src/components/PaneGrid.tsx — the split-pane workspace. Panes are laid out
 * in a 1 / 2 / 4 grid; each pane hosts its own live session (transcript +
 * composer). Clicking a pane makes it active (sidebar actions target it).
 *
 * Wave 4 (#7): a "Deck" button in the pane header opens the session's
 * artifacts, runs and "Save to vault" beside the transcript.
 *
 * Overhaul G: the pane header names the tab it shows ("tab N"); the tab strip
 * (TabStrip.tsx) above the grid lists every open chat.
 */
import { memo, useEffect, useState } from "react";
import { useStore, type Pane } from "../store";
import { Transcript } from "./Transcript";
import { Composer } from "./Composer";
import { DeckPanel } from "./DeckPanel";
import { MODAL_SELECTOR, composerInput, focusComposerAtEnd, focusInputAtEnd, pasteTargetText, shouldTypeToFocus } from "../lib/composer-focus";
import { CHAT_WORDS, activeChipShown, paneHeadShown } from "../lib/chat-words";
import { useShowAllTools } from "../lib/rail-mode";

// Chat window UX: memoised, so a keystroke in one pane (a new pane object for
// it alone) does not re-render the other panes.
const ChatPane = memo(function ChatPane({ pane }: { pane: Pane }) {
  const activePaneId = useStore((s) => s.activePaneId);
  const setActivePane = useStore((s) => s.setActivePane);
  const sessions = useStore((s) => s.sessions);
  const endSession = useStore((s) => s.endSession);
  const [deckOpen, setDeckOpen] = useState(false);
  const title = pane.sessionId ? (sessions.find((s) => s.id === pane.sessionId)?.title ?? CHAT_WORDS.untitled) : CHAT_WORDS.emptyPane;
  const active = pane.id === activePaneId;
  // Simple view with one pane: no "Empty pane" row and no "active" chip (there is nothing to tell apart).
  const simple = !useShowAllTools();
  const paneCount = useStore((s) => s.layout);
  const headShown = paneHeadShown({ simple, paneCount, hasChat: Boolean(pane.sessionId) });
  // Overhaul G: which tab of the strip this pane shows (1-based).
  const tabIndex = useStore((s) => (pane.sessionId ? s.tabs.findIndex((t) => t.id === pane.sessionId) : -1));

  return (
    <section
      data-testid="chat-pane"
      data-pane-id={pane.id}
      data-active={active}
      className="vs-pane"
      onMouseDownCapture={() => setActivePane(pane.id)}
    >
      {headShown && (
      <header className="vs-pane-head" data-testid="pane-head">
        <span className="vs-pane-title">{title}</span>
        {/* Simple view keeps the title and End chat only: the tab chip and the Deck are for "Show all tools". */}
        {!simple && tabIndex >= 0 && (
          <span className="vs-chip vs-pane-tab-chip" data-testid="pane-tab-chip" title="The tab this pane shows">
            tab {tabIndex + 1}
          </span>
        )}
        {activeChipShown({ simple, paneCount, active }) && <span className="vs-chip" data-testid="pane-active-chip">active</span>}
        {!simple && pane.sessionId && (
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="deck-toggle"
            aria-pressed={deckOpen}
            title="Artifacts, runs and Save to vault"
            onClick={() => setDeckOpen(!deckOpen)}
          >
            Deck
          </button>
        )}
        {pane.sessionId && (
          <button
            type="button"
            className="vs-btn-ghost vs-btn"
            data-testid="end-session-button"
            title={CHAT_WORDS.endHelp}
            onClick={() => void endSession(pane.sessionId!)}
          >
            {CHAT_WORDS.end}
          </button>
        )}
      </header>
      )}
      {deckOpen && !simple && pane.sessionId ? (
        <div className="vs-pane-body-split">
          <Transcript sessionId={pane.sessionId} paneId={pane.id} />
          <DeckPanel key={pane.sessionId} sessionId={pane.sessionId} onClose={() => setDeckOpen(false)} />
        </div>
      ) : (
        <Transcript sessionId={pane.sessionId} paneId={pane.id} />
      )}
      <Composer pane={pane} />
    </section>
  );
});

export function PaneGrid() {
  const panes = useStore((s) => s.panes);
  const layout = useStore((s) => s.layout);
  // Inert behind the open phone drawer (a modal); see App.tsx / Sidebar.tsx.
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  // Chat window UX: with nothing editable focused (after clicking message
  // text, say), typing goes to the active pane's message box and a paste is
  // added to the end of it. Only while the chat view is shown and no dialog
  // or drawer is open (lib/composer-focus.ts has the rest of the rules).
  useEffect(() => {
    const chatTakesInput = (): boolean => {
      const s = useStore.getState();
      return s.view === "chat" && !s.sidebarOpen && !s.navOpen && document.querySelector(MODAL_SELECTOR) === null;
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!shouldTypeToFocus(e) || !chatTakesInput()) return;
      const input = composerInput(useStore.getState().activePaneId);
      // Focus moves before the key's default action, so the character itself
      // lands in the box (nothing is inserted by hand; undo keeps working).
      if (input && !input.disabled) focusInputAtEnd(input);
    };
    const onPaste = (e: ClipboardEvent): void => {
      const text = pasteTargetText(e);
      if (text === null || !chatTakesInput()) return;
      const s = useStore.getState();
      const pane = s.panes.find((p) => p.id === s.activePaneId);
      // A locked chat (a Morning brief record) has no box to paste into.
      if (!pane || !composerInput(pane.id)) return;
      e.preventDefault();
      s.patchPane(pane.id, { draft: pane.draft + text });
      focusComposerAtEnd(pane.id);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("paste", onPaste);
    };
  }, []);
  // ui-themes: the 1 / 2 / 4 grid is now driven by data-layout in styles.css
  // (.vs-pane-grid), so a media query can stack panes on a phone; inline grid
  // templates would out-rank the media query.
  return (
    <div data-testid="pane-grid" data-layout={layout} className="vs-pane-grid" inert={sidebarOpen}>
      {panes.map((p) => (
        <ChatPane key={p.id} pane={p} />
      ))}
    </div>
  );
}
