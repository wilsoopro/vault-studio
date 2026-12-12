/**
 * web/src/components/QuickLaunchDock.tsx — edition 3 (package C): the old
 * dashboard's floating bottom dock ("RUN · Daily agenda · Weekly view ·
 * Triage inbox · Start JARVIS") on Home and the Command Centre.
 *
 * It lists the saved commands flagged `quickLaunch: true` in commands.json
 * and a fixed Start JARVIS button, which only sends the window event
 * `vs:jarvis-open` (JARVIS_OPEN_EVENT in lib/jarvis.ts; package B's HUD
 * opens on it; nothing runs here). A Run
 * goes through the same route as the Command Centre's Run button, so the
 * server's denylist, confirm and platform rules apply; a command that needs
 * another OS is shown disabled with the reason. Hidden when it would be
 * empty: no quick-launch commands and the JARVIS launcher switched off in
 * this browser (Settings > JARVIS, the same switch as the floating orb).
 * While it shows, the floating orb moves above it (on a phone the dock's
 * Start JARVIS button stands in for the orb).
 *
 * useCommandRunner is shared with Automations > Legacy commands.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { SavedCommandView } from "@shared/types";
import { api, ApiError } from "../api/client";
import { ConfirmDialog } from "./ops";
import { dockVisible, onlyNote, quickLaunchCommands } from "../lib/services-view";
import { JARVIS_OPEN_EVENT, JARVIS_PREFS_EVENT, jarvisLauncherShown } from "../lib/jarvis";

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The last Run of each command (busy, or a one-line result), plus the confirm step for a confirm-flagged one. */
export function useCommandRunner(): { busy: (id: string) => boolean; result: (id: string) => { ok: boolean; text: string } | undefined; run: (c: SavedCommandView) => void; dialog: ReactNode } {
  const [state, setState] = useState<Record<string, { busy: true } | { busy: false; ok: boolean; text: string }>>({});
  const [confirming, setConfirming] = useState<SavedCommandView | undefined>();

  const go = useCallback(async (c: SavedCommandView, confirm: boolean) => {
    setState((s) => ({ ...s, [c.id]: { busy: true } }));
    try {
      const r = await api.runCommand(c.id, confirm);
      const text = r.ok ? `${c.label}: finished in ${(r.durationMs / 1000).toFixed(1)} s.` : r.timedOut ? `${c.label}: timed out.` : `${c.label}: exited with code ${r.exitCode ?? "?"}.`;
      setState((s) => ({ ...s, [c.id]: { busy: false, ok: r.ok, text } }));
    } catch (e) {
      if (e instanceof ApiError && e.status === 428) {
        setState((s) => {
          const { [c.id]: _gone, ...rest } = s;
          return rest;
        });
        setConfirming(c);
        return;
      }
      setState((s) => ({ ...s, [c.id]: { busy: false, ok: false, text: `${c.label}: ${errMessage(e)}` } }));
    }
  }, []);

  const dialog = (
    <ConfirmDialog
      open={confirming !== undefined}
      testId="quick-launch-confirm"
      title={`Run "${confirming?.label ?? ""}"?`}
      confirmLabel="Run"
      onConfirm={() => {
        const c = confirming;
        setConfirming(undefined);
        if (c) void go(c, true);
      }}
      onCancel={() => setConfirming(undefined)}
    >
      <span className="mono">{confirming?.argv.join(" ")}</span>
    </ConfirmDialog>
  );

  return {
    busy: (id) => state[id]?.busy === true,
    result: (id) => {
      const r = state[id];
      return r && !r.busy ? { ok: r.ok, text: r.text } : undefined;
    },
    run: (c) => void go(c, false),
    dialog,
  };
}

export function QuickLaunchDock() {
  const [commands, setCommands] = useState<SavedCommandView[]>([]);
  const [last, setLast] = useState<string | undefined>();
  const [jarvisOn, setJarvisOn] = useState(() => jarvisLauncherShown());
  const navRef = useRef<HTMLElement | null>(null);
  const runner = useCommandRunner();

  useEffect(() => {
    let live = true;
    api.listCommands().then((r) => live && setCommands(quickLaunchCommands(r.commands))).catch(() => live && setCommands([]));
    return () => {
      live = false;
    };
  }, []);

  // The same per-browser switch as the floating orb (Settings > JARVIS).
  useEffect(() => {
    const onPrefs = () => setJarvisOn(jarvisLauncherShown());
    window.addEventListener(JARVIS_PREFS_EVENT, onPrefs);
    return () => window.removeEventListener(JARVIS_PREFS_EVENT, onPrefs);
  }, []);

  const visible = dockVisible(commands, jarvisOn);

  // Review m6: tell the floating orb the dock is here (data-vs-dock on <html>,
  // "jarvis" when the dock carries Start JARVIS) and how tall it is
  // (--vs-dock-h), so the orb sits above it, or, on a phone, gives way to
  // the dock's own Start JARVIS button (styles/jarvis.css).
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = navRef.current;
    if (!visible || !el) return;
    const measure = () => root.style.setProperty("--vs-dock-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    root.dataset["vsDock"] = jarvisOn ? "jarvis" : "1";
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      delete root.dataset["vsDock"];
      root.style.removeProperty("--vs-dock-h");
    };
  }, [visible, jarvisOn]);

  if (!visible) return null;
  const status = last ? runner.result(last)?.text : undefined;

  return (
    <nav ref={navRef} className="vs-dock" aria-label="Quick launch" data-testid="quick-launch-dock">
      {commands.length > 0 && <span className="vs-dock-label" aria-hidden="true">RUN</span>}
      {commands.map((c) => (
        <button
          key={c.id}
          type="button"
          className="vs-btn-ghost vs-btn"
          data-testid={`quick-launch-${c.id}`}
          disabled={c.platformBlocked || runner.busy(c.id)}
          title={c.platformBlocked ? onlyNote(c.platforms) : c.description || c.argv.join(" ")}
          onClick={() => {
            setLast(c.id);
            runner.run(c);
          }}
        >
          {runner.busy(c.id) ? `${c.label}…` : c.label}
        </button>
      ))}
      {jarvisOn && (
        <button type="button" className="vs-btn" data-testid="quick-launch-jarvis" onClick={() => window.dispatchEvent(new CustomEvent(JARVIS_OPEN_EVENT))}>
          Start Voice commands
        </button>
      )}
      {status && (
        <p className="vs-dock-status" role="status" data-testid="quick-launch-status">
          {status}
        </p>
      )}
      {runner.dialog}
    </nav>
  );
}
