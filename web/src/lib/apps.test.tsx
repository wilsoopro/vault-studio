/**
 * web/src/lib/apps.test.tsx — wave 9: plugins listed as Apps. The pure
 * helpers (order, deep links, summary coercion), the icon lookup and the
 * Home card markup (react-dom/server, no DOM).
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppWindow, CurrencyBtc } from "@phosphor-icons/react";
import type { PluginInfo } from "../api/client";
import { APP_ID_RE, SUMMARY_STATE_LABEL, appFromSearch, appHref, initialApp, navApps, summaryStatus } from "./apps";
import { viewHref } from "./views";
import { APP_ICONS, AppCard, appIcon } from "../components/AppCard";

const p = (id: string, title: string, extra: Partial<PluginInfo> = {}): PluginInfo => ({ id, title, hasPanel: true, source: "home", ...extra });

describe("navApps", () => {
  it("keeps only Apps with a panel, ordered by nav.order then title then id", () => {
    const list = [
      p("zeta", "Zeta", { nav: { section: "Apps" } }),
      p("alpha", "Alpha", { nav: { section: "Apps", order: 5 } }),
      p("beta", "Beta", { nav: { section: "Apps", order: -1 } }),
      p("plain", "Plain"),
      p("nopanel", "No panel", { hasPanel: false, nav: { section: "Apps" } }),
      p("aaa", "Zeta", { nav: { section: "Apps" } }),
      p("Bad.Id", "Bad", { nav: { section: "Apps" } }),
    ];
    expect(navApps(list).map((a) => a.id)).toEqual(["beta", "aaa", "zeta", "alpha"]);
  });

  it("is empty for an older server's catalogue (no nav at all)", () => {
    expect(navApps([p("example", "Example Panel")])).toEqual([]);
  });
});

describe("app deep links", () => {
  it("appHref sets view=panels and app, keeping other parameters", () => {
    expect(appHref("?token=t&view=home", "carrybot")).toBe("?token=t&view=panels&app=carrybot");
  });

  it("appFromSearch only accepts a plain id with view=panels", () => {
    expect(appFromSearch("?view=panels&app=kiro-guard")).toBe("kiro-guard");
    expect(appFromSearch("?view=home&app=kiro-guard")).toBeUndefined();
    expect(appFromSearch("?view=panels&app=../x")).toBeUndefined();
    expect(appFromSearch("?view=panels")).toBeUndefined();
    expect(APP_ID_RE.test("Upper")).toBe(false);
  });

  it("initialApp opens the app full-page, or nothing", () => {
    expect(initialApp("?view=panels&app=example")).toEqual({ panelId: "example", appView: true });
    expect(initialApp("?view=panels")).toEqual({ appView: false });
  });

  it("viewHref leaves the app (drops app=)", () => {
    expect(viewHref("?view=panels&app=example&token=t", "home")).toBe("?view=home&token=t");
  });
});

describe("summaryStatus", () => {
  it("passes a good summary through", () => {
    expect(summaryStatus({ state: "warn", headline: " Feed stale ", detail: "x" })).toEqual({ kind: "summary", summary: { state: "warn", headline: "Feed stale", detail: "x" } });
  });

  it("turns junk into an error summary, never throwing", () => {
    for (const junk of [null, "ok", 3, { state: "great", headline: "x" }, { state: "ok" }]) {
      const s = summaryStatus(junk);
      expect(s.kind).toBe("summary");
      if (s.kind === "summary") expect(s.summary.state === "error" || s.summary.headline === "Status unavailable").toBe(true);
    }
    expect(summaryStatus({ state: "great", headline: "x" })).toEqual({ kind: "summary", summary: { state: "error", headline: "x" } });
    expect(summaryStatus({ state: "constructor", headline: "x" })).toEqual({ kind: "summary", summary: { state: "error", headline: "x" } });
  });

  it("has a word for every state", () => {
    expect(Object.keys(SUMMARY_STATE_LABEL).sort()).toEqual(["error", "off", "ok", "warn"]);
  });
});

describe("app icons", () => {
  it("looks a name up in the bundled set, with a generic fallback", () => {
    expect(appIcon("CurrencyBtc")).toBe(CurrencyBtc);
    expect(appIcon("NoSuchIcon")).toBe(AppWindow);
    expect(appIcon(undefined)).toBe(AppWindow);
    // Prototype keys are not icons.
    expect(appIcon("constructor")).toBe(AppWindow);
    expect(appIcon("toString")).toBe(AppWindow);
    expect(Object.keys(APP_ICONS)).toContain("ShieldCheck");
  });
});

describe("AppCard", () => {
  const app = p("carrybot", "Bitcoin bot (paper)", { hasSummary: true, nav: { section: "Apps", icon: "CurrencyBtc" } });

  it("shows the state word and headline, escaped", () => {
    const html = renderToStaticMarkup(<AppCard app={app} status={{ kind: "summary", summary: { state: "ok", headline: "Paper, armed <b>x</b>" } }} onOpen={() => {}} />);
    expect(html).toContain('data-testid="home-app-carrybot"');
    expect(html).toContain('data-state="ok"');
    expect(html).toContain(">OK<");
    expect(html).toContain("Paper, armed &lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toContain("<b>x</b>");
    expect(html).toMatch(/^<button type="button"/);
  });

  it("says it is checking while the summary loads, and invites a click without one", () => {
    expect(renderToStaticMarkup(<AppCard app={app} status={{ kind: "loading" }} onOpen={() => {}} />)).toContain("Checking…");
    const none = renderToStaticMarkup(<AppCard app={{ ...app, hasSummary: false }} status={{ kind: "none" }} onOpen={() => {}} />);
    expect(none).toContain("Open the app");
    expect(none).toContain('data-state="none"');
  });
});
