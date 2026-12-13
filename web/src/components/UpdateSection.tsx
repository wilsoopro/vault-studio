/**
 * web/src/components/UpdateSection.tsx — Settings → Updates.
 * Checks for a newer version. The check only links to the download; it never
 * installs anything.
 */
import { useState } from "react";
import { api, type UpdateView } from "../api/client";

export function UpdateSection() {
  const [update, setUpdate] = useState<UpdateView | undefined>();
  const [checking, setChecking] = useState(false);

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

  return (
    <section data-testid="update-section" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Updates</h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>See whether a newer version of Studio is out. Nothing installs by itself.</p>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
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
