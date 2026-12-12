/**
 * web/src/components/SlackerSettingsSection.tsx — Settings > Slacker
 * (edition 3, package A): the external site reverse-engineering CLI the
 * Slacker tab runs.
 *
 * Saved through PUT /api/slacker/settings: the command, state folder, model
 * and extra arguments go to config.json; each extra environment VALUE goes
 * to the 0600 secrets.json (never config.json, never sent back). A saved
 * value is shown as "saved"; leaving its box empty keeps it, typing replaces
 * it, and Remove drops the name and its stored value.
 *
 * A plugin may offer presets (e.g. "Use my install"): choosing one only
 * FILLS the form; an env name the preset leaves empty must be filled in
 * by the user before Slacker will run. Nothing is saved until Save.
 */
import { useEffect, useId, useRef, useState } from "react";
import type { SlackerPreset, SlackerSettingsView } from "@shared/types";
import { api } from "../api/client";
import { useSettingsFocus } from "./useSettingsFocus";
import { refreshToolFacts } from "../lib/tool-facts";

/** The value the server treats as "keep the stored secret" (server/secrets.ts SECRET_MASK). */
const MASK = "__VAULT_SECRET_SET__";

interface EnvRow {
  key: string;
  value: string;
  /** A value is stored on the server (shown masked). */
  stored: boolean;
}

