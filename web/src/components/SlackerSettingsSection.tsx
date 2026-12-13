/**
 * web/src/components/SlackerSettingsSection.tsx — Settings > Site Decoder:
 * a guided setup for the outside program the Site Decoder page runs, written
 * for a reader who does not code. Three rows, each saved as it is answered:
 *
 *   1. Where is the program?   Find it for me / Choose the file
 *   2. Which AI should it use? a list of the user's own models
 *   3. Turn it on              Check it works -> a tick, or one red line
 *
 * Saved through PUT /api/slacker/settings with only the field that changed.
 * The raw fields live under closed folds: "Type it in instead", "Type a
 * model ID instead" and Advanced (data folder, extra arguments, extra
 * environment variables). Each extra environment VALUE goes to the private
 * secrets store, never to config.json, and is never sent back: a saved
 * value shows as "saved"; leaving its box empty keeps it, typing replaces
 * it, and Remove drops the name and its stored value.
 *
 * A plugin may offer presets ("Quick setup"): choosing one saves what it
 * names; a setting it leaves empty must be filled in under Advanced before
 * Site Decoder will run. The views are in SiteDecoderSetup.tsx; the row rule
 * and the words are in shared/slacker-setup.ts.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { SlackerPreset, SlackerSettingsView, SlackerStatus } from "@shared/types";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";
import { SETUP_LINES, setupRows, type SetupRow, type SetupRowId, type SlackerCheckResult } from "@shared/slacker-setup";
import { api } from "../api/client";
import { useStore } from "../store";
import { aiChoices, usableServices } from "../lib/site-decoder-models";
import { refreshToolFacts } from "../lib/tool-facts";
import { FilePicker } from "./FilePicker";
import { AdvancedFold, AiRowControl, SETUP_HOW, SETUP_INTRO, SetupRowView, TypeItIn, type EnvRow } from "./SiteDecoderSetup";
import { useSettingsFocus } from "./useSettingsFocus";

/** The value the server treats as "keep the stored secret" (server/secrets.ts SECRET_MASK). */
const MASK = "__VAULT_SECRET_SET__";
/** The preset the server adds when the program is on PATH; "Find it for me" uses it. */
const DETECTED = "detected";
/** "Your AI": the last part of the Settings path, so the button cannot name a stale place. */
const YOUR_AI = SP.ai.slice(SP.ai.lastIndexOf(" > ") + 3);

const ROW_ERRORS: Readonly<Record<SetupRowId, string>> = {
  program: SETUP_LINES.badFile,
  ai: "That AI name cannot be used. Pick one from the list.",
  check: "That did not save. Press it again.",
};

type Busy = SetupRowId | "advanced" | "preset" | null;

