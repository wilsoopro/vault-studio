/**
 * web/src/components/JarvisHost.tsx — Edition 3 (B): JARVIS on every page.
 *
 *  - the floating bottom-right orb (the HUD core's rings, CSS only) opens the
 *    HUD as an overlay; Settings > JARVIS can hide it (per browser);
 *  - Ctrl+Alt+J toggles the overlay from any view (a document keydown
 *    listener, the desktop agent's own hotkey); on the JARVIS view itself it
 *    focuses the command box instead. Settings > JARVIS can turn it off;
 *  - a `vs:jarvis-open` window CustomEvent opens it, so another package's
 *    dock can (window.dispatchEvent(new CustomEvent("vs:jarvis-open"))).
 *
 * The overlay is a modal dialog: Escape, the backdrop and CLOSE all close it
 * (Escape is consumed here, so the app's own one-layer-per-Escape handler
 * does not also close what is under it), and focus goes back where it was.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { JARVIS_OPEN_EVENT, JARVIS_PREFS_EVENT, isJarvisHotkey, readJarvisPrefs } from "../lib/jarvis";
import { useStore } from "../store";
import { JarvisHud } from "../pages/Jarvis";

export function JarvisHost({ inert = false }: { inert?: boolean }) {
  const view = useStore((s) => s.view);
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState(readJarvisPrefs);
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
    const onPrefs = () => setPrefs(readJarvisPrefs());
    const onOpen = () => show();
    window.addEventListener(JARVIS_PREFS_EVENT, onPrefs);
    window.addEventListener(JARVIS_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(JARVIS_PREFS_EVENT, onPrefs);
      window.removeEventListener(JARVIS_OPEN_EVENT, onOpen);
    };
  }, [show]);

  useEffect(() => {
    if (!prefs.hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isJarvisHotkey(e)) return;
      e.preventDefault();
      if (open) close();
      else show();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [prefs.hotkey, open, show, close]);

  // Leaving for the JARVIS view (a navigate reply) closes the overlay.
  useEffect(() => {
    if (view === "jarvis" && open) setOpen(false);
  }, [view, open]);

  return (
    <>
      {prefs.orb && view !== "jarvis" && !open && (
        <button
          type="button"
          className="jarvis-orb-btn"
          data-testid="jarvis-orb"
          data-view={view}
          inert={inert}
          title="Voice commands (Ctrl+Alt+J)"
          aria-haspopup="dialog"
          onClick={show}
        >
          <span className="jh-sr">Open Voice commands</span>
        </button>
      )}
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
