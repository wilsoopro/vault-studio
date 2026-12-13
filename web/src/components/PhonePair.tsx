/**
 * web/src/components/PhonePair.tsx — Settings > "Log in my phone" (qr-pair).
 *
 * "Log in my phone" asks the server for a one-time pairing code (POST
 * /api/pair) and shows the link it returns as a QR code with a two-minute
 * countdown and a "New code" button. The phone scans it, opens /pair?code=…,
 * and the server sets the normal sign-in cookie on the phone. The QR holds
 * ONLY the single-use code — never the login token — and the code is kept in
 * this component's state only (never logged, stored or printed on screen).
 *
 * Everything here is stateless (props in, markup out) so it renders in a node
 * unit test; ./PhonePairSection.tsx owns the fetch, the timer and the store.
 */
import { formatCountdown, isLoopbackUrl, qrModel } from "../lib/pair";

export type PairState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; url: string; remainingMs: number };

/**
 * The QR as an SVG. Colours are LITERAL black-on-white with a white quiet
 * zone, never theme variables: phone cameras need dark modules on a light
 * ground, and some readers refuse an inverted (light-on-dark) symbol, so the
 * symbol must look the same in all seven themes.
 */
export function QrCode({ text, label = "QR code to log in your phone" }: { text: string; label?: string }) {
  const m = qrModel(text);
  return (
    <svg
      data-testid="pair-qr"
      className="vs-pair-qr"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${m.size} ${m.size}`}
      shapeRendering="crispEdges"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="0" y="0" width={m.size} height={m.size} fill="#ffffff" />
      <path d={m.path} fill="#000000" />
    </svg>
  );
}

/** The origin part of the link (shown as a hint; the code itself is not shown). */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

/** Pairing in three steps, shown above the button and the code. */
export const PAIR_STEPS: readonly string[] = [
  "On this screen, press Show a sign-in code.",
  "Open your phone's camera and point it at the code.",
  "Tap the link that appears. Your phone opens Studio, signed in.",
];

export function PairPanelView({ state, onNew }: { state: PairState; onNew: () => void }) {
  if (state.kind === "idle") {
    return (
      <button type="button" className="vs-btn" data-testid="pair-start" onClick={onNew}>
        Show a sign-in code
      </button>
    );
  }
  if (state.kind === "loading") {
    return <div style={{ color: "var(--text-dim)", fontSize: 13 }} role="status">Making a code…</div>;
  }
  if (state.kind === "error") {
    return (
      <div>
        <div role="alert" style={{ color: "var(--danger)", fontSize: 13, marginBottom: 8 }}>Could not make a code: {state.message}</div>
        <button type="button" className="vs-btn" data-testid="pair-new" onClick={onNew}>Try to make a code again</button>
      </div>
    );
  }
  const expired = state.remainingMs <= 0;
  const unreachable = isLoopbackUrl(state.url);
  return (
    <div className="vs-pair-body">
      {expired ? (
        <div className="vs-pair-expired" data-testid="pair-expired" role="status">
          This code has expired. Press Show a new code.
        </div>
      ) : (
        <QrCode text={state.url} />
      )}
      <div className="vs-pair-side">
        {/* The three steps are listed above the code by the section (PAIR_STEPS). */}
        <div style={{ fontSize: 13 }}>
          {expired ? (
            <span data-testid="pair-countdown" style={{ color: "var(--text-dim)" }}>Expired</span>
          ) : (
            <>
              Works once, for{" "}
              <strong data-testid="pair-countdown" aria-live="off" className="mono">{formatCountdown(state.remainingMs)}</strong>
            </>
          )}
        </div>
        <div style={{ fontSize: 12, color: "var(--text-faint)", marginTop: 4, overflowWrap: "anywhere" }}>
          Opens <span className="mono" data-testid="pair-origin">{originOf(state.url)}</span>
        </div>
        {unreachable && (
          <div data-testid="pair-loopback-warning" role="alert" className="vs-pair-warning">
            A phone cannot open this address: it only works on this computer. Whoever set up Studio needs to set{" "}
            <span className="mono">VAULT_STUDIO_PUBLIC_URL</span> to an address your phone can open, then restart Studio.
          </div>
        )}
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="pair-new" style={{ marginTop: 10 }} onClick={onNew}>
          Show a new code
        </button>
      </div>
    </div>
  );
}
