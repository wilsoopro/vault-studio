/**
 * web/src/App.tsx — the application shell: top bar, YOLO banner, sidebar, the
 * split-pane workspace, and the global overlays (command palette, optimiser
 * modal, settings). Global keyboard: Ctrl/Cmd+K toggles the command palette.
 *
 * Phase 3 adds a top-level view switch (Chat | Command Centre | CI Engine) in
 * the header; Alt+1/2/3 select a view. The chat workspace stays MOUNTED while
 * another view is shown (hidden, not unmounted) so drafts, scroll position and
 * any in-flight stream survive a round trip. Overlays render over every view.
 *
 * Wave 1 adds Home (first, where a new tab lands) and Panels to the switch
 * (Alt+1..5), a one-line SectionIntro per view, and the once-per-session
 * opening intro (VaultIntro), which sits above everything else.
 *
 * Wave 2 adds the Morning brief and Vault Brain views (Alt+6, Alt+7).
 *
 * Wave 3 renames the build viewer to Builds (Alt+4) and adds CI Engine
 * (capture + mining, Alt+8), Userscripts (Alt+9) and Insights (Alt+0).
 *
 * Wave 4 adds Pipeline (#8) as the eleventh view; it has no Alt shortcut.
 *
 * Wave 5 adds Sessions (#12), Calendar (#13) and Memory (#14), also without
 * an Alt shortcut (the command palette reaches every view).
 *
 * Wave 6 adds the ops surfaces Health (#18), Services (#19) and CLI (#20),
 * likewise without an Alt shortcut.
 *
 * Overhaul W2-D adds Files (pages/Files.tsx), in the Workspace group.
 * S4 adds Artifacts (pages/Artifacts.tsx), after Files.
 *
 * S7 adds the first-run setup wizard (components/SetupWizard.tsx), an overlay
 * the store opens at load while <home>/setup.json says setup was not finished.
 *
 * Wave 7 replaces the flat tab row (17 views wrapped it to two rows) with
 * the grouped navigation rail (components/NavRail.tsx: Overview, Workspace,
 * System, the overlays at the end of System). The top bar keeps the brand,
 * the chat layout picker, the theme and the command palette; on a phone it
 * gets a Menu button that opens the rail as a drawer (the More menu it
 * replaces is gone). Deep links (?view=), Alt+1..0 and the sessions drawer
 * are unchanged. The Matrix theme (#30) mounts its rain canvas here, behind
 * everything.
 *
 * Overhaul G adds the multi-chat tab strip (components/TabStrip.tsx) above
 * the pane grid, and its shortcuts: Alt+Shift+T new chat tab, Alt+Shift+W
 * close the active tab, Alt+Shift+1..9 open tab N (see DESIGN-multichat).
 *
 * Edition 3 (B) adds JARVIS: the view (pages/Jarvis.tsx) and, on every page,
 * the top-bar button, the Ctrl+Alt+J overlay and the `vs:jarvis-open` event
 * (components/JarvisHost.tsx, which owns that document keydown listener).
 */
