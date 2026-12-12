/**
 * web/src/components/OperatingPicture.tsx — the top of the Command Centre
 * (wave 4, #6): the Needs action / Attention / Healthy / Domains tiles, the
 * domain cards (today, build loop, connectors, automations, sync, plugin
 * cards) and the saved commands from <home>/commands.json.
 *
 * Every card action is a pointer to something that already exists: a view of
 * this app (or Settings), or a saved command, which runs through the same
 * route as the Run button below (denylist, confirm and platform checks are
 * the server's). Plugin text is rendered as plain text, never as HTML.
 */
import { useCallback, useEffect, useState } from "react";
import { AUTOMATION_STREAM, BUILD_STREAM, type CommandCentreAction, type CommandCentreSnapshot, type SavedCommandRunResult, type SavedCommandView } from "@shared/types";
import { api, ApiError } from "../api/client";
import { useStore } from "../store";
import { isAppView } from "../lib/views";
import { formatArgv, shownPicture, summaryTiles } from "../lib/wave4";
import { ConfirmDialog, useStreamNudges } from "./ops";
import { useJarvisPrefs } from "./useJarvisPrefs";

const errMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The result of the last Run of one command, shown under its row. */
type RunState = { busy: true } | { busy: false; ok: boolean; text: string; output?: string };

