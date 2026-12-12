/**
 * web/src/components/JarvisSettingsSection.tsx — Edition 3 (B): Settings >
 * JARVIS. The floating orb, the Ctrl+Alt+J hotkey and voice are switched
 * per browser (localStorage, like the theme); "Import actions" copies an
 * actions.json (the desktop agent's own file works as is) into the data home.
 * The import path must sit inside one of your workspace roots (Settings >
 * Folders); hidden and credential folders are refused.
 */
import { useEffect, useId, useState } from "react";
import { api, type JarvisStatus } from "../api/client";
import { readJarvisPrefs, writeJarvisPrefs, type JarvisPrefs } from "../lib/jarvis";
import { useStore } from "../store";

export function JarvisSettingsSection() {
  const [prefs, setPrefs] = useState<JarvisPrefs>(readJarvisPrefs);
  const [status, setStatus] = useState<JarvisStatus | null>(null);
  const [importPath, setImportPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const setView = useStore((s) => s.setView);
  const setSettings = useStore((s) => s.setSettings);
  const pathId = useId();

  useEffect(() => {
    api.jarvisStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  const flip = (key: keyof JarvisPrefs, on: boolean) => {
    const next = { ...prefs, [key]: on };
    setPrefs(next);
    writeJarvisPrefs(next);
  };

  const doImport = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.jarvisImport(importPath.trim());
      const desk = r.desktopOnly ? ` ${r.desktopOnly} of them run only on your Windows laptop (desktop agent).` : "";
      setMsg({ ok: true, text: `Imported ${r.imported} commands.${desk}` });
      setStatus(await api.jarvisStatus().catch(() => null));
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const row = (key: keyof JarvisPrefs, label: string) => (
    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, marginBottom: 4 }}>
      <input type="checkbox" data-testid={`jarvis-pref-${key}`} checked={prefs[key]} onChange={(e) => flip(key, e.target.checked)} />
      {label}
    </label>
  );

  return (
    <section data-testid="jarvis-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Voice commands</h3>
      {row("orb", "Show the Voice commands orb (bottom right, every page) and the dock's Start Voice commands button")}
      {row("hotkey", "Ctrl+Alt+J opens Voice commands from any view")}
      {row("voice", "Voice: push-to-talk, the wake word and spoken replies (browser speech; Chrome, Edge or Safari)")}
      <p style={{ margin: "6px 0 10px", fontSize: 12, color: "var(--text-dim)" }} data-testid="jarvis-settings-status">
        {status
          ? `${status.actions} commands (${status.source === "user" ? "your actions.json" : "the example set"}). Desktop agent ${status.desktopAgent === "online" ? "online (Windows)" : "offline: launch and PowerShell commands need your Windows laptop"}.`
          : "Checking Voice commands…"}
        {status?.problem ? ` ${status.problem}` : ""}
      </p>
      <label htmlFor={pathId} className="vs-field-label">Import a voice commands file (actions.json; full path, inside an allowed folder)</label>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          id={pathId}
          className="vs-input mono"
          style={{ flex: "1 1 280px" }}
          data-testid="jarvis-import-path"
          value={importPath}
          placeholder="e.g. /home/me/jarvis/actions.json"
          onChange={(e) => setImportPath(e.target.value)}
        />
        <button type="button" className="vs-btn" data-testid="jarvis-import" disabled={busy || !importPath.trim()} onClick={() => void doImport()}>
          {busy ? "Importing…" : "Import actions"}
        </button>
        <button
          type="button"
          className="vs-btn-ghost vs-btn"
          data-testid="jarvis-settings-open"
          onClick={() => {
            setSettings(false);
            setView("jarvis");
          }}
        >
          Open Voice commands
        </button>
      </div>
      {msg && (
        <div role={msg.ok ? "status" : "alert"} data-testid="jarvis-import-result" style={{ marginTop: 6, fontSize: 13, color: msg.ok ? "var(--text)" : "var(--danger)" }}>
          {msg.text}
        </div>
      )}
      <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
        Stored in this browser only. Launching desktop apps, PowerShell commands and the Windows voice run only on your Windows laptop, when the desktop agent is online.
      </p>
    </section>
  );
}