import { lazy, Suspense, useEffect } from "react";
import { APP_VIEWS, useStore } from "./store";
import { rememberDestView } from "./lib/views";
import "./styles/navigation.css";
import { applyTheme, nextTheme, themeInfo } from "./lib/theme";
import { escapeAllowed, topEscapeLayer } from "./lib/escape";
import { signInHint } from "./lib/onboarding";
import { Sidebar } from "./components/Sidebar";
import { PaneGrid } from "./components/PaneGrid";
import { TabStrip } from "./components/TabStrip";
import { YoloBanner } from "./components/YoloBanner";
import { ServerDownBanner } from "./components/ServerDownBanner";
import { CommandPalette } from "./components/CommandPalette";
import { OptimizeModal } from "./components/OptimizeModal";
import { NavRail } from "./components/NavRail";
import { MatrixRain } from "./components/MatrixRain";
import { Settings, SettingsPage } from "./pages/Settings";
import { Automations } from "./pages/Automations";
import { Lessons } from "./pages/Lessons";
import { Usage } from "./pages/Usage";
import { CommandCentre } from "./pages/CommandCentre";
import { Builds } from "./pages/Builds";
import { CiEngine } from "./pages/CiEngine";
import { Userscripts } from "./pages/Userscripts";
import { Insights } from "./pages/Insights";
import { Sessions } from "./pages/Sessions";
import { Calendar } from "./pages/Calendar";
import { CalendarHub } from "./pages/CalendarHub";
import { Memory } from "./pages/Memory";
import { Health } from "./pages/Health";
import { Services } from "./pages/Services";
import { DesktopApps } from "./pages/DesktopApps";
import { Cli } from "./pages/Cli";
import { Files } from "./pages/Files";
import { Artifacts } from "./pages/Artifacts";
import { Slacker } from "./pages/Slacker";
import { ToolMissing } from "./components/ToolMissing";
import { refreshToolFacts, useToolFacts } from "./lib/tool-facts";
import { Pipeline } from "./pages/Pipeline";
import { Specs } from "./pages/Specs";
import { Home } from "./pages/Home";
import { Panels } from "./pages/Panels";
import { Brief } from "./pages/Brief";
import { Brain } from "./pages/Brain";
import { JarvisPage } from "./pages/Jarvis";
import { JarvisHost, VoiceCommandsButton } from "./components/JarvisHost";
import { useJarvisPrefs } from "./components/useJarvisPrefs";
import { useShowAllTools } from "./lib/rail-mode";
import { CalendarHubNotifier } from "./components/CalendarHubNotifier";
import { VaultIntro } from "./components/VaultIntro";
import { SetupWizard } from "./components/SetupWizard";
import { SETUP_PROGRESS_KEY, progressAtStepOne, setUpAiTarget } from "./lib/setup-wizard";
import { SectionIntro } from "./components/SectionIntro";

const Inbox = lazy(() => import("./pages/Inbox").then((m) => ({ default: m.Inbox })));
const Connections = lazy(() => import("./pages/Connections").then((m) => ({ default: m.Connections })));

/**
 * Site Decoder needs an outside program: without it a direct link shows one
 * line and Back, not the page. Mounted inside <main>, so the facts are read
 * after sign-in (a read before it would fail and count as "not installed").
 */
function SiteDecoderGate() {
  const { siteDecoder, failed } = useToolFacts();
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  // Ask again each time the page opens: the program may have been installed,
  // or its location saved, since the first read (joins a read still running).
  useEffect(() => {
    void refreshToolFacts();
  }, []);
  if (siteDecoder === undefined) {
    // The check itself failed (twice): say so and offer a retry, not "not installed".
    if (failed.siteDecoder) {
      return (
        <section aria-label="Site Decoder" data-testid="tool-check-failed" className="vs-tool-missing">
          <h2>Site Decoder</h2>
          <p>Vault Studio could not check for this tool.</p>
          <button type="button" className="vs-btn" data-testid="tool-check-retry" onClick={() => void refreshToolFacts({ force: true })}>
            Try again
          </button>
        </section>
      );
    }
    return <p role="status">Loading…</p>;
  }
  // "Set its location" opens the Site Decoder settings, which the menu and the board hide while the program is missing.
  return siteDecoder ? <Slacker /> : <ToolMissing name="Site Decoder" onSetLocation={() => openSettingsAt("slacker")} />;
}

/**
 * Voice commands is off until it is turned on in Settings. While it is off a
 * direct link shows one line and a way to Settings; the page is not mounted,
 * so nothing asks the server for its status.
 */
function VoiceCommandsGate() {
  const on = useJarvisPrefs().orb;
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  if (on) return <JarvisPage />;
  return (
    <section aria-label="Voice commands" data-testid="voice-off" className="vs-tool-missing">
      <h2>Voice commands</h2>
      <p>Voice commands is turned off.</p>
      <button type="button" className="vs-btn" data-testid="voice-off-settings" onClick={() => openSettingsAt("voice")}>
        Open Settings
      </button>
    </section>
  );
}

