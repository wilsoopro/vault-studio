/**
 * web/src/components/PairedDevices.tsx — S5: the paired-device list under
 * Settings > Log in my phone. Each phone that scanned a code has its own
 * sign-in; Revoke ends it at once (its next request is refused). Names come
 * from the phone's browser (user agent); no token is ever shown or held here.
 */
import { useCallback, useEffect, useState } from "react";
import { api, type PairedDevice } from "../api/client";
import { ConfirmDialog } from "./ops";

function when(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** `refreshKey` changes when the parent wants the list reloaded (e.g. after a new code). */
export function PairedDevices({ refreshKey = 0 }: { refreshKey?: number }) {
  const [devices, setDevices] = useState<PairedDevice[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Signing a phone out ends its sign-in at once: it asks once.
  const [asking, setAsking] = useState<PairedDevice | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.listDevices();
      setDevices(r.devices);
      setCurrent(r.current);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const revoke = async (d: PairedDevice) => {
    setBusy(d.id);
    try {
      await api.revokeDevice(d.id);
      // Revoking the device this page runs on signs it out: go to sign-in.
      if (d.id === current) {
        window.location.assign("/login");
        return;
      }
      await load();
      setNote(`✓ ${d.name} is signed out.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-testid="paired-devices" style={{ marginTop: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <h4 style={{ margin: 0, fontSize: 14, flex: 1 }}>Phones signed in</h4>
        <button
          type="button"
          className="vs-btn-ghost vs-btn"
          data-testid="paired-devices-refresh"
          onClick={() => {
            setNote(null);
            void load().then(() => setNote("✓ List is up to date."));
          }}
        >
          Refresh this list
        </button>
      </div>
      {note && !error && (
        <p role="status" data-testid="paired-devices-note" style={{ margin: "6px 0", fontSize: 12, color: "var(--text-dim)" }}>
          {note}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="paired-devices-error" style={{ margin: "6px 0", fontSize: 13, color: "var(--danger, #b42318)" }}>
          {error}
        </p>
      )}
      {devices !== null && devices.length === 0 && (
        <p data-testid="paired-devices-empty" style={{ margin: "6px 0", fontSize: 13, color: "var(--text-dim)" }}>
          No phone is signed in.
        </p>
      )}
      {devices !== null && devices.length > 0 && (
        <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
          {devices.map((d) => (
            <li key={d.id} data-testid="paired-device-row" style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderTop: "1px solid var(--border)" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14 }}>
                  {d.name}
                  {d.id === current && <span style={{ color: "var(--text-dim)" }}> (this device)</span>}
                </div>
                <div style={{ fontSize: 12, color: "var(--text-dim)" }} title={d.userAgent}>
                  Signed in {when(d.createdAt)} · last used {when(d.lastSeen)}
                </div>
              </div>
              <button
                type="button"
                className="vs-btn-ghost vs-btn"
                data-testid="paired-device-revoke"
                aria-label={`Sign out ${d.name}, signed in ${when(d.createdAt)}`}
                disabled={busy === d.id}
                onClick={() => setAsking(d)}
              >
                {busy === d.id ? "Signing out…" : "Sign this phone out"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={asking !== null}
        testId="paired-device-confirm"
        title={`Sign out ${asking?.name ?? "this phone"}?`}
        confirmLabel="Sign this phone out"
        tone="danger"
        onConfirm={() => {
          const d = asking;
          setAsking(null);
          if (d) void revoke(d);
        }}
        onCancel={() => setAsking(null)}
      >
        {asking?.id === current ? "This is the device you are using now: you will be signed out here." : "It stops working on that phone at once."} To use it again, show a new sign-in code.
      </ConfirmDialog>
    </div>
  );
}
