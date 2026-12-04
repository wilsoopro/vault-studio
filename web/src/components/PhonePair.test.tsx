/**
 * web/src/components/PhonePair.test.tsx — the QR is always dark-on-white with
 * a quiet zone (whatever the theme: colours are literal, never CSS variables),
 * is labelled for assistive tech, and the panel's loopback warning shows only
 * for an origin a phone cannot reach. Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QrCode, PairPanelView } from "./PhonePair";
import { QR_QUIET_ZONE, qrModel } from "../lib/pair";

const URL_REMOTE = "https://vault.example.com/pair?code=AAAAAAAAAAAAAAAAAAAAAA";
const URL_LOCAL = "http://127.0.0.1:5480/pair?code=AAAAAAAAAAAAAAAAAAAAAA";

describe("QrCode", () => {
  const html = renderToStaticMarkup(<QrCode text={URL_REMOTE} />);
  const size = qrModel(URL_REMOTE).size;

  it("is a scalable svg whose viewBox includes the quiet zone", () => {
    expect(html).toMatch(/<svg[^>]*data-testid="pair-qr"/);
    expect(html).toContain(`viewBox="0 0 ${size} ${size}"`);
    expect(size).toBeGreaterThan(2 * QR_QUIET_ZONE + 20);
    expect(html).toContain('shape-rendering="crispEdges"');
  });

  it("paints a full white background and black modules with literal colours (theme-proof)", () => {
    expect(html).toMatch(new RegExp(`<rect[^>]*width="${size}"[^>]*height="${size}"[^>]*fill="#ffffff"`));
    expect(html).toMatch(/<path[^>]*fill="#000000"/);
    expect(html).not.toContain("var(--");
  });

  it("has an accessible name and does not print the code", () => {
    expect(html).toMatch(/role="img"/);
    expect(html).toMatch(/aria-label="[^"]*QR code[^"]*"/);
    expect(html).not.toContain("AAAAAAAAAAAAAAAAAAAAAA");
  });
});

describe("PairPanelView", () => {
  it("shows the QR, the countdown, New code, and the target origin (not the code)", () => {
    const html = renderToStaticMarkup(<PairPanelView state={{ kind: "ready", url: URL_REMOTE, remainingMs: 119_000 }} onNew={() => {}} />);
    expect(html).toContain('data-testid="pair-qr"');
    expect(html).toMatch(/data-testid="pair-countdown"[^>]*>[^<]*1:59/);
    expect(html).toContain('data-testid="pair-new"');
    expect(html).toContain("https://vault.example.com");
    expect(html).not.toContain("AAAAAAAAAAAAAAAAAAAAAA");
    expect(html).not.toContain('data-testid="pair-loopback-warning"');
  });

  it("warns when the link points at a loopback origin, naming VAULT_STUDIO_PUBLIC_URL", () => {
    const html = renderToStaticMarkup(<PairPanelView state={{ kind: "ready", url: URL_LOCAL, remainingMs: 60_000 }} onNew={() => {}} />);
    expect(html).toMatch(/data-testid="pair-loopback-warning"[^>]*>.*VAULT_STUDIO_PUBLIC_URL/s);
    expect(html).toMatch(/role="(alert|status)"/);
  });

  it("an expired code hides the QR and offers New code", () => {
    const html = renderToStaticMarkup(<PairPanelView state={{ kind: "ready", url: URL_REMOTE, remainingMs: 0 }} onNew={() => {}} />);
    expect(html).not.toContain('data-testid="pair-qr"');
    expect(html).toContain('data-testid="pair-expired"');
    expect(html).toContain('data-testid="pair-new"');
  });

  it("idle shows the start button; an error is shown", () => {
    expect(renderToStaticMarkup(<PairPanelView state={{ kind: "idle" }} onNew={() => {}} />)).toContain('data-testid="pair-start"');
    expect(renderToStaticMarkup(<PairPanelView state={{ kind: "error", message: "boom" }} onNew={() => {}} />)).toContain("boom");
  });
});
