/**
 * web/src/components/LicenceSection.tsx — Settings → Licence & updates.
 * Shows the trial or licence state, takes a pasted licence key (checked by the
 * server against the seller's public key), and checks for a newer version.
 * The update check only links to the download; it never installs anything.
 */
import { useEffect, useId, useState } from "react";
import { api, type LicenceView, type UpdateView } from "../api/client";

function stateLine(l: LicenceView["licence"] | undefined, trialDays: number): string {
  if (!l) return "Checking…";
  switch (l.state) {
    case "licensed":
      return `Licensed to ${l.holder}${l.plan ? ` (${l.plan})` : ""}${l.expires ? `, renews ${l.expires}` : ""}.`;
    case "trial":
      return `Free trial: ${l.daysLeft} of ${trialDays} days left.`;
    case "trial-ended":
      return "Your free trial has ended. Add a licence key to keep using Vault Studio.";
    case "expired":
      return `The licence for ${l.holder} expired on ${l.expires}. Add a new key.`;
    case "invalid":
      return `The saved key isn't valid: ${l.reason}`;
  }
}

export function LicenceSection() {
  const ids = { key: useId() };
  const [view, setView] = useState<LicenceView | undefined>();
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | undefined>();
  const [update, setUpdate] = useState<UpdateView | undefined>();
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    api.getLicence().then(setView).catch((e: Error) => setMsg({ ok: false, text: e.message }));
  }, []);

  async function save() {
    setMsg(undefined);
    try {
      const v = await api.saveLicence(key.trim());
      setView(v);
      setKey("");
      setMsg({ ok: true, text: "Licence saved. Thank you!" });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    }
  }

  async function checkUpdate() {
    setChecking(true);
    try {
      setUpdate(await api.checkUpdate());
    } catch (e) {
      setUpdate({ current: "", configured: true, error: (e as Error).message });
    } finally {
      setChecking(false);
    }
  }

  const licensed = view?.licence.state === "licensed";
  return (
    <section data-testid="licence-section" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Licence &amp; updates</h3>
      <p data-testid="licence-state" style={{ margin: "0 0 8px", fontSize: 13 }}>{stateLine(view?.licence, view?.trialDays ?? 14)}</p>
      {!licensed && (
        <div style={{ display: "flex", gap: 8, maxWidth: 640 }}>
          <label htmlFor={ids.key} className="vs-visually-hidden" style={{ position: "absolute", left: -9999 }}>Licence key</label>
          <input id={ids.key} className="vs-input mono" data-testid="licence-key" placeholder="Paste your licence key" value={key} onChange={(e) => setKey(e.target.value)} />
          <button type="button" className="vs-btn" data-testid="licence-save" disabled={!key.trim()} onClick={() => void save()}>Activate</button>
        </div>
      )}
      {msg && <p role="status" style={{ fontSize: 12, margin: "6px 0 0", color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>{msg.text}</p>}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="update-check" disabled={checking} onClick={() => void checkUpdate()}>
          {checking ? "Checking…" : "Check for updates"}
        </button>
        {update && (
          <span data-testid="update-result" style={{ fontSize: 13 }}>
            {update.error
              ? update.error
              : !update.configured
                ? `You're on version ${update.current}. Update checks aren't set up for this copy.`
                : update.available
                  ? <>Version {update.latest} is available. <a href={update.downloadUrl} target="_blank" rel="noreferrer noopener">Download it</a>{update.notes ? `: ${update.notes}` : ""}</>
                  : `You're up to date (version ${update.current}).`}
          </span>
        )}
      </div>
    </section>
  );
}
