/**
 * web/src/pages/Panels.tsx — the Panels view: plugin panels (wave 1, F1).
 *
 * Each panel is GET /api/plugins/:id/panel in an iframe with
 * sandbox="allow-scripts" and NO allow-same-origin, so the plugin's script
 * runs with an opaque origin: it cannot read this page, its storage or the
 * sign-in cookie, and (with the server's CSP connect-src 'none') it cannot
 * fetch anything. It gets data only by asking this page over postMessage;
 * see lib/plugin-bridge.ts for exactly what is relayed.
 *
 * Wave 9: a plugin listed as an App (nav.section "Apps") opens here
 * full-page from the navigation rail or a Home card (store `appView`): the
 * same sandboxed frame and bridge, without the panel tab row.
 */
import { useEffect, useRef, useState } from "react";
import { api, type PluginInfo } from "../api/client";
import { useStore } from "../store";
import { SectionIntro } from "../components/SectionIntro";
import { AppIcon } from "../components/AppCard";
import { bridgeInit, bridgeRequest, bridgeUrl, PANEL_THEME_VARS } from "../lib/plugin-bridge";

function themeVars(): Record<string, string> {
  const cs = getComputedStyle(document.documentElement);
  return Object.fromEntries(PANEL_THEME_VARS.map((v) => [v, cs.getPropertyValue(v).trim()]));
}

function PanelFrame({ plugin, full = false }: { plugin: PluginInfo; full?: boolean }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const theme = useStore((s) => s.theme);

  // The bridge. Security: answer only messages from THIS iframe's window.
  // Replies use targetOrigin "*" because a sandboxed frame's origin is opaque
  // ("null") and cannot be named; they are posted to that one window only.
  useEffect(() => {
    function onMessage(ev: MessageEvent): void {
      const win = ref.current?.contentWindow;
      if (!win || ev.source !== win) return;
      const r = bridgeRequest(ev.data);
      if (!r) return;
      void fetch(bridgeUrl(plugin.id, r.path), bridgeInit(r.method, r.body))
        .then(async (res) => {
          let body: unknown = null;
          try {
            body = await res.json();
          } catch {
            body = null; // only JSON is relayed
          }
          win.postMessage({ vsPlugin: 1, type: "response", reqId: r.reqId, status: res.status, body }, "*");
        })
        .catch(() => win.postMessage({ vsPlugin: 1, type: "response", reqId: r.reqId, status: 0, body: null }, "*"));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [plugin.id]);

  function sendTheme(): void {
    ref.current?.contentWindow?.postMessage({ vsPlugin: 1, type: "theme", theme, vars: themeVars() }, "*");
  }
  // Re-send on a theme switch so the panel follows the app.
  useEffect(() => {
    sendTheme();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme]);

  return (
    <iframe
      ref={ref}
      className={full ? "vs-panel-frame vs-panel-frame-full" : "vs-panel-frame"}
      data-testid={`panel-frame-${plugin.id}`}
      title={`${plugin.title} panel`}
      src={`/api/plugins/${encodeURIComponent(plugin.id)}/panel`}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onLoad={sendTheme}
    />
  );
}

export function Panels() {
  const panelId = useStore((s) => s.panelId);
  const appView = useStore((s) => s.appView);
  const openPanel = useStore((s) => s.openPanel);
  const setView = useStore((s) => s.setView);
  const [plugins, setPlugins] = useState<PluginInfo[] | undefined>();
  const [err, setErr] = useState<string | undefined>();

  useEffect(() => {
    api
      .getPlugins()
      .then((r) => setPlugins(r.plugins.filter((p) => p.hasPanel)))
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
  }, []);

  const selected = plugins?.find((p) => p.id === panelId) ?? plugins?.[0];
  // Wave 9: an App opens full-page: its own title, no panel tab row, and the
  // frame takes the height of the view. An unknown app id falls back to the
  // ordinary Panels view (first panel) so a stale link is never a dead end.
  const app = appView && plugins ? plugins.find((p) => p.id === panelId) : undefined;
  const staleApp = appView && plugins !== undefined && !app;
  useEffect(() => {
    // setView clears appView and drops app= from the address bar.
    if (staleApp) setView("panels");
  }, [staleApp, setView]);
  // While an App deep link loads, show a quiet placeholder, not the Panels page.
  if (appView && plugins === undefined && !err) {
    return <section aria-label="App" aria-busy="true" data-testid="app-view-loading" className="vs-panels" style={{ flex: 1, minHeight: 0, padding: 16 }} />;
  }
  if (app) {
    return (
      <section aria-label={app.title} data-testid="app-view" className="vs-scroll vs-panels vs-app-page" style={{ flex: 1, minHeight: 0, padding: 16 }}>
        <div className="vs-app-page-head">
          <span className="vs-nav-icon" aria-hidden="true">
            <AppIcon name={app.nav?.icon} />
          </span>
          <h2 style={{ margin: 0 }}>{app.title}</h2>
          <span className="vs-topbar-spacer" />
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="app-all-panels" onClick={() => openPanel(app.id)}>
            All panels
          </button>
        </div>
        <PanelFrame key={app.id} plugin={app} full />
      </section>
    );
  }

  return (
    <section aria-label="Panels" data-testid="panels-view" className="vs-scroll vs-panels" style={{ flex: 1, minHeight: 0, padding: 16 }}>
      <h2 style={{ margin: 0 }}>Panels</h2>
      <SectionIntro view="panels" />
      {err && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>Could not load panels: {err}</div>}
      {plugins && plugins.length === 0 && (
        <p style={{ color: "var(--text-dim)" }}>
          No plugin panels yet. Put a plugin in <span className="mono">$VAULT_STUDIO_HOME/plugins/&lt;id&gt;/plugin.mjs</span> and restart.
        </p>
      )}
      {plugins && plugins.length > 0 && (
        <>
          <div className="vs-seg" role="group" aria-label="Panel" style={{ margin: "10px 0" }}>
            {plugins.map((p) => (
              <button key={p.id} type="button" data-testid={`panel-tab-${p.id}`} aria-pressed={selected?.id === p.id} onClick={() => openPanel(p.id)}>
                {p.title}
              </button>
            ))}
          </div>
          {/* key: a fresh frame (and bridge) per plugin, never a reused window. */}
          {selected && <PanelFrame key={selected.id} plugin={selected} />}
        </>
      )}
    </section>
  );
}
