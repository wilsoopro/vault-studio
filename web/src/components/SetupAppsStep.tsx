/**
 * web/src/components/SetupAppsStep.tsx — the setup wizard's step 4, "Connect
 * apps". It mounts the same Connect cards Settings > Apps uses (PresetCard:
 * create from the preset, test, switch on only if the test passes): Gmail,
 * Google Drive and Calendar first, the rest behind "More apps". The Google
 * preset starts read-only. The import line on top always says what the scan
 * of Kiro and Claude Code found (found N, or none).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { McpImportResult, McpImportSource, McpPreset, McpServerPublic } from "@shared/types";
import { api } from "../api/client";
import { CONNECT_APPS, ImportLineView, importDoneText, type CardOp, type ConnectApp, type ImportScan } from "./McpConnect";
import { ComingSoonCard, ImportPanel, PresetCard, appLookalike, appServer, importFoundAll, importPlan, presetLookalike, presetServer, runImportPlan } from "../pages/McpSettings";
import { AppsStepView } from "./SetupSteps";

/** The three cards step 4 shows first; the other apps sit behind "More apps". */
export const WIZARD_MAIN_APPS: readonly string[] = ["gmail", "google-drive", "calendar"];

const IMPORT_SOURCES: readonly McpImportSource[] = ["kiro", "claude"];
const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function SetupAppsStep() {
  const [servers, setServers] = useState<McpServerPublic[] | undefined>();
  const [presets, setPresets] = useState<McpPreset[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [scan, setScan] = useState<ImportScan>({ kind: "loading" });
  const [importBusy, setImportBusy] = useState(false);
  const [importDone, setImportDone] = useState<string | undefined>();
  const [picking, setPicking] = useState<McpImportSource | undefined>();
  const scanned = useRef<McpImportResult[]>([]);
  // One Connect state per preset id, shared by the cards that use the same preset (the three Google cards).
  const [ops, setOps] = useState<Record<string, CardOp | undefined>>({});
  const opProps = (presetId: string) => ({ op: ops[presetId], onOp: (op: CardOp | undefined) => setOps((cur) => ({ ...cur, [presetId]: op })) });

  const load = useCallback(() => {
    api.listMcpServers().then((s) => { setServers(s); setError(undefined); }).catch((e) => setError(errMessage(e)));
  }, []);
  // The scan: a dry run of both tools' settings. Nothing is added and nothing is started.
  const rescan = useCallback(() => {
    setScan({ kind: "loading" });
    Promise.all(IMPORT_SOURCES.map((s) => api.importMcp(s, { dryRun: true })))
      .then((results) => {
        scanned.current = results;
        setScan({ kind: "done", found: importFoundAll(results) });
      })
      .catch((e) => setScan({ kind: "error", message: errMessage(e) }));
  }, []);
  const loadPresets = useCallback(() => {
    api.listMcpPresets().then(setPresets).catch((e) => setError(errMessage(e)));
  }, []);
  useEffect(() => {
    load();
    rescan();
    loadPresets();
  }, [load, rescan, loadPresets]);

  /** "Yes": add every tool the scan found. Like every import they are added switched off. */
  async function addAllFound(): Promise<void> {
    setImportBusy(true);
    const r = await runImportPlan(importPlan(scanned.current), async (source, ids) => (await api.importMcp(source, { dryRun: false, ids })).created?.length ?? 0);
    setImportDone(importDoneText(r.added, r.failure));
    rescan();
    setImportBusy(false);
    load();
  }
  /** "Pick": the checklist, opened on the first tool that has something new. */
  function openChecklist(): void {
    const first = scan.kind === "done" ? (scan.found.find((f) => f.fresh > 0) ?? scan.found.find((f) => f.total > 0)) : undefined;
    setPicking(first?.source ?? "kiro");
  }

  const card = (app: ConnectApp) => {
    const own = presets?.find((p) => p.id === app.presetId);
    if (!presets || !own) return <ComingSoonCard key={app.id} app={app} />;
    const server = appServer(app, presets, servers);
    // A server made from another preset that covers this app (Drive) keeps that preset's fields.
    const preset = presets.find((p) => p.id === server?.preset) ?? own;
    return <PresetCard key={app.id} app={app} preset={preset} server={server} lookalike={appLookalike(app, presets, servers)} onChanged={load} {...opProps(preset.id)} />;
  };
  // Apps from the user's own local pack have no card of their own: they are listed after the built-in ones.
  const local = (presets ?? []).filter((p) => p.source === "local");

  return (
    <AppsStepView
      importLine={
        <>
          <ImportLineView scan={scan} busy={importBusy} done={importDone} onYes={() => void addAllFound()} onPick={openChecklist} onRescan={rescan} />
          {picking && <ImportPanel key={picking} initialSource={picking} onAdded={() => { load(); rescan(); }} onClose={() => setPicking(undefined)} />}
        </>
      }
      loading={!presets}
      error={error}
      onRetry={() => { load(); loadPresets(); }}
      cards={CONNECT_APPS.filter((a) => WIZARD_MAIN_APPS.includes(a.id)).map(card)}
      more={
        <>
          {CONNECT_APPS.filter((a) => !WIZARD_MAIN_APPS.includes(a.id)).map(card)}
          {local.map((p) => <PresetCard key={p.id} preset={p} server={presetServer(p, servers)} lookalike={presetLookalike(p, servers) !== undefined} onChanged={load} {...opProps(p.id)} />)}
        </>
      }
      connected={servers?.filter((s) => s.enabled).length ?? 0}
    />
  );
}
