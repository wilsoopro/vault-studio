/**
 * web/src/pages/DesktopApps.tsx — Desktop apps: open Claude desktop, the Antigravity IDE or Google Chrome
 * from Studio (Windows only), in their own window or docked inside this view's pane.
 *
 * Open inside starts a dock session on the server (server/desktop-apps.ts). Until the helper has found
 * this Studio window, the page title carries the session's marker. The pane's place (CSS pixels in the
 * viewport, the viewport size and devicePixelRatio) is sent whenever it changes; the helper turns it
 * into screen pixels from the Studio window's own client area and keeps the app's real window over it.
 * Leaving the view, switching app or hiding the tab minimises the docked app; coming back restores it.
 * So does a Studio dialog (the command palette, JARVIS, Settings, a confirm step) opening over the
 * pane, which would otherwise be hidden behind the app. Pop out ends docking and the app goes back to
 * its own place.
 *
 * On another device (a paired phone) the server says fromThisComputer:false: the view explains that
 * and offers no buttons, and the server refuses its requests anyway.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { DESKTOP_APP_IDS, DESKTOP_APP_LABELS, dockIsActive, type DesktopAppId, type DesktopAppList, type DockGeometry, type DockSessionView } from "@shared/desktop-apps";
import { api } from "../api/client";
import { SectionIntro } from "../components/SectionIntro";
import { DIALOG_SELECTOR, dialogCoversPane, dockStatusText, geometryChanged, needsMarker, paneGeometry, pollInterval, stripDockMarker, withDockMarker, type Box } from "../lib/desktop-apps";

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
  const [busy, setBusy] = useState<"dock" | "open" | "release" | undefined>();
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

  async function openInside(): Promise<void> {
    setBusy("dock");
    setNote(undefined);
    try {
      const v = await api.dockDesktopApp(selected);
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
    status = `${name}${app.version ? ` ${app.version}` : ""} is installed${app.running ? " and open" : ""}. Open inside docks its window over the area below.${dockNote ? ` ${dockNote}` : ""}`;
  }

  return (
    <section ref={viewRef} aria-label="Desktop apps" data-testid="desktop-apps-view" className="vs-scroll vs-page vs-dapps">
      <header className="vs-page-head">
        <div>
          <h2>Desktop apps</h2>
          <p className="vs-home-dim">Claude, Antigravity and Chrome, opened from Studio or docked inside it.</p>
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
                <button type="button" className="vs-btn" data-testid="desktop-app-dock" disabled={busy !== undefined} onClick={() => void openInside()}>
                  {busy === "dock" ? "Opening…" : "Open inside"}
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
          <p>{name} is docked over this area.</p>
        ) : (
          <p>{usable ? `Press Open inside to show ${name} here.` : supported ? "Nothing can be docked from this device." : "Nothing can be docked on this computer."}</p>
        )}
      </div>
    </section>
  );
}
