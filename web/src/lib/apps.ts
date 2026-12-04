/**
 * web/src/lib/apps.ts — wave 9: plugins listed as Apps.
 *
 * A plugin that declares `nav: { section: "Apps" }` (server/plugins/api.ts)
 * gets an entry in the navigation rail's Apps group and a card on Home.
 * Opening one shows its panel full-page: the Panels view with that plugin
 * preselected and the panel tab row hidden (store `appView`). The address bar
 * says `?view=panels&app=<id>`, so an app deep-links like any view.
 *
 * Everything here is pure (no React, no DOM) so it is unit-tested in node.
 */
import type { PluginInfo, PluginSummary } from "../api/client";

/** The server's plugin id rule (loader.ts PLUGIN_ID_RE); the builtin "example" passes it too. */
export const APP_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The query parameter naming the open app. */
export const APP_PARAM = "app";

/**
 * The plugins shown as Apps, in rail order: `nav.order` ascending (unset
 * counts as 0), then title, then id. Only plugins with a panel qualify,
 * because opening an app means showing its panel.
 */
export function navApps(plugins: readonly PluginInfo[]): PluginInfo[] {
  return plugins
    .filter((p) => p.nav?.section === "Apps" && p.hasPanel && APP_ID_RE.test(p.id))
    .sort((a, b) => (a.nav?.order ?? 0) - (b.nav?.order ?? 0) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

/** `?view=panels&app=<id>`, keeping every other query parameter. */
export function appHref(search: string, id: string): string {
  const q = new URLSearchParams(search);
  q.set("view", "panels");
  q.set(APP_PARAM, id);
  return `?${q.toString()}`;
}

/** The app a page load opens (`?view=panels&app=<id>`), or undefined. */
export function appFromSearch(search: string): string | undefined {
  const q = new URLSearchParams(search);
  const id = q.get(APP_PARAM);
  return q.get("view") === "panels" && id !== null && APP_ID_RE.test(id) ? id : undefined;
}

/** The store's initial app state for a page load. */
export function initialApp(search: string): { panelId?: string; appView: boolean } {
  const id = appFromSearch(search);
  return id ? { panelId: id, appView: true } : { appView: false };
}

/** The word a Home card shows for a summary state. */
export const SUMMARY_STATE_LABEL: Record<PluginSummary["state"], string> = {
  ok: "OK",
  warn: "Warning",
  off: "Off",
  error: "Error",
};

/** What a card shows before (or without) a summary. */
export type AppCardStatus = { kind: "loading" } | { kind: "none" } | { kind: "summary"; summary: PluginSummary };

/** Coerce whatever the summary route answered into something safe to render. */
export function summaryStatus(raw: unknown): AppCardStatus {
  if (typeof raw !== "object" || raw === null) return { kind: "summary", summary: { state: "error", headline: "Status unavailable" } };
  const r = raw as Record<string, unknown>;
  const state = typeof r["state"] === "string" && Object.hasOwn(SUMMARY_STATE_LABEL, r["state"]) ? (r["state"] as PluginSummary["state"]) : "error";
  const headline = typeof r["headline"] === "string" && r["headline"].trim() !== "" ? r["headline"].trim().slice(0, 160) : "Status unavailable";
  const detail = typeof r["detail"] === "string" && r["detail"].trim() !== "" ? r["detail"].trim().slice(0, 500) : undefined;
  return { kind: "summary", summary: detail === undefined ? { state, headline } : { state, headline, detail } };
}
