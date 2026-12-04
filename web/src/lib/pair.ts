/**
 * web/src/lib/pair.ts — pure helpers behind Settings > "Log in my phone".
 *
 * QR encoding uses qrcode-generator (MIT, zero dependencies, ships its own
 * TypeScript types, pinned exactly in package.json). It is bundled by Vite —
 * no CDN — and runs in the browser, so the one-time link never leaves the
 * page that asked for it. We take only the module matrix and draw the SVG
 * ourselves so the colours are literal black-on-white (never theme variables)
 * and the quiet zone is exactly the 4 modules the QR spec requires.
 */
import qrcode from "qrcode-generator";

/** Light border around the symbol, in modules (ISO/IEC 18004 minimum). */
export const QR_QUIET_ZONE = 4;

export interface QrModel {
  /** Width = height of the whole image in modules, quiet zone included. */
  size: number;
  /** SVG path data: one 1x1 square per dark module, offset by the quiet zone. */
  path: string;
}

/**
 * Encode `text` as a QR model. Error-correction level M (15%) is the usual
 * choice for a screen-to-camera scan and keeps a ~60-character link at a
 * small, easy-to-scan version.
 */
export function qrModel(text: string): QrModel {
  const qr = qrcode(0, "M"); // 0 = smallest version that fits
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) parts.push(`M${c + QR_QUIET_ZONE} ${r + QR_QUIET_ZONE}h1v1h-1z`);
    }
  }
  return { size: n + 2 * QR_QUIET_ZONE, path: parts.join("") };
}

/**
 * True when `url` points at an address a phone cannot reach: loopback
 * (localhost, *.localhost, 127.0.0.0/8, ::1) or the unspecified 0.0.0.0. An
 * unparsable URL counts as unreachable. Used to warn that
 * VAULT_STUDIO_PUBLIC_URL should be set.
 */
export function isLoopbackUrl(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "[::1]" || host === "::1" || host === "0.0.0.0") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** "m:ss" for the time left, rounded up to the second, never negative. */
export function formatCountdown(ms: number): string {
  const secs = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}
