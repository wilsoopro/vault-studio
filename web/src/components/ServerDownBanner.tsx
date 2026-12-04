/**
 * web/src/components/ServerDownBanner.tsx — one plain message when Studio's
 * server cannot be reached (it stopped or restarted), instead of a
 * "Failed to fetch" on every screen. It hides itself as soon as any request
 * gets an answer again. Retry reloads the page (same port, same sign-in).
 */
import { useEffect, useState } from "react";
import { SERVER_REACHABLE_EVENT } from "../api/client";

export function ServerDownBanner() {
  const [down, setDown] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setDown(Boolean((e as CustomEvent<{ down: boolean }>).detail?.down));
    window.addEventListener(SERVER_REACHABLE_EVENT, on);
    return () => window.removeEventListener(SERVER_REACHABLE_EVENT, on);
  }, []);
  if (!down) return null;
  return (
    <div
      role="alert"
      data-testid="server-down-banner"
      style={{
        display: "flex", alignItems: "center", gap: 12, padding: "8px 14px",
        background: "var(--warn, #b7791f)", color: "#000", fontSize: 13,
      }}
    >
      <strong>Studio is not running.</strong>
      <span>Double-click START-DESKTOP.cmd to start it again, then press Retry.</span>
      <span style={{ flex: 1 }} />
      <button type="button" className="vs-btn" data-testid="server-down-retry" onClick={() => window.location.reload()}>
        Retry
      </button>
    </div>
  );
}