export function App() {
  const ready = useStore((s) => s.ready);
  const authError = useStore((s) => s.authError);
  const theme = useStore((s) => s.theme);
  const rainEnabled = useStore((s) => s.rainEnabled);
  const layout = useStore((s) => s.layout);
  const showAllTools = useShowAllTools();
  const view = useStore((s) => s.view);
  const needsSetup = useStore((s) => s.config?.needsSetup ?? false);
  const introAutomations = useStore((s) => s.config?.intro?.runAutomations);
  const sidebarOpen = useStore((s) => s.sidebarOpen);
  const navOpen = useStore((s) => s.navOpen);
  const { bootstrap, setLayout, setTheme, setPalette, setSettings, setView, setSidebarOpen, setNavOpen } = useStore();

  useEffect(() => {
    applyTheme(document.documentElement, theme);
    void bootstrap();
    // bootstrap/theme run once at mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The "No AI is set up yet" banner's button: the wizard at step 1, or Settings > Your AI once setup was finished. */
  function setUpAi() {
    if (setUpAiTarget(useStore.getState().setupStatus?.complete) === "settings") {
      useStore.getState().openProviderSetup();
      return;
    }
    try {
      window.localStorage.setItem(SETUP_PROGRESS_KEY, progressAtStepOne(window.localStorage.getItem(SETUP_PROGRESS_KEY)));
    } catch {
      /* blocked storage: the wizard starts at step 1 anyway */
    }
    useStore.getState().openSetup();
  }

  // Remember the nested tool used in each destination (per tab).
  useEffect(() => {
    try {
      rememberDestView(window.sessionStorage, view);
    } catch {
      /* storage blocked */
    }
  }, [view]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // ui-themes: one Escape closes ONE layer, topmost first (palette, then
      // the open modal, then the phone drawer); see lib/escape.ts. A layer
      // that handled Escape itself (the palette input preventDefaults; the
      // ops ConfirmDialog stops propagation) has already closed, so skip.
      // A modal also ignores Escape typed in a field or ending an IME
      // composition (escapeAllowed), so an unsaved draft is never discarded.
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        const s = useStore.getState();
        const layer = topEscapeLayer({ ...s, optimizeOpen: Boolean(s.optimizeModal) });
        if (!layer || !escapeAllowed(layer, e)) return;
        e.preventDefault();
        if (layer === "palette") s.setPalette(false);
        else if (layer === "usage") s.setUsage(false);
        else if (layer === "lessons") s.setLessons(false);
        else if (layer === "automations") s.setAutomations(false);
        else if (layer === "settings") s.setSettings(false);
        else if (layer === "optimize") s.closeOptimize();
        else if (layer === "nav") setNavOpen(false);
        else setSidebarOpen(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(!useStore.getState().paletteOpen);
        return;
      }
      // Overhaul G: chat tab shortcuts on Alt+Shift (Ctrl+T / Ctrl+W are the
      // browser's own and never reach the page; Alt+digit stays the view
      // switch below). e.code, as below, because macOS Option+Shift changes
      // e.key. T = new chat tab, 1..9 = tab N (both bring up the chat view),
      // W = close the active tab (chat view only, so nothing unseen closes).
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const s = useStore.getState();
        if (e.code === "KeyT" || /^Digit[1-9]$/.test(e.code)) {
          const target = e.code === "KeyT" ? undefined : s.tabs[Number(e.code.slice(5)) - 1];
          if (e.code !== "KeyT" && !target) return;
          e.preventDefault();
          if (s.navOpen) setNavOpen(false);
          if (s.view !== "chat") setView("chat");
          if (target) void s.activateTab(target.id);
          else void s.newTab();
          return;
        }
        if (e.code === "KeyW" && s.view === "chat" && s.activeTabId) {
          e.preventDefault();
          s.closeTab(s.activeTabId);
          return;
        }
      }
      // Alt+1..9 and Alt+0 select a view (APP_VIEWS order; 0 is the tenth),
      // UNCHANGED by Phase B so old muscle memory and clients keep working.
      // Match on e.code (physical key): on macOS Option+digit produces a
      // symbol in e.key. Ctrl/Cmd+digit is left to the browser; Alt+Shift+digit
      // is a chat tab (above).
      if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && /^Digit[0-9]$/.test(e.code)) {
        const n = Number(e.code.slice(5));
        const target = APP_VIEWS[(n === 0 ? 10 : n) - 1];
        if (target) {
          e.preventDefault();
          // With the phone nav drawer open, the switch would happen behind a
          // modal: close the drawer first (focus goes back to Menu).
          if (useStore.getState().navOpen) setNavOpen(false);
          setView(target.id);
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPalette, setView, setSidebarOpen, setNavOpen]);

  if (!ready) {
    return <div style={{ display: "grid", placeItems: "center", height: "100%" }} data-testid="loading">Loading…</div>;
  }
  if (authError) {
    return (
      <div style={{ display: "grid", placeItems: "center", height: "100%", padding: 24 }} data-testid="auth-error">
        <div className="vs-card" style={{ padding: 20, maxWidth: 460 }}>
          <h2 style={{ marginTop: 0 }}>Not authenticated</h2>
          <p>{authError}</p>
          <p style={{ color: "var(--text-dim)" }} data-testid="auth-error-hint">
            {/* S1 onboarding: /api/server-info is token-gated too, so the data
                home is not known here; signInHint() names the default. */}
            {signInHint()}
          </p>
          {/* qr-pair: the server's sign-in page takes a pasted token (POST, never in the URL). */}
          <a className="vs-btn" href="/login" data-testid="auth-error-signin">Sign in with a token</a>
        </div>
      </div>
    );
  }

  const nextLabel = themeInfo(nextTheme(theme)).label;
  // ui-themes / wave 7: while a phone drawer is open (sessions or navigation)
  // it is a modal dialog, so everything behind it is `inert`: unreachable by
  // Tab, pointer and screen-reader swipe. Both drawers only open on phone
  // widths (each closes itself when the viewport widens), so desktop is
  // never left inert.
  const behindDrawer = sidebarOpen || navOpen;
  return (
    <div className="vs-app">
      <a className="vs-skip-link" href="#vs-main-content" inert={behindDrawer}>Skip to content</a>
      {/* Wave 7 (#30): the Matrix rain, behind everything, only in that theme.
          Overhaul W3-H: Settings > Appearance can switch it off per browser. */}
      {theme === "matrix" && rainEnabled && <MatrixRain />}
      <div inert={behindDrawer} style={{ display: "contents" }}>
        <ServerDownBanner />
        <YoloBanner />
      </div>
      {/* Wave 7: one row on every width: menu buttons, brand, the chat layout
          picker, then the theme and the command palette. The views live in
          the navigation rail. */}
      <header className="vs-topbar" inert={behindDrawer}>
        <button
          type="button"
          className="vs-btn-ghost vs-btn vs-nav-toggle"
          data-testid="nav-toggle"
          aria-controls="vs-nav"
          aria-expanded={navOpen}
          onClick={() => {
            setSidebarOpen(false);
            setNavOpen(!navOpen);
          }}
        >
          Menu
        </button>
        {view === "chat" && (
          <button
            type="button"
            className="vs-btn-ghost vs-btn vs-menu-btn"
            data-testid="sidebar-toggle"
            aria-label="Chats"
            aria-controls="vs-sidebar"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            {/* Drawn with CSS bars: the ☰ glyph is missing from common
                system fonts (renders as an empty box on some phones). */}
            <span className="vs-menu-icon" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </button>
        )}
        <strong className="vs-brand">Vault Studio</strong>
        {/* Simple view has no pane layout picker: it stays on the layout already chosen (one pane for a new user). */}
        {view === "chat" && showAllTools && (
          <div className="vs-topbar-nav">
            <div className="vs-seg" role="group" aria-label="Pane layout" data-testid="layout-picker">
              {([1, 2, 4] as const).map((n) => (
                <button key={n} type="button" aria-pressed={layout === n} data-testid={`layout-${n}`} onClick={() => setLayout(n)}>
                  {n === 1 ? "Single" : n === 2 ? "2 panes" : "4 panes"}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="vs-topbar-spacer" />
        {/* Cycles through every theme; Settings → Appearance picks one directly. */}
        <button
          type="button"
          className="vs-btn-ghost vs-btn vs-theme-toggle"
          data-testid="theme-toggle"
          aria-label={`Theme: ${themeInfo(theme).label}. Switch to ${nextLabel}`}
          title={`Theme: ${themeInfo(theme).label} (click for ${nextLabel})`}
          onClick={() => setTheme(nextTheme(theme))}
        >
          {themeInfo(theme).scheme === "dark" ? "☾" : "☀"}
        </button>
        <div className="vs-topbar-tools">
          {/* Shown only while Voice commands is turned on (Settings > Assistant > Advanced). */}
          <VoiceCommandsButton />
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="palette-button" aria-label="Command palette" title="Command palette (Ctrl+K)" onClick={() => setPalette(true)}>
            ⌘K
          </button>
        </div>
      </header>
      <div className="vs-body">
        <NavRail />
        <main id="vs-main-content" tabIndex={-1} className="vs-main" inert={navOpen}>
          {needsSetup && view !== "connections" && (
            <div
              data-testid="setup-banner"
              inert={sidebarOpen}
              style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 12px", background: "var(--bg-elevated)", borderBottom: "1px solid var(--border)" }}
            >
              <span>No AI is set up yet.</span>
              <button type="button" className="vs-btn" data-testid="setup-open-settings" onClick={setUpAi}>
                Set up your AI
              </button>
            </div>
          )}
          {/* Wave 1: chat has no title row, so its intro is a slim strip above the
              panes; dismissed, it takes no space (restore from Settings → Home).
              Simple view shows none: its one pane needs no explaining. */}
          {view === "chat" && showAllTools && (
            <div className="vs-chat-intro" inert={sidebarOpen}>
              <SectionIntro view="chat" compact />
            </div>
          )}
          {/* Chat stays mounted but hidden when another view is active. */}
          <div data-testid="chat-view" className="vs-chat-view" hidden={view !== "chat"} style={{ display: view === "chat" ? "flex" : "none", flex: 1, minHeight: 0 }}>
            <Sidebar />
            {/* Overhaul G: the tab strip (every open chat) sits above the panes. */}
            <div className="vs-chat-main">
              <TabStrip />
              <PaneGrid />
            </div>
          </div>
          {view === "home" && <Home />}
          {view === "inbox" && <Suspense fallback={<p role="status">Loading inbox…</p>}><Inbox /></Suspense>}
          {view === "settings" && <SettingsPage />}
          {view === "connections" && <Suspense fallback={<p role="status">Loading connections…</p>}><Connections /></Suspense>}
          {view === "command-centre" && <CommandCentre />}
          {view === "builds" && <Builds />}
          {view === "ci-engine" && <CiEngine />}
          {view === "panels" && <Panels />}
          {view === "brief" && <Brief />}
          {view === "brain" && <Brain />}
          {view === "userscripts" && <Userscripts />}
          {view === "insights" && <Insights />}
          {view === "pipeline" && <Pipeline />}
          {view === "specs" && <Specs />}
          {view === "sessions" && <Sessions />}
          {view === "calendar" && <Calendar />}
          {view === "calendar-hub" && <CalendarHub />}
          {view === "memory" && <Memory />}
          {view === "health" && <Health />}
          {view === "services" && <Services />}
          {view === "desktop-apps" && <DesktopApps />}
          {view === "cli" && <Cli />}
          {view === "files" && <Files />}
          {view === "artifacts" && <Artifacts />}
          {view === "jarvis" && <VoiceCommandsGate />}
          {/* Site Decoder needs an outside program: without it a direct link shows one line, not the page. */}
          {view === "slacker" && <SiteDecoderGate />}
        </main>
      </div>
      {/* Edition 3 (B): the JARVIS overlay, over every view (its button is in the top bar). */}
      <JarvisHost />
      {/* Calendar Hub: browser notifications for fired reminders, on every view. */}
      <CalendarHubNotifier />
      <CommandPalette />
      <OptimizeModal />
      <Settings />
      <Automations />
      <Lessons />
      <Usage />
      {/* S7: the first-run setup wizard (opens itself until setup.json says it was finished). */}
      <SetupWizard />
      <VaultIntro runAutomations={introAutomations ?? []} />
    </div>
  );
}
