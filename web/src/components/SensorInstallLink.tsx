/**
 * web/src/components/SensorInstallLink.tsx — "Install in your browser".
 *
 * The capture sensor has to run in the browser the user works in. The
 * desktop app's own window is a private browser profile where it can never
 * record, and a browser that is not signed in to Studio cannot download the
 * sensor. So this makes a one-hour install link (POST
 * /api/capture/install-links) that works in any browser on this computer:
 * the page it opens explains the steps for that browser, installs the sensor
 * and shows when it starts delivering.
 *
 * In the desktop app the link is also opened in the default browser. In
 * every case the link is shown with a Copy button, for a browser that is not
 * the default. The link is a short-lived credential for the sensor only; it
 * does not sign a browser in to Studio.
 */
import { useState } from "react";
import { api } from "../api/client";
import { copyText } from "../lib/clipboard";

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function SensorInstallLink({ desktopApp, primary = true, onCreated }: { desktopApp: boolean; primary?: boolean; onCreated?: () => void }) {
  const [link, setLink] = useState<{ url: string; expiresAt: number; opened: boolean } | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>();
  const [copied, setCopied] = useState<string | undefined>();

  async function create(): Promise<void> {
    setBusy(true);
    setErr(undefined);
    setCopied(undefined);
    try {
      const r = await api.createSensorInstallLink(desktopApp);
      setLink({ url: r.url, expiresAt: r.expiresAt, opened: r.opened === true });
      onCreated?.();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(): Promise<void> {
    if (!link) return;
    setCopied((await copyText(link.url)) ? "Link copied." : "Could not copy; select the link and copy it.");
  }

  const until = link ? new Date(link.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <div className="vs-cie-install" data-testid="sensor-install">
      <button type="button" className={primary ? "vs-btn" : "vs-btn-ghost vs-btn"} disabled={busy} data-testid="sensor-install-create" onClick={() => void create()}>
        {busy ? "Making a link…" : link ? "Make a new link" : "Install in your browser"}
      </button>
      {link && (
        <div className="vs-cie-install-link" data-testid="sensor-install-link" role="status">
          <p>
            {link.opened
              ? "Opened in your default browser. Follow the steps on that page."
              : desktopApp
                ? "Open this link in the browser you work in (Chrome, Edge, Firefox, Safari, Brave or Opera) and follow the steps there."
                : "Open this link in each browser you work in and follow the steps there."}{" "}
            Using another browser too? Copy the link into it. It works until {until}.
          </p>
          <div className="vs-cie-install-row">
            <input className="vs-input mono" readOnly value={link.url} aria-label="Sensor install link" data-testid="sensor-install-url" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="vs-btn-ghost vs-btn" data-testid="sensor-install-copy" onClick={() => void copy()}>Copy link</button>
            {!desktopApp && (
              <a className="vs-btn-ghost vs-btn" href={link.url} target="_blank" rel="noopener noreferrer" data-testid="sensor-install-open">Open</a>
            )}
          </div>
          {copied && <p className="vs-home-dim">{copied}</p>}
        </div>
      )}
      {err && <p role="alert" className="vs-cie-err">{err}</p>}
    </div>
  );
}