export function SlackerSettingsSection() {
  const ids = { command: useId(), model: useId(), home: useId(), args: useId(), preset: useId() };
  const config = useStore((s) => s.config);
  const modelLists = useStore((s) => s.modelLists);
  const loadModels = useStore((s) => s.loadModels);
  const reloadModels = useStore((s) => s.reloadModels);
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const setSettings = useStore((s) => s.setSettings);
  const setAppView = useStore((s) => s.setView);

  const [view, setView] = useState<SlackerSettingsView | null>(null);
  const [status, setStatus] = useState<SlackerStatus | null>(null);
  const [loadErr, setLoadErr] = useState(false);
  // What is typed but not saved yet.
  const [command, setCommand] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [home, setHome] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState<EnvRow[]>([]);
  // What happened on this page.
  const [searchedNotFound, setSearchedNotFound] = useState(false);
  const [check, setCheck] = useState<SlackerCheckResult | undefined>();
  const [rowError, setRowError] = useState<Partial<Record<SetupRowId, string | undefined>>>({});
  const [busy, setBusy] = useState<Busy>(null);
  const [picking, setPicking] = useState(false);
  const [advMsg, setAdvMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [presetMsg, setPresetMsg] = useState("");
  // The Site Decoder page's "Finish setup" lands here (store.openSettingsAt).
  const sectionRef = useRef<HTMLElement>(null);
  useSettingsFocus("slacker", sectionRef);

  const applyRows = useCallback((v: SlackerSettingsView): void => {
    setView(v);
    setCommand(v.command);
    setModelDraft(v.model);
  }, []);
  const applyAdvanced = useCallback((v: SlackerSettingsView): void => {
    setHome(v.home);
    setArgs(v.extraArgs.join("\n"));
    setEnv(v.env.map((e) => ({ key: e.key, value: e.set ? MASK : "", stored: e.set })));
  }, []);

  /** Read the server's status again; the page and its menu entry follow without a reload. */
  const readStatus = useCallback(async (): Promise<void> => {
    setStatus(await api.slackerStatus());
    // Forced: a read still running started before this save.
    void refreshToolFacts({ force: true });
  }, []);

  useEffect(() => {
    Promise.all([api.slackerSettings(), api.slackerStatus()]).then(
      ([v, st]) => {
        applyRows(v);
        applyAdvanced(v);
        setStatus(st);
      },
      () => setLoadErr(true),
    );
  }, [applyRows, applyAdvanced]);

  // Row 2's list comes from the user's own AI services, read once each.
  const services = useMemo(() => usableServices(config?.providers ?? {}), [config?.providers]);
  useEffect(() => {
    for (const s of services) void loadModels(s);
  }, [services, loadModels]);
  const choices = useMemo(
    () => aiChoices({ providers: config?.providers ?? {}, defaultProvider: config?.defaultProvider ?? "", defaultModel: config?.defaultModel, lists: modelLists }),
    [config, modelLists],
  );

  /** Save one row's answer. An old check result no longer describes what is saved, so it is dropped. */
  async function saveRow(row: SetupRowId, body: Parameters<typeof api.patchSlackerSettings>[0]): Promise<boolean> {
    setBusy(row);
    setRowError((e) => ({ ...e, [row]: undefined }));
    try {
      applyRows(await api.patchSlackerSettings(body));
      setCheck(undefined);
      await readStatus();
      return true;
    } catch {
      // The server's own reason is written for a developer; the row shows its plain line.
      setRowError((e) => ({ ...e, [row]: ROW_ERRORS[row] }));
      return false;
    } finally {
      setBusy(null);
    }
  }

  /** "Find it for me": the server looks where programs are normally installed (PATH), nowhere else. */
  async function find(): Promise<void> {
    setBusy("program");
    setSearchedNotFound(false);
    let found: string | undefined;
    try {
      found = (await api.slackerSettings()).presets.find((p) => p.id === DETECTED)?.command;
    } catch {
      found = undefined;
    }
    if (found) return void (await saveRow("program", { command: found }));
    setSearchedNotFound(true);
    setBusy(null);
  }

  /** "Check it works": switch it on, then let the server start the program once. */
  async function runCheck(): Promise<void> {
    setBusy("check");
    setRowError((e) => ({ ...e, check: undefined }));
    let result: SlackerCheckResult;
    try {
      if (!view?.enabled) applyRows(await api.patchSlackerSettings({ enabled: true }));
      result = await api.slackerCheck();
    } catch {
      result = { ok: false, cause: "will-not-start" };
    }
    setCheck(result);
    await readStatus().catch(() => undefined);
    setBusy(null);
  }

  /** A preset saves what it names; values it leaves empty wait under Advanced. */
  async function applyPreset(p: SlackerPreset): Promise<void> {
    setBusy("preset");
    setPresetMsg("");
    const rows = [...env];
    for (const [key, value] of Object.entries(p.env ?? {})) {
      const at = rows.findIndex((r) => r.key === key);
      if (at >= 0) rows[at] = { ...rows[at]!, value: value || rows[at]!.value };
      else rows.push({ key, value, stored: false });
    }
    try {
      const saved = await api.patchSlackerSettings({
        ...(p.command !== undefined ? { command: p.command } : {}),
        ...(p.home !== undefined ? { home: p.home } : {}),
        ...(p.model !== undefined ? { model: p.model } : {}),
        ...(p.extraArgs !== undefined ? { extraArgs: p.extraArgs } : {}),
        ...(p.env ? { env: Object.fromEntries(rows.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])) } : {}),
      });
      applyRows(saved);
      applyAdvanced(saved);
      setCheck(undefined);
      await readStatus();
      const empty = saved.env.filter((e) => !e.set).map((e) => e.key);
      setPresetMsg(empty.length ? `Filled in from "${p.label}". Open Advanced and give ${empty.join(", ")} a value.` : `Filled in from "${p.label}".`);
    } catch {
      setPresetMsg(`"${p.label}" could not be used.`);
    } finally {
      setBusy(null);
    }
  }

  async function saveAdvanced(): Promise<void> {
    setBusy("advanced");
    setAdvMsg(null);
    try {
      const keys = env.map((r) => r.key.trim()).filter(Boolean);
      if (new Set(keys).size !== keys.length) throw new Error("Each name may appear once.");
      const saved = await api.patchSlackerSettings({
        home: home.trim(),
        extraArgs: args.split("\n").map((a) => a.trim()).filter(Boolean),
        env: Object.fromEntries(env.filter((r) => r.key.trim()).map((r) => [r.key.trim(), r.value])),
      });
      applyRows(saved);
      applyAdvanced(saved);
      setCheck(undefined);
      await readStatus();
      const empty = saved.env.filter((e) => !e.set).map((e) => e.key);
      setAdvMsg({ ok: true, text: empty.length ? `Saved. ${empty.join(", ")} still needs a value.` : "Saved." });
    } catch (e) {
      setAdvMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  }

  function openPage(): void {
    setSettings(false);
    setAppView("slacker");
  }

  const judged = setupRows({
    hasCommand: Boolean(view?.command),
    installed: status?.installed ?? false,
    searchedNotFound,
    hasModel: Boolean(view?.model),
    enabled: view?.enabled ?? false,
    ready: status?.ready ?? false,
    check,
  });
  // A save the server refused shows on its own row, over what the row would otherwise say.
  const row = (id: SetupRowId): SetupRow => {
    const line = rowError[id];
    return line ? { state: "problem", line } : judged[id];
  };
  const rows = { program: row("program"), ai: row("ai"), check: row("check") };
  const answered = rows.program.state === "done" && rows.ai.state === "done";
  const presets = (view?.presets ?? []).filter((p) => p.id !== DETECTED);
  const working = busy !== null;
  const isWindows = typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

  return (
    <section id="slacker" ref={sectionRef} data-testid="slacker-settings" className="vs-sd">
      <h3 style={{ fontSize: 15, marginBottom: 8 }}>Site Decoder</h3>
      <p className="vs-sd-intro">{SETUP_INTRO}</p>
      <details className="vs-sd-fold" data-testid="slacker-how">
        <summary>How it works</summary>
        <ol className="vs-sd-how">
          {SETUP_HOW.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      </details>
      {loadErr && <p className="vs-sd-line vs-sd-line-problem" role="alert">These settings did not load. Close Settings and open it again.</p>}
      {!view && !loadErr && <p className="vs-sd-help" role="status">Loading…</p>}
      {view && (
        <>
          {presets.length > 0 && (
            <div className="vs-sd-controls" role="group" aria-labelledby={ids.preset}>
              <span id={ids.preset} className="vs-field-label">Quick setup:</span>
              {presets.map((p) => (
                <button key={p.id} type="button" className="vs-btn-ghost vs-btn" title={p.description} disabled={working} data-testid="slacker-preset" onClick={() => void applyPreset(p)}>{p.label}</button>
              ))}
              {presetMsg && <span role="status" className="vs-sd-help" data-testid="slacker-preset-msg">{presetMsg}</span>}
            </div>
          )}
          <ol className="vs-sd-rows">
            <SetupRowView n={1} id="program" row={rows.program}>
              <div className="vs-sd-controls">
                <button type="button" className={rows.program.state === "done" ? "vs-btn-ghost vs-btn" : "vs-btn"} disabled={working} data-testid="slacker-find" onClick={() => void find()}>
                  {busy === "program" ? "Looking…" : "Find it for me"}
                </button>
                <button type="button" className="vs-btn-ghost vs-btn" disabled={working} data-testid="slacker-choose" onClick={() => setPicking(true)}>Choose the file</button>
              </div>
              <TypeItIn
                summary="Type it in instead"
                label="Where the program file is"
                help="Paste the program file's full location (its path)."
                placeholder={isWindows ? "e.g. C:\\Users\\you\\tools\\site-decoder\\decoder.exe" : "e.g. ~/tools/site-decoder/bin/decoder"}
                value={command}
                busy={working}
                testid="slacker-command"
                inputId={ids.command}
                onChange={setCommand}
                onUse={() => void saveRow("program", { command: command.trim() })}
              />
            </SetupRowView>
            <SetupRowView n={2} id="ai" row={rows.ai}>
              <AiRowControl
                choices={choices}
                saved={view.model}
                loading={services.some((s) => modelLists[s]?.loading === true)}
                busy={working}
                aiSettingsName={YOUR_AI}
                onPick={(id) => void saveRow("ai", { model: id })}
                onOpenAi={() => openSettingsAt("providers")}
                onReload={() => {
                  for (const s of services) void reloadModels(s);
                }}
              />
              <TypeItIn
                summary="Type a model ID instead"
                label="Model ID"
                help="The exact name your AI service gives this model."
                placeholder="e.g. anthropic.claude-3-haiku-20240307-v1:0"
                value={modelDraft}
                busy={working}
                testid="slacker-model"
                inputId={ids.model}
                onChange={setModelDraft}
                onUse={() => void saveRow("ai", { model: modelDraft.trim() })}
              />
            </SetupRowView>
            <SetupRowView n={3} id="check" row={rows.check}>
              <div className="vs-sd-controls">
                {rows.check.state === "done" && <button type="button" className="vs-btn" data-testid="slacker-open-page" onClick={openPage}>Open Site Decoder</button>}
                {/* One thing at a time: the check waits for the two answers above it. */}
                <button type="button" className={rows.check.state === "done" ? "vs-btn-ghost vs-btn" : "vs-btn"} disabled={working || !answered} data-testid="slacker-check" onClick={() => void runCheck()}>
                  {busy === "check" ? "Checking…" : "Check it works"}
                </button>
                {!answered && <span className="vs-sd-help" data-testid="slacker-check-wait">Answer the two questions above first.</span>}
                {view.enabled && <button type="button" className="vs-btn-ghost vs-btn" disabled={working} data-testid="slacker-turn-off" onClick={() => void saveRow("check", { enabled: false })}>Turn off</button>}
              </div>
            </SetupRowView>
          </ol>
          <AdvancedFold
            ids={{ home: ids.home, args: ids.args }}
            mask={MASK}
            home={home}
            args={args}
            env={env}
            busy={working}
            msg={advMsg}
            onHome={setHome}
            onArgs={setArgs}
            onEnv={setEnv}
            onSave={() => void saveAdvanced()}
          />
        </>
      )}
      {picking && <FilePicker title="Choose the program file" allowedFolders={config?.workspaceRoots ?? []} onPick={(p) => void saveRow("program", { command: p })} onClose={() => setPicking(false)} />}
    </section>
  );
}
