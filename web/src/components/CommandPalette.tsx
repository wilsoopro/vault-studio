/**
 * web/src/components/CommandPalette.tsx — the Ctrl+K command palette. A small,
 * keyboard-driven launcher for the common actions. Arrow keys move, Enter runs,
 * Esc closes.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { APP_VIEWS, useStore } from "../store";
import { nextTheme, themeInfo } from "../lib/theme";
import { getToolFacts } from "../lib/tool-facts";
import { paletteViews } from "../lib/views";
import { jarvisLauncherShown } from "../lib/jarvis";

interface Command {
  id: string;
  label: string;
  run: () => void;
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const setPalette = useStore((s) => s.setPalette);
  const store = useStore();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const commands = useMemo<Command[]>(() => {
    const activePane = store.activePaneId;
    return [
      { id: "new", label: "New chat", run: () => void store.newSession(activePane) },
      { id: "fork", label: "Fork current chat", run: () => { const p = store.panes.find((x) => x.id === activePane); if (p?.sessionId) void store.forkSession(p.sessionId); } },
      { id: "optimize", label: "Optimise draft", run: () => void store.optimizeDraft(activePane) },
      { id: "yolo", label: "Turn on No limits (default time)", run: () => void store.activateYolo((store.config?.yolo.defaultDuration ?? 30) * 60) },
      { id: "theme", label: `Next theme (now ${themeInfo(store.theme).label})`, run: () => store.setTheme(nextTheme(store.theme)) },
      { id: "split1", label: "Layout: single pane", run: () => store.setLayout(1) },
      { id: "split2", label: "Layout: 2 panes", run: () => store.setLayout(2) },
      { id: "split4", label: "Layout: 4 panes", run: () => store.setLayout(4) },
      { id: "settings", label: "Open settings", run: () => store.setSettings(true) },
      // qr-pair: opens Settings and shows a one-time QR code for a phone.
      { id: "phone-pair", label: "Log in my phone", run: () => store.openPhonePair() },
      { id: "automations", label: "Open automations", run: () => store.setAutomations(true) },
      { id: "usage", label: "Open usage report", run: () => store.setUsage(true) },
      // Lessons is a dialog with no page link: in Simple view this is its way in.
      { id: "lessons", label: "Open lessons", run: () => store.setLessons(true) },
      // Phase 3: one "Go to" entry per top-level view (ids view-chat, view-command-centre, view-ci-engine).
      ...paletteViews(APP_VIEWS, getToolFacts().siteDecoder, jarvisLauncherShown()).map((v) => ({ id: `view-${v.id}`, label: `Go to ${v.label}`, run: () => store.setView(v.id) })),
    ];
    // store identity changes each render; that is fine for a transient palette.
    // `open`: the tool facts are read afresh each time the palette opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, store.activePaneId, store.theme, store.panes, store.config]);

  const filtered = commands.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  if (!open) return null;

  function runAt(i: number) {
    const cmd = filtered[i];
    if (cmd) {
      cmd.run();
      setPalette(false);
    }
  }

  return (
    <div className="vs-modal-backdrop" role="dialog" aria-modal="true" aria-label="Command palette" data-testid="command-palette" onClick={() => setPalette(false)}>
      <div className="vs-card" style={{ width: "min(560px, 92vw)", marginTop: "10vh", alignSelf: "flex-start" }} onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="vs-input"
          aria-label="Command"
          data-testid="palette-input"
          placeholder="Type a command…"
          value={query}
          onChange={(e) => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, filtered.length - 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); }
            else if (e.key === "Enter") { e.preventDefault(); runAt(index); }
            else if (e.key === "Escape") { e.preventDefault(); setPalette(false); }
          }}
          style={{ border: "none", borderBottom: "1px solid var(--border)", borderRadius: "8px 8px 0 0" }}
        />
        <ul className="vs-scroll" style={{ listStyle: "none", margin: 0, padding: 6, maxHeight: 320 }}>
          {filtered.map((c, i) => (
            <li key={c.id}>
              <button
                type="button"
                data-testid={`palette-cmd-${c.id}`}
                onMouseEnter={() => setIndex(i)}
                onClick={() => runAt(i)}
                style={{
                  width: "100%",
                  textAlign: "left",
                  padding: "8px 10px",
                  borderRadius: 6,
                  border: "none",
                  cursor: "pointer",
                  background: i === index ? "var(--bg-inset)" : "transparent",
                  color: "var(--text)",
                }}
              >
                {c.label}
              </button>
            </li>
          ))}
          {filtered.length === 0 && <li style={{ padding: 10, color: "var(--text-faint)" }}>No matching command</li>}
        </ul>
      </div>
    </div>
  );
}
