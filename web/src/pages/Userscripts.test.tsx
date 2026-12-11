/**
 * web/src/pages/Userscripts.test.tsx — Fix A: the Install action opens in a
 * new tab (target=_blank + rel=noopener noreferrer) so it never replaces the
 * desktop app-mode window, and the always-visible note tells desktop-window
 * users to use Copy script instead. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { UserscriptInfo } from "@shared/types";
import { InstallNote, Row } from "./Userscripts";

const script = (over: Partial<UserscriptInfo> = {}): UserscriptInfo => ({
  id: "demo",
  name: "Demo",
  description: "d",
  origin: "registry",
  version: "1.0.0",
  matches: ["https://example.com/*"],
  href: "/api/userscripts/demo.user.js",
  exists: true,
  ...over,
});

/** The <a data-testid="userscript-install"> tag, isolated from the How-to link. */
function installTag(html: string): string | undefined {
  return html.match(/<a\b[^>]*data-testid="userscript-install"[^>]*>/)?.[0];
}

describe("Fix A: Userscripts Install", () => {
  it("opens the install link in a new tab with a safe rel", () => {
    const tag = installTag(renderToStaticMarkup(<Row s={script()} />));
    expect(tag).toBeTruthy();
    expect(tag).toContain('target="_blank"');
    expect(tag).toContain('rel="noopener noreferrer"');
  });

  it("renders a disabled Install (no anchor) when the script is missing", () => {
    const html = renderToStaticMarkup(<Row s={script({ exists: false })} />);
    expect(installTag(html)).toBeUndefined();
    expect(html).toContain("vs-btn-disabled");
  });

  it("always shows the desktop Copy-script note", () => {
    const html = renderToStaticMarkup(<InstallNote />);
    expect(html).toContain('data-testid="userscripts-desktop-note"');
    expect(html).toContain("Copy script");
    expect(html).toContain("Install in your browser");
  });
});

describe("the capture sensor row", () => {
  const sensor = script({ id: "vault-capture", name: "Vault Capture", origin: "bundled", href: "/api/userscripts/vault-capture.user.js", matches: ["*://*/*"] });

  it("in the desktop app: no in-window Install (it would land in a profile that never records); an install link instead", () => {
    const html = renderToStaticMarkup(<Row s={sensor} desktopApp />);
    expect(installTag(html)).toBeUndefined();
    expect(html).toContain('data-testid="sensor-install-create"');
    expect(html).toContain("not in this window");
  });

  it("in a normal browser: Install stays, and the link is offered for other browsers", () => {
    const html = renderToStaticMarkup(<Row s={sensor} />);
    expect(installTag(html)).toContain('href="/api/userscripts/vault-capture.user.js"');
    expect(html).toContain('data-testid="sensor-install-create"');
  });

  it("another script is unchanged in the desktop app (no install link)", () => {
    const html = renderToStaticMarkup(<Row s={script()} desktopApp />);
    expect(installTag(html)).toBeTruthy();
    expect(html).not.toContain('data-testid="sensor-install-create"');
  });
});
