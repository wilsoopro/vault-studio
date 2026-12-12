/**
 * web/src/pages/DesktopApps.tsx — Desktop apps: open Claude desktop, the Antigravity IDE or Google Chrome
 * from Studio (Windows only), in their own window, inside this view's pane, or docked over it.
 *
 * Open inside (embed) and Dock over this area (dock) start a session on the server
 * (server/desktop-apps.ts). Until the helper has found this Studio window, the page title carries the
 * session's marker. The pane's place (CSS pixels in the viewport, the viewport size and
 * devicePixelRatio) is sent whenever it changes; the helper turns it into pixels of the Studio
 * window's own client area and puts the app's real window there: as a child of the Studio window
 * when embedded, as a separate window kept over it when docked.
 * Leaving the view, switching app, hiding the tab, or a Studio dialog (the command palette, JARVIS,
 * Settings, a confirm step) opening over the pane takes the app out of the way, because it is drawn
 * above the page: an embedded app is moved out of view, a docked one is minimised. Coming back
 * restores it. Pop out ends the session and the app goes back to its own place.
 *
 * An embedded app is a child window of the Studio window, and Windows destroys a child with its
 * parent. So before this page unloads (the window closes, the page reloads) every embedded app is
 * taken out again; after a reload it is put back.
 *
 * On another device (a paired phone) the server says fromThisComputer:false: the view explains that
 * and offers no buttons, and the server refuses its requests anyway.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { DESKTOP_APP_IDS, DESKTOP_APP_LABELS, dockIsActive, type DesktopAppId, type DesktopAppList, type DockGeometry, type DockMode, type DockSessionView } from "@shared/desktop-apps";
import { api } from "../api/client";
import { SectionIntro } from "../components/SectionIntro";
import { DIALOG_SELECTOR, dialogCoversPane, dockStatusText, embedSessions, geometryChanged, needsMarker, paneGeometry, pollInterval, stripDockMarker, withDockMarker, type Box } from "../lib/desktop-apps";

/**
 * How long the unloading page is held so the helper can take embedded apps out of the Studio window
 * before that window is destroyed. A page cannot wait for a request while it unloads (the browser
 * refuses synchronous requests there), so the hold is a short busy wait. The request itself is sent
 * with keepalive and goes server -> helper -> SetParent, which takes a few tens of milliseconds.
 */
const UNLOAD_HOLD_MS = 150;

/** The boxes of the Studio dialogs on screen right now, outside this view. */
function openDialogBoxes(view: Element | null): Box[] {
  const boxes: Box[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(DIALOG_SELECTOR)) {
    if (view?.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || getComputedStyle(el).visibility === "hidden") continue;
    boxes.push({ left: r.left, top: r.top, width: r.width, height: r.height });
  }
  return boxes;
}

const SELECTED_KEY = "vault-studio.desktop-app";

