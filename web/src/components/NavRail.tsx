/**
 * web/src/components/NavRail.tsx — the grouped navigation (wave 7).
 *
 * Why a left rail and not grouped dropdowns: with 17 views and 4 overlays the
 * flat tab row wrapped to two rows. Dropdowns would fix the wrap by HIDING
 * destinations behind a click (and a hover/focus menu per group); a rail
 * keeps every destination visible with its group label, as the old Vault
 * sidebar did (Overview / The OS / System), scales to more views by
 * scrolling instead of wrapping, and frees the top bar for the brand, the
 * chat layout picker and the tools. It collapses to icons on a narrow
 * desktop (remembered per browser), and on a phone it is an off-canvas
 * drawer opened from the top bar's Menu button.
 *
 * Accessibility:
 *  - a <nav aria-label="Main"> landmark (data-testid view-switch, as the old
 *    tab row was) holding one labelled list per group;
 *  - views are LINKS (`?view=<id>`, so open-in-new-tab and copy-link deep
 *    link) with aria-current="page" on the active one; overlays are buttons
 *    with aria-haspopup="dialog" because they open a dialog;
 *  - collapsed, every item keeps its text as its accessible name (visually
 *    hidden) and a title tooltip with its Alt shortcut;
 *  - the phone drawer is a modal dialog: focus moves to the active item on
 *    open, Tab is kept inside it, everything behind it is inert (App.tsx),
 *    and Escape, the backdrop, the close button and choosing an item all
 *    close it and return focus to the Menu button.
 *
 * Simple view (the default, lib/views.ts railEntries) is a flat list of six
 * pages: Home, Chat, Projects, Vault Brain, Connections, Settings. A page
 * opened another way shows as a seventh entry tagged "Not in menu".
 * "Show all tools" switches to the destinations described next.
 *
 * Phase B: the rail shows the EIGHT destinations (Home, Chat, Work, Inbox,
 * Knowledge, Activity, Connections, Settings; lib/views.ts DESTINATIONS; the
 * legacy Alt+1..0 shortcuts are unchanged).
 * The destination holding the current view expands to its nested tools, which
 * keep their old `?view=<id>` links; every other legacy tool is also in the
 * command palette. Panels is offered only when a plugin exists.
 *
 * Wave 9: an "Apps" group after Overview lists every plugin that declares
 * nav.section "Apps" (components/Apps.tsx, lib/apps.ts). Each is a link to
 * `?view=panels&app=<id>` and opens that plugin's panel full-page; the group
 * is absent when no plugin asks to be an App.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import {
  AppWindow,
  Brain,
  CalendarBlank,
  CalendarCheck,
  ChartLineUp,
  ChatsCircle,
  ClockCounterClockwise,
  Code,
  Cpu,
  CurrencyDollar,
  Database,
  Detective,
  FlowArrow,
  FolderOpen,
  GearSix,
  GraduationCap,
  Hammer,
  HardDrives,
  Heartbeat,
  House,
  Images,
  Lightning,
  ListChecks,
  PlugsConnected,
  SidebarSimple,
  SignOut,
  SquaresFour,
  SunHorizon,
  TerminalWindow,
  Timer,
  Tray,
  Waveform,
  X,
} from "@phosphor-icons/react";
import { APP_VIEWS, DESTINATIONS, NAV_OVERLAYS, destinationOf, navShortcut, destinationTarget, railEntries, readDestLast, shortcutLabel, unavailableViews, viewHref, type AppView, type Destination, type NavOverlay } from "../lib/views";
import { api, logOut } from "../api/client";
import { appHref } from "../lib/apps";
import { setShowAllTools, useShowAllTools } from "../lib/rail-mode";
import { useToolFacts } from "../lib/tool-facts";
import { useStore } from "../store";
import { AppIcon, useApps } from "./Apps";
import { ProjectSwitcher } from "./ProjectSwitcher";
import { useJarvisPrefs } from "./useJarvisPrefs";

const VIEW_ICONS: Record<AppView, ReactNode> = {
  home: <House />,
  connections: <PlugsConnected />,
  brief: <SunHorizon />,
  calendar: <CalendarBlank />,
  "calendar-hub": <CalendarCheck />,
  brain: <Brain />,
  chat: <ChatsCircle />,
  "command-centre": <Lightning />,
  "desktop-apps": <AppWindow />,
  specs: <ListChecks />,
  pipeline: <FlowArrow />,
  "ci-engine": <Cpu />,
  builds: <Hammer />,
  userscripts: <Code />,
  panels: <SquaresFour />,
  files: <FolderOpen />,
  artifacts: <Images />,
  slacker: <Detective />,
  sessions: <ClockCounterClockwise />,
  insights: <ChartLineUp />,
  memory: <Database />,
  health: <Heartbeat />,
  services: <HardDrives />,
  cli: <TerminalWindow />,
  jarvis: <Waveform />,
  inbox: <Tray />,
  settings: <GearSix />,
};
const OVERLAY_ICONS: Record<NavOverlay, ReactNode> = {
  automations: <Timer />,
  lessons: <GraduationCap />,
  usage: <CurrencyDollar />,
  settings: <GearSix />,
};

/** The phone breakpoint, shared with styles.css. */
const PHONE_MQ = "(max-width: 768px)";