function SavedCommands({ commands, error, onRun, runs }: { commands: SavedCommandView[]; error?: string; onRun: (c: SavedCommandView) => void; runs: Record<string, RunState> }) {
  return (
    <section className="vs-card vs-cc-commands" aria-labelledby="cc-commands-title" data-testid="cc-saved-commands">
      <div className="vs-cc-section-head">
        <h3 id="cc-commands-title">Saved commands</h3>
        <span className="vs-cc-source">&lt;data home&gt;/commands.json</span>
      </div>
      {error && <div role="alert" className="vs-cc-err">{error}</div>}
      {commands.length === 0 ? (
        <p className="vs-cc-muted" data-testid="cc-commands-empty">
          No saved commands yet. Add entries such as <code>{'{"id":"status","argv":["git","status"]}'}</code> to <code>commands.json</code> in your data
          home. Commands are argv lists (never shell lines), and the always-blocked list applies to every run.
        </p>
      ) : (
        <ul className="vs-cc-command-list">
          {commands.map((c) => {
            const r = runs[c.id];
            const disabled = Boolean(c.problem) || c.platformBlocked || (r !== undefined && r.busy);
            return (
              <li key={`${c.id}-${c.label}`} data-testid={`cc-command-${c.id}`} data-blocked={c.platformBlocked ? "true" : "false"}>
                <div className="vs-cc-command-row">
                  <div className="vs-cc-command-text">
                    <strong>{c.label}</strong>
                    {c.description && <span className="vs-cc-muted"> {c.description}</span>}
                    {c.argv.length > 0 && <div className="mono vs-cc-argv">{formatArgv(c.argv)}</div>}
                    {c.problem && <div className="vs-cc-err">{c.problem}</div>}
                  </div>
                  <div className="vs-cc-command-actions">
                    {c.platformBlocked && <span className="vs-chip" title="This command needs another operating system">Other OS only</span>}
                    {c.confirm && !c.platformBlocked && <span className="vs-chip">asks first</span>}
                    <button
                      type="button"
                      className="vs-btn-ghost vs-btn"
                      data-testid={`cc-command-run-${c.id}`}
                      disabled={disabled}
                      aria-label={`Run ${c.label}`}
                      onClick={() => onRun(c)}
                    >
                      {r?.busy ? "Running…" : "Run"}
                    </button>
                  </div>
                </div>
                {r && !r.busy && (
                  <div role="status" data-testid={`cc-command-result-${c.id}`} className={r.ok ? "vs-cc-result" : "vs-cc-result vs-cc-result-bad"}>
                    <div>{r.text}</div>
                    {r.output !== undefined && r.output !== "" && <pre className="mono">{r.output}</pre>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function OperatingPicture() {
  const setView = useStore((s) => s.setView);
  const setSettings = useStore((s) => s.setSettings);
  const [loaded, setSnap] = useState<CommandCentreSnapshot | undefined>();
  // The Voice commands card is drawn only while Voice commands is on (the same switch the menu uses).
  const voiceCommands = useJarvisPrefs().orb;
  const snap = loaded && shownPicture(loaded, voiceCommands);
  const [commands, setCommands] = useState<SavedCommandView[]>([]);
  const [commandsErr, setCommandsErr] = useState<string | undefined>();
  const [err, setErr] = useState<string | undefined>();
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  const [confirming, setConfirming] = useState<SavedCommandView | undefined>();

  const load = useCallback(() => {
    api.getCommandCentre().then((s) => {
      setSnap(s);
      setErr(undefined);
    }).catch((e) => setErr(errMessage(e)));
    api.listCommands().then((r) => {
      setCommands(r.commands);
      setCommandsErr(r.error);
    }).catch((e) => setCommandsErr(errMessage(e)));
  }, []);
  useEffect(load, [load]);
  // The build loop and automations cards move with builds and runs.
  useStreamNudges(BUILD_STREAM, load, 400);
  useStreamNudges(AUTOMATION_STREAM, load, 400);

  async function run(c: SavedCommandView, confirm: boolean) {
    setRuns((r) => ({ ...r, [c.id]: { busy: true } }));
    try {
      const res: SavedCommandRunResult = await api.runCommand(c.id, confirm);
      const text = res.ok ? `Finished in ${(res.durationMs / 1000).toFixed(1)} s.` : res.timedOut ? "Timed out." : `Exited with code ${res.exitCode ?? "?"}.`;
      setRuns((r) => ({ ...r, [c.id]: { busy: false, ok: res.ok, text, output: res.output.trimEnd() } }));
    } catch (e) {
      if (e instanceof ApiError && e.status === 428) {
        setRuns((r) => {
          const { [c.id]: _gone, ...rest } = r;
          return rest;
        });
        setConfirming(c);
        return;
      }
      setRuns((r) => ({ ...r, [c.id]: { busy: false, ok: false, text: errMessage(e) } }));
    }
    load();
  }

  function act(a: CommandCentreAction) {
    if (a.kind === "view") {
      if (a.target === "settings") setSettings(true);
      else if (isAppView(a.target)) setView(a.target);
      return;
    }
    const c = commands.find((x) => x.id === a.target);
    if (c) void run(c, false);
  }

  const toneWord = { ok: "healthy", warn: "attention", error: "needs action", idle: "idle" } as const;

  return (
    <div className="vs-cc-picture" data-testid="cc-operating-picture">
      {err && <div role="alert" className="vs-cc-err">Could not load the operating picture: {err}</div>}
      <div className="vs-cc-tiles" data-testid="cc-summary">
        {(snap ? summaryTiles(snap.summary) : summaryTiles({ errors: 0, attention: 0, healthy: 0, idle: 0, domains: 0 })).map((t) => (
          <div key={t.label} className="vs-card vs-cc-tile" data-tone={t.tone} data-testid={`cc-tile-${t.tone}`}>
            <div className="vs-cc-tile-label">{t.label}</div>
            <div className="vs-cc-tile-value">{snap ? t.value : "…"}</div>
          </div>
        ))}
      </div>
      <div className="vs-cc-section-rule">
        <h3>Operating picture</h3>
        <button type="button" className="vs-btn-ghost vs-btn" data-testid="cc-refresh" onClick={load}>Refresh</button>
      </div>
      <div className="vs-cc-domains">
        {snap?.domains.map((d) => (
          <article key={d.id} className="vs-card vs-cc-domain" data-tone={d.tone} data-testid={`cc-domain-${d.id}`} aria-label={`${d.label}: ${toneWord[d.tone]}`}>
            <header className="vs-cc-domain-head">
              <div>
                <h4>
                  <span className="vs-cc-dot" aria-hidden="true" />
                  {d.label}
                </h4>
                <div className="vs-cc-domain-status" data-testid={`cc-domain-status-${d.id}`}>{d.status}</div>
              </div>
              <span className="vs-cc-source">{d.source}</span>
            </header>
            {d.detail && <p className="vs-cc-domain-detail">{d.detail}</p>}
            {d.metrics.length > 0 && (
              <div className="vs-cc-metrics">
                {d.metrics.slice(0, 5).map((m) => (
                  <span key={m.label} className="vs-chip mono">{m.label}: {String(m.value)}</span>
                ))}
              </div>
            )}
            {d.actions.length > 0 && (
              <div className="vs-cc-domain-actions">
                {d.actions.map((a) => (
                  <button key={`${a.kind}:${a.target}`} type="button" className="vs-btn-ghost vs-btn" onClick={() => act(a)}>
                    {a.label}
                  </button>
                ))}
              </div>
            )}
          </article>
        ))}
      </div>
      <SavedCommands commands={commands} {...(commandsErr ? { error: commandsErr } : {})} runs={runs} onRun={(c) => (c.confirm ? setConfirming(c) : void run(c, false))} />
      <ConfirmDialog
        open={confirming !== undefined}
        testId="cc-command-confirm"
        title={`Run "${confirming?.label ?? ""}"?`}
        confirmLabel="Run it"
        onConfirm={() => {
          const c = confirming;
          setConfirming(undefined);
          if (c) void run(c, true);
        }}
        onCancel={() => setConfirming(undefined)}
      >
        <span className="mono">{confirming ? formatArgv(confirming.argv) : ""}</span>
      </ConfirmDialog>
    </div>
  );
}