function readSelected(): DesktopAppId {
  try {
    const v = sessionStorage.getItem(SELECTED_KEY);
    if (v && (DESKTOP_APP_IDS as readonly string[]).includes(v)) return v as DesktopAppId;
  } catch {
    /* storage blocked: start on the first app */
  }
  return DESKTOP_APP_IDS[0];
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function DesktopApps() {
  const [list, setList] = useState<DesktopAppList | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [selected, setSelected] = useState<DesktopAppId>(readSelected);
  const [docks, setDocks] = useState<Partial<Record<DesktopAppId, DockSessionView>>>({});
  const [busy, setBusy] = useState<DockMode | "open" | "release" | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const paneRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLElement>(null);
  const lastGeom = useRef<DockGeometry | undefined>(undefined);
  // The latest sessions, for the pane effect's clean-up (which runs after the next render).
  const docksRef = useRef(docks);
  docksRef.current = docks;

  const load = useCallback(async (refresh = false) => {
    try {
      const l = await api.listDesktopApps(refresh);
      setList(l);
      setErr(undefined);
      setDocks((cur) => {
        const next = { ...cur };
        for (const a of l.apps) if (a.dock) next[a.id] = a.dock;
        return next;
      });
    } catch (e) {
      setErr(message(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const app = list?.apps.find((a) => a.id === selected);
  const name = app?.name ?? DESKTOP_APP_LABELS[selected].name;
  const dock = docks[selected];
  const active = dockIsActive(dock);
  const session = active ? dock!.session : undefined;
  const marking = needsMarker(dock);
  const marker = dock?.marker;
  const interval = pollInterval(dock);
  const finalState = dock && !active ? `${dock.session}:${dock.state}` : undefined;

  function choose(id: DesktopAppId): void {
    setSelected(id);
    setNote(undefined);
    try {
      sessionStorage.setItem(SELECTED_KEY, id);
    } catch {
      /* not remembered */
    }
  }

  // While the helper looks for this window, the title carries the marker.
  useEffect(() => {
    if (!marking || !marker) return;
    document.title = withDockMarker(document.title, marker);
    return () => {
      document.title = stripDockMarker(document.title);
    };
  }, [marking, marker]);

  // Tell the helper where the pane is, and when the app must be out of the way: the view or tab is
  // hidden, or a Studio dialog is open over the pane.
  useEffect(() => {
    if (!session) return;
    const id = selected;
    let frame = 0;
    let shown: boolean | undefined;
    lastGeom.current = undefined;
    const update = (): void => {
      frame = 0;
      const el = paneRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const pane: Box = { left: r.left, top: r.top, width: r.width, height: r.height };
      const visible = document.visibilityState === "visible" && !dialogCoversPane(pane, openDialogBoxes(viewRef.current));
      if (visible !== shown) {
        shown = visible;
        // keepalive: a "hide" sent as the tab is hidden or the page unloads still arrives.
        api.desktopDockVisibility(id, session, visible, !visible).catch(() => undefined);
        // Shown again: send the place afresh.
        if (visible) lastGeom.current = undefined;
      }
      if (!visible) return;
      const g = paneGeometry(session, pane, { width: window.innerWidth, height: window.innerHeight }, window.devicePixelRatio);
      if (!g || !geometryChanged(lastGeom.current, g)) return;
      lastGeom.current = g;
      api.desktopDockGeometry(id, g).catch(() => undefined);
    };
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    // A hidden tab runs no animation frames, so a visibility change is handled at once.
    const onVisibility = (): void => {
      if (frame) cancelAnimationFrame(frame);
      update();
    };
    update();
    // After a reload, or a close that did not happen, the app was taken out of this window: ask for it back.
    if (docksRef.current[id]?.mode === "embed") api.desktopDockEmbed(id, session, true).catch(() => undefined);
    const ro = new ResizeObserver(schedule);
    if (paneRef.current) ro.observe(paneRef.current);
    // A dialog opening or closing anywhere in the page.
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["role", "aria-modal", "open", "hidden", "class", "style"] });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("visibilitychange", onVisibility);
    // Catches what no event reports (a zoom change, a layout shift above the pane).
    const tick = window.setInterval(schedule, 1000);
    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(tick);
      if (frame) cancelAnimationFrame(frame);
      // Leaving the view or switching app: the app is minimised until the view shows it again.
      // A session that just ended (Pop out, closed, undocked) has no helper left to tell.
      const now = docksRef.current[id];
      if (now?.session === session && dockIsActive(now)) api.desktopDockVisibility(id, session, false, true).catch(() => undefined);
    };
  }, [session, selected]);

  // An embedded app is a child of the Studio window, and Windows destroys a child window with its
  // parent. Before this page goes away every embedded app (also one whose tab is not selected) is
  // taken out; when the page is still here a moment later, because the close or reload did not
  // happen, it is put back.
  const hasEmbed = embedSessions(docks).length > 0;
  useEffect(() => {
    if (!hasEmbed) return;
    let again = 0;
    const send = (embed: boolean, keepalive: boolean): void => {
      for (const s of embedSessions(docksRef.current)) api.desktopDockEmbed(s.id, s.session, embed, keepalive).catch(() => undefined);
    };
    const onBeforeUnload = (): void => {
      send(false, true);
      window.clearTimeout(again);
      again = window.setTimeout(() => send(true, false), 2000);
    };
    const onPageHide = (): void => {
      window.clearTimeout(again);
      send(false, true);
      const until = performance.now() + UNLOAD_HOLD_MS;
      while (performance.now() < until) {
        /* hold the page: see UNLOAD_HOLD_MS */
      }
    };
    // A page that comes back from the browser's back/forward cache was never unloaded.
    const onPageShow = (e: PageTransitionEvent): void => {
      if (e.persisted) send(true, false);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.clearTimeout(again);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [hasEmbed]);

  // Follow the session's state.
  useEffect(() => {
    if (!interval) return;
    const id = selected;
    const t = window.setInterval(() => {
      api
        .desktopDockStatus(id)
        .then((v) => setDocks((cur) => ({ ...cur, [id]: v })))
        .catch(() => undefined);
    }, interval);
    return () => window.clearInterval(t);
  }, [interval, selected]);

  // A session that ended changes what is open: refresh the list once.
  useEffect(() => {
    if (finalState) void load(true);
  }, [finalState, load]);

  /** Open inside (embed) or Dock over this area (dock). */
  async function hold(mode: DockMode): Promise<void> {
    setBusy(mode);
    setNote(undefined);
    try {
      const v = await api.dockDesktopApp(selected, mode);
      setDocks((cur) => ({ ...cur, [selected]: v }));
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(undefined);
    }
  }

  async function openOwnWindow(): Promise<void> {
    setBusy("open");
    setNote(undefined);
    try {
      const r = await api.openDesktopApp(selected);
      setNote(r.already ? `${name} was already open, so its window was brought back.` : `${name} opened in its own window.`);
      void load(true);
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(undefined);
    }
  }

  async function popOut(): Promise<void> {
    if (!dock) return;
    setBusy("release");
    setNote(undefined);
    try {
      const v = await api.releaseDesktopDock(selected, dock.session);
      setDocks((cur) => ({ ...cur, [selected]: v }));
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(undefined);
    }
  }

  const supported = list?.supported === true;
  // A server from before the this-computer check sends no flag; it only ran on this computer.
  const local = list?.fromThisComputer !== false;
  const usable = supported && local;
  let status: string;
  if (!list) status = err ? "" : "Checking which apps are installed…";
  else if (!usable) status = "";
  else if (!app?.installed) status = `${name} is not installed for this Windows user.`;
  else if (dock) status = dockStatusText(name, dock);
  else {
    const dockNote = DESKTOP_APP_LABELS[selected].dockNote;
    status = `${name}${app.version ? ` ${app.version}` : ""} is installed${app.running ? " and open" : ""}. Open inside puts its window in the area below, as part of this window.${dockNote ? ` ${dockNote}` : ""}`;
  }

  return (
    <section ref={viewRef} aria-label="Desktop apps" data-testid="desktop-apps-view" className="vs-scroll vs-page vs-dapps">
      <header className="vs-page-head">
        <div>
          <h2>Desktop apps</h2>
          <p className="vs-home-dim">Claude, Antigravity and Chrome, opened from Studio, inside this window or docked over it.</p>
        </div>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="desktop-apps-refresh" onClick={() => void load(true)}>
          Refresh
        </button>
      </header>
      <SectionIntro view="desktop-apps" />
      {err && (
        <div role="alert" className="vs-brief-warn">
          {err}
        </div>
      )}
      {list && !supported && (
        <div role="note" className="vs-brief-warn" data-testid="desktop-apps-unsupported">
          Desktop apps open from Studio only when Studio runs on Windows. This Studio runs on {list.hostPlatform}.
        </div>
      )}
      {list && supported && !local && (
        <div role="note" className="vs-brief-warn" data-testid="desktop-apps-not-this-computer">
          Desktop apps open only in Studio on the computer that runs it. This device, for example a paired phone, can't open or dock them.
        </div>
      )}
      {list?.error && (
        <div role="alert" className="vs-brief-warn" data-testid="desktop-apps-error">
          {list.error}
        </div>
      )}

      <div className="vs-dapps-bar">
        <div className="vs-seg" role="group" aria-label="App">
          {DESKTOP_APP_IDS.map((id) => (
            <button key={id} type="button" aria-pressed={selected === id} data-testid={`desktop-app-tab-${id}`} onClick={() => choose(id)}>
              {list?.apps.find((a) => a.id === id)?.name ?? DESKTOP_APP_LABELS[id].name}
              {dockIsActive(docks[id]) && <span className="vs-dapps-dot" aria-label="(docked)" />}
            </button>
          ))}
        </div>
        {usable && app?.installed && (
          <div className="vs-dapps-actions">
            {active ? (
              <button type="button" className="vs-btn" data-testid="desktop-app-popout" disabled={busy !== undefined} onClick={() => void popOut()}>
                {busy === "release" ? "Popping out…" : "Pop out"}
              </button>
            ) : (
              <>
                <button type="button" className="vs-btn" data-testid="desktop-app-dock" disabled={busy !== undefined} onClick={() => void hold("embed")}>
                  {busy === "embed" ? "Opening…" : "Open inside"}
                </button>
                <button
                  type="button"
                  className="vs-btn-ghost vs-btn"
                  data-testid="desktop-app-dock-over"
                  title="Keeps the app a separate window, lined up over this area. Use it for an app that often stops responding: a docked app cannot hold this window up."
                  disabled={busy !== undefined}
                  onClick={() => void hold("dock")}
                >
                  {busy === "dock" ? "Docking…" : "Dock over this area"}
                </button>
                <button type="button" className="vs-btn-ghost vs-btn" data-testid="desktop-app-open" disabled={busy !== undefined} onClick={() => void openOwnWindow()}>
                  {busy === "open" ? "Opening…" : "Open in its own window"}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {status && (
        <p className="vs-dapps-status" role="status" data-testid="desktop-app-status">
          {status}
        </p>
      )}
      {note && (
        <p className="vs-dapps-status" role="status" data-testid="desktop-app-note">
          {note}
        </p>
      )}

      <div ref={paneRef} className="vs-dapps-pane" data-testid="desktop-apps-pane" data-state={dock?.state ?? "none"}>
        {usable && app && !app.installed ? (
          <p>
            Install {name} from{" "}
            <a href={app.download} target="_blank" rel="noopener noreferrer">
              {DESKTOP_APP_LABELS[selected].maker}'s download page
            </a>
            , sign in once, then press Refresh.
          </p>
        ) : active ? (
          <p>{dock?.embedded ? `${name} is inside this area.` : dock?.mode === "embed" && !dock.embedFailed ? `${name} is on its way into this area.` : `${name} is docked over this area.`}</p>
        ) : (
          <p>{usable ? `Press Open inside to show ${name} here.` : supported ? "Nothing can be docked from this device." : "Nothing can be docked on this computer."}</p>
        )}
      </div>
    </section>
  );
}
