/**
 * web/src/components/DataSettingsSection.tsx — Settings → Retention and
 * Settings → Data & privacy (overhaul W3-H, the vault-dashboard parity gaps).
 *
 *  - RetentionSection: how many days a chat session is kept (0 = forever, the
 *    default) and capture's own event retention. `retention` is saved through
 *    POST /api/config/home; capture through api.saveCapture (live re-read).
 *    Review m5: the help text says deletion is permanent and shrinks the Usage
 *    history, and turning session deletion on (0 -> N days) asks first.
 *  - DataPrivacySection: where this server keeps everything (the data home,
 *    user home shown as ~, from GET /api/server-info) and where each
 *    export/import lives. Nothing here leaves the machine.
 */
import { useEffect, useId, useState } from "react";
import { api, type ServerInfo } from "../api/client";
import { useStore } from "../store";
import { parseDays } from "../lib/retention";
import { ConfirmDialog } from "./ops";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";

export function RetentionSection() {
  const config = useStore((s) => s.config);
  const ids = { sessions: useId(), capture: useId() };
  const [sessionsDays, setSessionsDays] = useState(String(config?.retention?.sessionsDays ?? 0));
  const [captureDays, setCaptureDays] = useState(String(config?.capture?.retentionDays ?? 30));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Overhaul review m5: turning session deletion on (0 -> N days) asks first.
  const [confirmDays, setConfirmDays] = useState<number | null>(null);

  async function save(confirmed = false) {
    setMsg(null);
    const s = parseDays(sessionsDays, 0, 3650);
    const c = parseDays(captureDays, 1, 365);
    if (s === null) return setMsg({ ok: false, text: "Chats: type a whole number of days from 0 (keep forever) to 3650." });
    if (c === null) return setMsg({ ok: false, text: "Recordings: type a whole number of days from 1 to 365." });
    if (!confirmed && s > 0 && (config?.retention?.sessionsDays ?? 0) === 0) return setConfirmDays(s);
    setConfirmDays(null);
    try {
      // capture goes through saveCapture, which re-reads the live capture block
      // first: the cached store copy can be stale (the CI Engine's on/off switch
      // does not refresh it), and sending it would undo that switch.
      await api.saveHomeSettings({ retention: { sessionsDays: s } });
      const { config: next } = await api.saveCapture({ retentionDays: c });
      useStore.setState({ config: next });
      setMsg({ ok: true, text: "✓ Saved. It applies at the next daily clean-up, and each time Studio starts." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <section data-testid="retention-section" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Retention</h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>How long Studio keeps old chats and recordings before it deletes them.</p>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        <div>
          <label htmlFor={ids.sessions} className="vs-field-label">Delete chats not used for this many days (0 = keep forever)</label>
          <input id={ids.sessions} className="vs-input mono" inputMode="numeric" style={{ width: 120 }} data-testid="retention-sessions-days" value={sessionsDays} onChange={(e) => setSessionsDays(e.target.value)} />
        </div>
        <div>
          <label htmlFor={ids.capture} className="vs-field-label">Keep CI Engine recordings (capture events) for this many days</label>
          <input id={ids.capture} className="vs-input mono" inputMode="numeric" style={{ width: 120 }} data-testid="retention-capture-days" value={captureDays} onChange={(e) => setCaptureDays(e.target.value)} />
        </div>
      </div>
      <p style={{ margin: "6px 0", fontSize: 12, color: "var(--text-dim)" }} data-testid="retention-help">
        Pinned chats are never deleted. Deleting a chat is permanent (there is no undo), and the Usage page's history shrinks with it, because it is counted from the chats that are kept; the budget totals are not affected. Long-term memory and lessons do not expire; delete them on the Memory or Lessons page.
      </p>
      <button type="button" className="vs-btn" data-testid="retention-save" onClick={() => void save()}>Save these time limits</button>
      {msg && <span data-testid="retention-msg" style={{ marginLeft: 8, fontSize: 13, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>{msg.text}</span>}
      <ConfirmDialog
        open={confirmDays !== null}
        testId="retention-confirm"
        title="Start deleting old chats?"
        confirmLabel={`Delete after ${confirmDays ?? 0} days`}
        tone="danger"
        onConfirm={() => void save(true)}
        onCancel={() => setConfirmDays(null)}
      >
        Every chat that is not pinned and has not been used for more than {confirmDays ?? 0} days is deleted for good at the next daily clean-up (and each time Studio starts). The Usage page will no longer count them; the budget keeps its totals.
      </ConfirmDialog>
    </section>
  );
}

/** One "where to export / import it" row; `go` opens the view that holds the buttons. */
function DataRow({ label, where, go, testId }: { label: string; where: string; go?: () => void; testId: string }) {
  return (
    <li data-testid={testId} style={{ marginBottom: 4 }}>
      <strong>{label}</strong>: {where}
      {go && (
        <button type="button" className="vs-btn-ghost vs-btn" style={{ marginLeft: 6, padding: "0 6px" }} onClick={go}>Open {label}</button>
      )}
    </li>
  );
}

export function DataPrivacySection() {
  const setView = useStore((s) => s.setView);
  const setSettings = useStore((s) => s.setSettings);
  const setLessons = useStore((s) => s.setLessons);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    api.getServerInfo().then((i) => live && setInfo(i)).catch((e: unknown) => live && setErr(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, []);

  const open = (v: Parameters<typeof setView>[0]) => () => { setSettings(false); setView(v); };

  return (
    <section data-testid="data-privacy-section" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Data &amp; privacy</h3>
      <p style={{ margin: "0 0 6px", fontSize: 13 }}>
        Everything is kept on the computer that runs Studio, in the folder{" "}
        <span className="mono" data-testid="data-home-path">{info?.dataHome ?? (err ? "(unavailable)" : "…")}</span>
        {" "}(settings in <span className="mono">config.json</span>, keys in <span className="mono">secrets.json</span>, plus chats, memory, usage and add-ons). Nothing is sent anywhere except to the AI services and apps you turn on.
      </p>
      <p style={{ margin: "0 0 6px", fontSize: 13 }}>Where to save a copy of your data to a file, or load one back:</p>
      {err && <div style={{ color: "var(--danger)", fontSize: 12 }}>{err}</div>}
      <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
        <DataRow testId="data-row-files" label="Files" where="browse and upload files, and add what they say to Brain or Memory" go={open("files")} />
        <DataRow testId="data-row-userscripts" label="Userscripts" where="its Export pack and Import pack buttons" go={open("userscripts")} />
        <DataRow testId="data-row-lessons" label="Lessons" where="its Export and Import buttons" go={() => { setSettings(false); setLessons(true); }} />
        <DataRow testId="data-row-capture" label="CI Engine" where="its Export and Import buttons for recordings (capture events)" go={open("ci-engine")} />
        <DataRow testId="data-row-prices" label="Model prices" where={`${SP.providersAndPrices} > Import prices from a file (JSON)`} />
      </ul>
    </section>
  );
}