/** Plugin count (undefined while loading) so an empty Panels tool is not offered. */
function usePluginCount(): number | undefined {
  const [n, setN] = useState<number | undefined>();
  useEffect(() => {
    let live = true;
    api.getPlugins().then((r) => live && setN(r.plugins.length)).catch(() => live && setN(0));
    return () => {
      live = false;
    };
  }, []);
  return n;
}

export function NavRail() {
  const view = useStore((s) => s.view);
  const appView = useStore((s) => s.appView);
  const panelId = useStore((s) => s.panelId);
  const navOpen = useStore((s) => s.navOpen);
  const navCollapsed = useStore((s) => s.navCollapsed);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const { setView, openApp, setNavOpen, setNavCollapsed, setAutomations, setLessons, setUsage, setSettings } = useStore();
  const apps = useApps();
  const pluginCount = usePluginCount();
  const showAll = useShowAllTools();
  const toolFacts = useToolFacts();
  // Pages that cannot be used on this computer are not offered (lib/views.ts unavailableViews).
  const voiceCommands = useJarvisPrefs().orb;
  const unavailable = unavailableViews({ pluginCount, ...toolFacts, voiceCommands });
  const entries = railEntries(showAll, view, unavailable);
  // All tools: what a destination leaves out. Simple view draws `entries` flat instead.
  const hidden: AppView[] = unavailable.filter((v) => !entries.some((e) => e.view === v));
  const shellRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  // Focus moves INTO the drawer on open (the active item) and BACK to the
  // Menu button on every close route, so a keyboard user is never dropped on
  // <body> as the drawer turns visibility:hidden.
  useEffect(() => {
    if (navOpen) {
      const active = shellRef.current?.querySelector<HTMLElement>("[aria-current=page]") ?? shellRef.current?.querySelector<HTMLElement>("a, button");
      active?.focus();
    } else if (wasOpen.current) {
      document.querySelector<HTMLElement>("[data-testid=nav-toggle]")?.focus();
    }
    wasOpen.current = navOpen;
  }, [navOpen]);

  // The drawer (and the inert background) only make sense at phone width.
  useEffect(() => {
    if (!navOpen || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(PHONE_MQ);
    const onChange = () => {
      if (!mq.matches) setNavOpen(false);
    };
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [navOpen, setNavOpen]);

  /** Keep Tab inside the open drawer (inert stops the background; this wraps the ends). */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>): void {
    if (!navOpen || e.key !== "Tab" || !shellRef.current) return;
    const focusables = [...shellRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")].filter((el) => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function goTo(e: MouseEvent<HTMLAnchorElement>, id: AppView): void {
    // A modified or middle click keeps the browser's own behaviour (open the
    // deep link in a new tab or window); a plain click switches in place.
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setNavOpen(false);
    setView(id);
  }

  /** Wave 9: the same, for an App (its panel full-page). */
  function goToApp(e: MouseEvent<HTMLAnchorElement>, id: string): void {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    setNavOpen(false);
    openApp(id);
  }

  function openOverlay(id: NavOverlay): void {
    setNavOpen(false);
    if (id === "automations") setAutomations(true);
    else if (id === "lessons") setLessons(true);
    else if (id === "usage") setUsage(true);
    else setSettings(true);
  }

  const labelOf = (id: AppView): string => APP_VIEWS.find((v) => v.id === id)?.label ?? id;
  const search = typeof window === "undefined" ? "" : window.location.search;

  /** Simple view: one flat link per page. `extra` marks the open page that is not one of the six. */
  function renderEntry(id: AppView, extra: boolean) {
    const shortcut = navShortcut(id);
    const label = labelOf(id);
    return (
      <li key={id} className="vs-nav-dest" data-active={view === id} data-extra={extra || undefined}>
        <a
          href={viewHref(search, id)}
          className="vs-nav-item"
          data-testid={`view-${id}`}
          aria-current={view === id && !(id === "panels" && appView) ? "page" : undefined}
          title={extra ? `${label}: open now, not in the Simple menu` : shortcut ? `${label} (${shortcut})` : label}
          onClick={(e) => goTo(e, id)}
        >
          <span className="vs-nav-icon" aria-hidden="true">
            {VIEW_ICONS[id]}
          </span>
          <span className="vs-nav-text">{label}</span>
          {extra ? (
            <span className="vs-nav-tag" data-testid="nav-extra-tag">
              Not in menu
            </span>
          ) : (
            shortcut && (
              <kbd className="vs-nav-kbd" aria-hidden="true">
                {shortcutLabel(shortcut)}
              </kbd>
            )
          )}
        </a>
      </li>
    );
  }

  function renderDest(dest: Destination) {
    const active = destinationOf(view).id === dest.id;
    const visible = dest.views.filter((v) => !hidden.includes(v));
    const nested = visible.length > 1 || dest.overlays.length > 0;
    const target = destinationTarget(dest, readDestLast(typeof window === "undefined" ? undefined : window.sessionStorage), hidden);
    const single = dest.views.length === 1;
    const shortcut = single ? navShortcut(target) : null;
    const own = single && view === target && !(target === "panels" && appView);
    const label = dest.label;
    return (
      <li key={dest.id} className="vs-nav-dest" data-active={active}>
        <a
          href={viewHref(search, target)}
          className="vs-nav-item"
          data-testid={single ? `view-${target}` : `nav-dest-${dest.id}`}
          aria-current={own ? "page" : active ? "true" : undefined}
          title={shortcut ? `${label} (${shortcut})` : label}
          onClick={(e) => goTo(e, target)}
        >
          <span className="vs-nav-icon" aria-hidden="true">
            {VIEW_ICONS[single ? target : dest.views[0]!]}
          </span>
          <span className="vs-nav-text">{label}</span>
          {shortcut && (
            <kbd className="vs-nav-kbd" aria-hidden="true">
              {shortcutLabel(shortcut)}
            </kbd>
          )}
        </a>
        {active && nested && (
          <ul className="vs-nav-sub" aria-label={`${label} tools`} data-testid={`nav-sub-${dest.id}`}>
            {visible.map((id) => (
              <li key={id}>
                <a
                  href={viewHref(search, id)}
                  className="vs-nav-item vs-nav-subitem"
                  data-testid={`view-${id}`}
                  aria-current={view === id && !(id === "panels" && appView) ? "page" : undefined}
                  title={navShortcut(id) ? `${labelOf(id)} (${navShortcut(id)})` : labelOf(id)}
                  onClick={(e) => goTo(e, id)}
                >
                  <span className="vs-nav-icon" aria-hidden="true">
                    {VIEW_ICONS[id]}
                  </span>
                  <span className="vs-nav-text">{labelOf(id)}</span>
                  {navShortcut(id) && (
                    <kbd className="vs-nav-kbd" aria-hidden="true">
                      {shortcutLabel(navShortcut(id)!)}
                    </kbd>
                  )}
                </a>
              </li>
            ))}
            {dest.overlays.map((id) => {
              const olabel = NAV_OVERLAYS.find((o) => o.id === id)?.label ?? id;
              return (
                <li key={id}>
                  <button type="button" className="vs-nav-item vs-nav-subitem" data-testid={`${id}-button`} aria-haspopup="dialog" title={olabel} onClick={() => openOverlay(id)}>
                    <span className="vs-nav-icon" aria-hidden="true">
                      {OVERLAY_ICONS[id]}
                    </span>
                    <span className="vs-nav-text">{olabel}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </li>
    );
  }

  return (
    <>
      {navOpen && <div className="vs-drawer-backdrop vs-nav-backdrop" data-testid="nav-backdrop" aria-hidden="true" onClick={() => setNavOpen(false)} />}
      <div
        ref={shellRef}
        id="vs-nav"
        className="vs-nav-shell"
        data-open={navOpen}
        data-collapsed={navCollapsed}
        data-testid="nav-rail"
        inert={sidebarOpen}
        onKeyDown={onKeyDown}
        {...(navOpen ? { role: "dialog", "aria-modal": true, "aria-label": "Navigation" } : {})}
      >
        <div className="vs-nav-drawer-head">
          <strong>Vault Studio</strong>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="nav-close" aria-label="Close navigation" onClick={() => setNavOpen(false)}>
            <X aria-hidden="true" />
          </button>
        </div>
        {/* The active project: Chat, Work and Vault Brain follow it. */}
        <ProjectSwitcher />
        <nav className="vs-nav vs-scroll" aria-label="Main" data-testid="view-switch">
          <ul className="vs-nav-dests" aria-label="Destinations">
            {showAll ? DESTINATIONS.map((d) => renderDest(d)) : entries.map((e) => renderEntry(e.view, e.extra))}
          </ul>
          {/* Wave 9: Apps (plugins that ask to be one), present only when some exist. */}
          {apps && apps.length > 0 && (
            <div className="vs-nav-group" data-testid="nav-group-apps">
              <h2 className="vs-nav-label" id="vs-nav-apps">
                Apps
              </h2>
              <ul aria-labelledby="vs-nav-apps">
                {apps.map((a) => (
                  <li key={a.id}>
                    <a
                      href={appHref(search, a.id)}
                      className="vs-nav-item"
                      data-testid={`nav-app-${a.id}`}
                      aria-current={view === "panels" && appView && panelId === a.id ? "page" : undefined}
                      title={a.title}
                      onClick={(e) => goToApp(e, a.id)}
                    >
                      <span className="vs-nav-icon" aria-hidden="true">
                        <AppIcon name={a.nav?.icon} />
                      </span>
                      <span className="vs-nav-text">{a.title}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </nav>
        <button
          type="button"
          className="vs-nav-item vs-nav-showall"
          data-testid="nav-show-all"
          aria-pressed={showAll}
          title={showAll ? "Show only the six main pages" : "Show every page and tool"}
          onClick={() => setShowAllTools(!showAll)}
        >
          <span className="vs-nav-icon" aria-hidden="true">
            <SquaresFour />
          </span>
          <span className="vs-nav-text">{showAll ? "Simple view" : "Show all tools"}</span>
        </button>
        {/* S5: the rail footer's Log out (a paired phone is also revoked). */}
        <button type="button" className="vs-nav-item vs-nav-logout" data-testid="nav-logout" title="Log out" onClick={() => void logOut()}>
          <span className="vs-nav-icon" aria-hidden="true">
            <SignOut />
          </span>
          <span className="vs-nav-text">Log out</span>
        </button>
        <button
          type="button"
          className="vs-nav-item vs-nav-collapse"
          data-testid="nav-collapse"
          aria-controls="vs-nav"
          aria-expanded={!navCollapsed}
          title={navCollapsed ? "Expand navigation" : "Collapse navigation"}
          onClick={() => setNavCollapsed(!navCollapsed)}
        >
          <span className="vs-nav-icon" aria-hidden="true">
            <SidebarSimple />
          </span>
          <span className="vs-nav-text">{navCollapsed ? "Expand" : "Collapse"}</span>
        </button>
      </div>
    </>
  );
}
