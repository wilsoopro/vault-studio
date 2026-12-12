/**
 * web/src/components/JarvisHost.tsx — Edition 3 (B): JARVIS on every page.
 *
 *  - VoiceCommandsButton, a round button in the top bar (the HUD core's
 *    rings, CSS only), opens the HUD as an overlay. It sits in the bar's own
 *    row so it never covers a page. It shows only while Voice commands is
 *    turned on in this browser (Settings > Assistant > Advanced; off for a
 *    new user);
 *  - Ctrl+Alt+J toggles the overlay from any view (a document keydown
 *    listener, the desktop agent's own hotkey); on the JARVIS view itself it
 *    focuses the command box instead. It works only while Voice commands is
 *    on, and Settings can turn it off by itself;
 *  - a `vs:jarvis-open` window CustomEvent opens it, so another package's
 *    dock can (window.dispatchEvent(new CustomEvent("vs:jarvis-open"))).
 *
 * The overlay is a modal dialog: Escape, the backdrop and CLOSE all close it
 * (Escape is consumed here, so the app's own one-layer-per-Escape handler
 * does not also close what is under it), and focus goes back where it was.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { JARVIS_OPEN_EVENT, JARVIS_PREFS_EVENT, isJarvisHotkey, jarvisHotkeyActive, readJarvisPrefs } from "../lib/jarvis";
import { useStore } from "../store";
import { JarvisHud } from "../pages/Jarvis";

/** This browser's Voice commands switches, kept current when Settings changes them. */
function useJarvisPrefs() {
  const [prefs, setPrefs] = useState(readJarvisPrefs);
  useEffect(() => {
    const onPrefs = () => setPrefs(readJarvisPrefs());
    window.addEventListener(JARVIS_PREFS_EVENT, onPrefs);
    return () => window.removeEventListener(JARVIS_PREFS_EVENT, onPrefs);
  }, []);
  return prefs;
}

/** The top-bar launcher. It only sends `vs:jarvis-open`; JarvisHost owns the overlay. */
export function VoiceCommandsButton() {
  const view = useStore((s) => s.view);
  const prefs = useJarvisPrefs();
  if (!prefs.orb || view === "jarvis") return null;
  return (
    <button
      type="button"
      className="jarvis-orb-btn"
      data-testid="jarvis-orb"
      title={prefs.hotkey ? "Voice commands (Ctrl+Alt+J)" : "Voice commands"}
      aria-haspopup="dialog"
      onClick={() => window.dispatchEvent(new CustomEvent(JARVIS_OPEN_EVENT))}
    >
      <span className="jh-sr">Open Voice commands</span>
    </button>
  );
}

export function JarvisHost() {
  const view = useStore((s) => s.view);
  const [open, setOpen] = useState(false);
  const prefs = useJarvisPrefs();
  const returnFocus = useRef<HTMLElement | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

  const show = useCallback(() => {
    if (viewRef.current === "jarvis") {
      document.querySelector<HTMLInputElement>('[data-testid="jarvis-input"]')?.focus();
      return;
    }
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setOpen(true);
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    const el = returnFocus.current;
    returnFocus.current = null;
    if (el && el.isConnected) setTimeout(() => el.focus(), 0);
  }, []);

  useEffect(() => {
    const onOpen = () => show();
    window.addEventListener(JARVIS_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(JARVIS_OPEN_EVENT, onOpen);
  }, [show]);

  const hotkeyOn = jarvisHotkeyActive(prefs);
  useEffect(() => {
    if (!hotkeyOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isJarvisHotkey(e)) return;
      e.preventDefault();
      if (open) close();
      else show();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hotkeyOn, open, show, close]);

  // Leaving for the JARVIS view (a navigate reply) closes the overlay.
  useEffect(() => {
    if (view === "jarvis" && open) setOpen(false);
  }, [view, open]);

  return (
    <>
      {open && (
        <div
          className="jarvis-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Voice commands"
          data-testid="jarvis-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) close();
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close();
              return;
            }
            // Keep Tab inside the dialog (modal).
            if (e.key === "Tab") {
              const items = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), a[href]")];
              const first = items[0];
              const last = items[items.length - 1];
              if (!first || !last) return;
              if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
              } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
              }
            }
          }}
        >
          <JarvisHud overlay onClose={close} />
        </div>
      )}
    </>
  );
}