export function SlackerSettingsSection() {
  const ids = { enabled: useId(), command: useId(), home: useId(), model: useId(), args: useId(), preset: useId() };
  const [view, setView] = useState<SlackerSettingsView | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [command, setCommand] = useState("");
  const [home, setHome] = useState("");
  const [model, setModel] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState<EnvRow[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // Polish fix 2: the Slacker chip's "Open Settings" lands here (store.openSettingsAt).
  const sectionRef = useRef<HTMLElement>(null);
  useSettingsFocus("slacker", sectionRef);

  function fill(v: SlackerSettingsView): void {
    setView(v);
    setEnabled(v.enabled);
    setCommand(v.command);
    setHome(v.home);
    setModel(v.model);
    setArgs(v.extraArgs.join("\n"));
    setEnv(v.env.map((e) => ({ key: e.key, value: e.set ? MASK : "", stored: e.set })));
  }

  useEffect(() => {
    api.slackerSettings().then(fill).catch((e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }));
  }, []);

  /** A preset fills the form only; rows it names keep a stored value unless it suggests one. */
  function applyPreset(p: SlackerPreset): void {
    if (p.command !== undefined) setCommand(p.command);
    if (p.home !== undefined) setHome(p.home);
    if (p.model !== undefined) setModel(p.model);
    if (p.extraArgs !== undefined) setArgs(p.extraArgs.join("\n"));
    if (p.env) {
      setEnv((rows) => {
        const next = [...rows];
        for (const [key, value] of Object.entries(p.env!)) {
          const at = next.findIndex((r) => r.key === key);
          if (at >= 0) next[at] = { ...next[at]!, value: value || next[at]!.value };
          else next.push({ key, value, stored: false });
        }
        return next;
      });
    }
    setEnabled(true);
    setMsg({ ok: true, text: `Filled from "${p.label}". Fill in any empty value, then Save.` });
  }

  async function save(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const keys = env.map((r) => r.key.trim()).filter(Boolean);
      if (new Set(keys).size !== keys.length) throw new Error("Each environment name may appear once.");
      const saved = await api.saveSlackerSettings({
        enabled,
        command: command.trim(),
        home: home.trim(),
        model: model.trim(),
        extraArgs: args.split("\n").map((a) => a.trim()).filter(Boolean),
        env: Object.fromEntries(env.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])),
      });
      fill(saved);
      // The saved command may now resolve: read the facts again so the page and
      // its menu entry appear without a reload. Forced: a read still running
      // started before this save.
      void refreshToolFacts({ force: true });
      const empty = saved.env.filter((e) => !e.set).map((e) => e.key);
      setMsg({ ok: true, text: empty.length ? `Saved. The Site Decoder CLI will not run until ${empty.join(", ")} has a value.` : "Saved." });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const setRow = (i: number, patch: Partial<EnvRow>) => setEnv((rows) => rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <section id="slacker" ref={sectionRef} data-testid="slacker-settings" style={{ marginBottom: 16 }}>
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Site Decoder</h3>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: "var(--text-dim)" }}>
        The Site Decoder tab runs your own Site Decoder CLI (a site reverse-engineering tool). It is started with no shell, one run at a time, and gets only the environment set below. Values are kept in <span className="mono">secrets.json</span> and removed from every log.
      </p>
      {view && view.presets.length > 0 && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }} role="group" aria-labelledby={ids.preset}>
          <span id={ids.preset} className="vs-field-label" style={{ alignSelf: "center" }}>Quick setup:</span>
          {view.presets.map((p) => (
            <button key={p.id} type="button" className="vs-btn-ghost vs-btn" title={p.description} data-testid="slacker-preset" onClick={() => applyPreset(p)}>{p.label}</button>
          ))}
        </div>
      )}
      <label style={{ display: "inline-flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
        <input id={ids.enabled} type="checkbox" checked={enabled} data-testid="slacker-enabled" onChange={(e) => setEnabled(e.target.checked)} /> Turn the Site Decoder tab on
      </label>
      <div style={{ display: "grid", gap: 8, maxWidth: 640 }}>
        <div>
          <label htmlFor={ids.command} className="vs-field-label">Command that starts Site Decoder (a full path or program name)</label>
          <input id={ids.command} className="vs-input mono" placeholder={navigator.userAgent.includes("Windows") ? "e.g. C:\\Users\\you\\tools\\site-decoder\\decoder.exe" : "e.g. ~/tools/site-decoder/bin/decoder"} data-testid="slacker-command" value={command} onChange={(e) => setCommand(e.target.value)} />
        </div>
        <div>
          <label htmlFor={ids.home} className="vs-field-label">Its data folder (blank: the CLI's own default folder). Recipes are read from recipes/ inside it.</label>
          <input id={ids.home} className="vs-input mono" placeholder="e.g. ~/site-decoder-data" data-testid="slacker-home" value={home} onChange={(e) => setHome(e.target.value)} />
        </div>
        <div>
          <label htmlFor={ids.model} className="vs-field-label">Model ID (required; passed to the program as -m)</label>
          <input id={ids.model} className="vs-input mono" data-testid="slacker-model" placeholder="e.g. anthropic.claude-3-haiku-20240307-v1:0" value={model} onChange={(e) => setModel(e.target.value)} />
        </div>
        <div>
          <label htmlFor={ids.args} className="vs-field-label">Extra arguments (optional; one per line, kept exactly as typed)</label>
          <textarea id={ids.args} className="vs-input mono" rows={2} data-testid="slacker-args" value={args} onChange={(e) => setArgs(e.target.value)} />
        </div>
        <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
          <legend className="vs-field-label">Extra environment variables (settings the program reads; values are kept secret)</legend>
          {env.length === 0 && <p style={{ margin: "2px 0", fontSize: 12, color: "var(--text-dim)" }}>None. Click Add a variable to add one.</p>}
          {env.map((r, i) => (
            <div key={i} style={{ display: "flex", gap: 6, marginBottom: 6, flexWrap: "wrap" }} data-testid="slacker-env-row">
              <input className="vs-input mono" style={{ flex: "1 1 160px" }} aria-label={`Name ${i + 1}`} placeholder="e.g. API_TOKEN" value={r.key} onChange={(e) => setRow(i, { key: e.target.value })} />
              <input
                className="vs-input mono"
                style={{ flex: "2 1 200px" }}
                type="password"
                autoComplete="off"
                aria-label={`Value of ${r.key || `name ${i + 1}`}`}
                placeholder={r.stored ? "saved (type to replace)" : "its value (required)"}
                value={r.value === MASK ? "" : r.value}
                onChange={(e) => setRow(i, { value: e.target.value === "" && r.stored ? MASK : e.target.value })}
                data-testid="slacker-env-value"
              />
              {r.stored && r.value === MASK && <span className="vs-chip" style={{ alignSelf: "center" }}>saved</span>}
              {!r.stored && !r.value && <span className="vs-chip vs-chip-warn" style={{ alignSelf: "center" }}>needs a value</span>}
              <button type="button" className="vs-btn-ghost vs-btn" aria-label={`Remove ${r.key || `row ${i + 1}`}`} onClick={() => setEnv((rows) => rows.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-env-add" onClick={() => setEnv((rows) => [...rows, { key: "", value: "", stored: false }])}>Add a variable</button>
        </fieldset>
      </div>
      <div style={{ marginTop: 8 }}>
        <button type="button" className="vs-btn" disabled={busy} data-testid="slacker-save" onClick={() => void save()}>Save Site Decoder</button>
        {msg && <span role="status" data-testid="slacker-settings-msg" style={{ marginLeft: 8, fontSize: 13, color: msg.ok ? "var(--text-dim)" : "var(--danger)" }}>{msg.text}</span>}
      </div>
    </section>
  );
}
