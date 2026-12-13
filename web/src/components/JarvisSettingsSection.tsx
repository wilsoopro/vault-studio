/**
 * web/src/components/JarvisSettingsSection.tsx — Edition 3 (B): Settings >
 * Assistant > Advanced > Voice commands. One switch turns it on (off for a
 * new user); the rest of the section shows only while it is on. The
 * Ctrl+Alt+J hotkey and voice are switched under it, all
 * per browser (localStorage, like the theme); "Add these commands" copies an
 * actions.json (the desktop agent's own file works as is) into the data home.
 * The import path must sit inside one of your workspace roots (Settings >
 * Folders); hidden and credential folders are refused.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useSettingsFocus } from "./useSettingsFocus";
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

  // The Voice commands page links here while it is turned off.
  const sectionRef = useRef<HTMLElement>(null);
  useSettingsFocus("voice", sectionRef);

  const on = prefs.orb;
  // The status line is only drawn while Voice commands is on, so only then is it read.
  useEffect(() => {
    if (!on) return;
    api.jarvisStatus().then(setStatus).catch(() => setStatus(null));
  }, [on]);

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
      const desk = r.desktopOnly ? ` ${r.desktopOnly} of them run only on your Windows computer (desktop agent).` : "";
      setMsg({ ok: true, text: `✓ Added ${r.imported} commands.${desk}` });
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
    <section ref={sectionRef} data-testid="jarvis-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 4 }}>Voice commands</h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>Tell Studio what to do by speaking or typing a short command.</p>
      {row("orb", "Turn on Voice commands")}
      <p style={{ margin: "0 0 10px", fontSize: 12, color: "var(--text-dim)" }} data-testid="jarvis-pref-help">
        Adds a Voice commands button to the top bar.
      </p>
      {on && (
        <>
      {row("hotkey", "Ctrl+Alt+J opens Voice commands")}
      {row("voice", "Speak commands and hear replies (Chrome, Edge or Safari)")}
      <p style={{ margin: "6px 0 10px", fontSize: 12, color: "var(--text-dim)" }} data-testid="jarvis-settings-status">
        {status
          ? `${status.actions} commands (${status.source === "user" ? "your actions.json" : "the example set"}). Desktop agent ${status.desktopAgent === "online" ? "online (Windows)" : "offline: launch and PowerShell commands need your Windows computer"}.`
          : "Checking Voice commands…"}
        {status?.problem ? ` ${status.problem}` : ""}
      </p>
      <label htmlFor={pathId} className="vs-field-label">Add your own voice commands from a file (where your actions.json file is, inside one of your folders)</label>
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
          {busy ? "Adding…" : "Add these commands"}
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
          Open the Voice commands page
        </button>
      </div>
      {msg && (
        <div role={msg.ok ? "status" : "alert"} data-testid="jarvis-import-result" style={{ marginTop: 6, fontSize: 13, color: msg.ok ? "var(--text)" : "var(--danger)" }}>
          {msg.text}
        </div>
      )}
      <p style={{ margin: "6px 0 0", fontSize: 12, color: "var(--text-dim)" }}>
        Stored in this browser only. Launching desktop apps, PowerShell commands and the Windows voice run only on your Windows computer, when the desktop agent is online.
      </p>
        </>
      )}
    </section>
  );
}
