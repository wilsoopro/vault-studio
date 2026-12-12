/**
 * web/src/pages/Slacker.tsx — the Slacker tab (edition 3, package A): type a
 * site and a goal; the user's own Site Decoder CLI (an external site
 * reverse-engineering tool) maps the screens, captures the real API calls,
 * proves them standalone, freezes a recipe and writes an impact summary.
 *
 * One column, top to bottom: header (status chip + what it does), input,
 * the Orient / Capture / Prove / Freeze strip with an elapsed timer and
 * Abort, the live log, the results tabs (Screens / APIs / Recipe / Impact),
 * the recipes library and the run history.
 *
 * Everything in the results is DERIVED from the run's own log and saved
 * recipe on the server (GET /api/slacker/analysis/:id) and is labelled so;
 * the stage strip follows heading lines the CLI prints (a heuristic, see
 * server/slacker-analysis.ts detectStage). A run keeps going if the page is
 * closed; on return the page re-attaches by polling the run's record.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { SlackerAnalysis, SlackerRecipeSummary, SlackerRunEvent, SlackerRunSummary, SlackerStage, SlackerStatus } from "@shared/types";
import { SLACKER_STAGES } from "@shared/types";
import { deriveRecipeName, RECIPE_NAME_RE } from "@shared/slacker-names";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";
import { api } from "../api/client";
import { SectionIntro } from "../components/SectionIntro";
import { useStore } from "../store";

const STAGE_LABEL: Record<SlackerStage, string> = { orient: "Orient", capture: "Capture", prove: "Prove", freeze: "Freeze" };
const STAGE_HINT: Record<SlackerStage, string> = {
  orient: "the screens the goal needs",
  capture: "the real network calls",
  prove: "each call replayed on its own",
  freeze: "the recipe saved",
};
type StageState = "idle" | "active" | "done";
type ResultTab = "screens" | "apis" | "recipe" | "impact";
const TABS: { id: ResultTab; label: string }[] = [
  { id: "screens", label: "Screens" },
  { id: "apis", label: "APIs" },
  { id: "recipe", label: "Recipe" },
  { id: "impact", label: "Impact" },
];
const LOG_LIMIT = 4000; // chunks kept in the page (the server keeps the full capped log)
const POLL_MS = 1500;

/** The strip's states when `reached` is the furthest stage and the run is (not) finished cleanly. */
export function stageStates(reached: SlackerStage | null, finishedOk: boolean): Record<SlackerStage, StageState> {
  const at = reached ? SLACKER_STAGES.indexOf(reached) : -1;
  return Object.fromEntries(
    SLACKER_STAGES.map((s, i) => [s, i < at || (i === at && finishedOk) ? "done" : i === at ? "active" : "idle"]),
  ) as Record<SlackerStage, StageState>;
}

/** "3 min 05 s" / "42 s". */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
}

function duration(r: SlackerRunSummary): string {
  if (!r.endedAt) return "running";
  return elapsedText(Date.parse(r.endedAt) - Date.parse(r.startedAt));
}

function StatusChip({ status, onSettings }: { status: SlackerStatus | null; onSettings: () => void }) {
  if (!status) return <span className="vs-chip" data-testid="slacker-status">Checking…</span>;
  if (status.ready) return <span className="vs-chip vs-chip-ok" data-testid="slacker-status">Ready</span>;
  const label = !status.configured ? "Not configured" : !status.installed ? "Not installed" : !status.enabled ? "Off" : "Needs settings";
  return (
    <span className="vs-slk-status">
      <span className="vs-chip vs-chip-warn" data-testid="slacker-status">{label}</span>
      <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-open-settings" onClick={onSettings}>Open Settings</button>
    </span>
  );
}

/** First-run onboarding: each thing a run needs, ticked off as it is done, with the one fix still blocking. */
function SetupChecklist({ status, onSettings }: { status: SlackerStatus; onSettings: () => void }) {
  const steps: { id: string; label: string; done: boolean; hint: string }[] = [
    {
      id: "command",
      label: "Point Studio at the Site Decoder program",
      done: status.hasCommand ?? status.configured,
      hint: status.detected ? "An install was found on this machine: click Use detected install in Settings." : "Paste the full path to the Site Decoder program.",
    },
    { id: "installed", label: "Program found and runnable", done: status.installed, hint: "Check the path points at the Site Decoder program itself." },
    { id: "model", label: "Choose a model", done: status.hasModel ?? status.configured, hint: "The model ID Site Decoder should use, e.g. a Bedrock model ID." },
    { id: "enabled", label: "Turn Site Decoder on", done: status.enabled, hint: "Tick Turn the Site Decoder tab on." },
    { id: "env", label: "Fill in required values", done: status.missingEnv.length === 0, hint: `Missing: ${status.missingEnv.join(", ")}.` },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return (
    <div className="vs-slk-setup" data-testid="slacker-not-ready" role="region" aria-label="Set up Site Decoder">
      <div className="vs-slk-row">
        <strong>Set up Site Decoder</strong>
        <span className="vs-home-dim">{doneCount} of {steps.length} done · about 2 minutes</span>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn" data-testid="slacker-setup-open" onClick={onSettings}>Finish setup</button>
      </div>
      <ol className="vs-slk-steps">
        {steps.map((s) => (
          <li key={s.id} data-testid={`slacker-setup-${s.id}`} data-done={s.done}>
            <span aria-hidden="true">{s.done ? "✓" : "○"}</span> {s.label}
            <span className="vs-sr-only">{s.done ? " (done)" : " (to do)"}</span>
            {!s.done && <span className="vs-home-dim"> — {s.hint}</span>}
          </li>
        ))}
      </ol>
      {status.reason && <p className="vs-home-dim">{status.reason}</p>}
    </div>
  );
}

/** Starter goals for a first run: they fill the Goal box only. */
const EXAMPLE_GOALS = [
  "read the table on this page and return it as rows",
  "find the search API and return the results for a query",
  "list today's items with their status",
];

/** Export a programmatic recipe to a standalone MCP server, then offer "Add to MCP" for each file made. */
function ExportFlow({ recipe }: { recipe: SlackerRecipeSummary }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [files, setFiles] = useState<{ name: string; added?: string }[]>([]);
  if (!recipe.exportable) {
    return (
      <p className="vs-home-dim" data-testid="slacker-export-why">
        This is an <strong>{recipe.type}</strong> recipe, so it cannot be exported: an agentic recipe needs a model every time it runs. Ask the Site Decoder CLI to rebuild it as a programmatic recipe to freeze it into a standalone MCP server.
      </p>
    );
  }
  async function run(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.slackerExport([recipe.name]);
      setFiles(r.created.map((c) => ({ name: c.name })));
      setMsg({ ok: true, text: `Exported to ${r.dir}.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  async function add(name: string): Promise<void> {
    try {
      const r = await api.slackerAddToMcp(name);
      setFiles((fs) => fs.map((f) => (f.name === name ? { ...f, added: r.server.id } : f)));
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }
  return (
    <div className="vs-slk-export" data-testid="slacker-export">
      <button type="button" className="vs-btn" disabled={busy} data-testid="slacker-export-btn" onClick={() => void run()}>
        {busy ? "Exporting…" : "Export to MCP server"}
      </button>
      {msg && <p role="status" className={msg.ok ? "vs-home-dim" : "vs-health-err"}>{msg.text}</p>}
      {files.length > 0 && (
        <ul className="vs-slk-list">
          {files.map((f) => (
            <li key={f.name}>
              <span className="mono">{f.name}</span>{" "}
              {f.added ? (
                <span className="vs-chip" data-testid="slacker-added">Added to {SP.apps} as {f.added} (off until you turn it on)</span>
              ) : (
                <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-add-mcp" onClick={() => void add(f.name)}>Add to MCP</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Results({ a, tab, setTab }: { a: SlackerAnalysis; tab: ResultTab; setTab: (t: ResultTab) => void }) {
  const tabId = useId();
  return (
    <section className="vs-card vs-slk-card" aria-label="Results" data-testid="slacker-results">
      <div className="vs-slk-row">
        <h3>Results</h3>
        <span className="vs-home-dim">Derived from the run log and the saved recipe.</span>
      </div>
      <div className="vs-seg vs-slk-tabs" role="tablist" aria-label="Result views">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${tabId}-${t.id}`}
            aria-selected={tab === t.id}
            aria-pressed={tab === t.id}
            aria-controls={`${tabId}-panel`}
            data-testid={`slacker-tab-${t.id}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tab}`} className="vs-slk-panel" data-testid={`slacker-panel-${tab}`}>
        {tab === "screens" &&
          (a.uiMap.length === 0 ? (
            <p className="vs-home-dim">The run did not list any screens or pages.</p>
          ) : (
            <ul className="vs-slk-list">
              {a.uiMap.map((s) => (
                <li key={s.label}>
                  {s.label} <span className="vs-chip">{s.source === "recipe" ? "from the recipe" : "from the log"}</span>
                </li>
              ))}
            </ul>
          ))}
        {tab === "apis" &&
          (a.apis.length === 0 ? (
            <p className="vs-home-dim">No API calls were found in the log or the recipe.</p>
          ) : (
            <div className="vs-slk-table-wrap">
              <table className="vs-slk-table">
                <thead>
                  <tr><th scope="col">Method</th><th scope="col">URL</th><th scope="col">Found in</th></tr>
                </thead>
                <tbody>
                  {a.apis.map((x) => (
                    <tr key={`${x.method} ${x.url}`} data-testid="slacker-api-row">
                      <td className="mono">{x.method || "—"}</td>
                      <td className="mono vs-slk-url">{x.url}</td>
                      <td>{x.source}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        {tab === "recipe" &&
          (!a.recipe ? (
            <p className="vs-home-dim">The run did not save a recipe.</p>
          ) : (
            <div>
              <p>
                <strong className="mono">{a.recipe.name}</strong> <span className="vs-chip" data-testid="slacker-recipe-type">{a.recipe.type}</span>{" "}
                <span className="vs-home-dim">{a.recipe.steps} step(s)</span>
              </p>
              {a.recipe.description && <p className="vs-home-dim">{a.recipe.description}</p>}
              <ol className="vs-slk-steps">
                {a.recipe.stepList.map((s, i) => (
                  <li key={i}>
                    {s.tool && <span className="mono vs-chip">{s.tool}</span>} {s.intent}
                  </li>
                ))}
              </ol>
              <ExportFlow recipe={a.recipe} />
            </div>
          ))}
        {tab === "impact" && (a.impact ? <p className="vs-slk-impact" data-testid="slacker-impact">{a.impact}</p> : <p className="vs-home-dim" data-testid="slacker-impact">The run did not write an impact summary.</p>)}
      </div>
    </section>
  );
}

export function Slacker() {
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const ids = { site: useId(), goal: useId(), name: useId(), prompt: useId() };
  const [status, setStatus] = useState<SlackerStatus | null>(null);
  const [recipes, setRecipes] = useState<SlackerRecipeSummary[]>([]);
  const [runs, setRuns] = useState<SlackerRunSummary[]>([]);
  const [loadErr, setLoadErr] = useState("");
  // Input.
  const [site, setSite] = useState("");
  const [goal, setGoal] = useState("");
  const [name, setName] = useState("");
  const [browser, setBrowser] = useState(true);
  const [incognito, setIncognito] = useState(false);
  const [importCookies, setImportCookies] = useState(false);
  const [freeOpen, setFreeOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  // The run.
  const [running, setRunning] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [reached, setReached] = useState<SlackerStage | null>(null);
  const [finishedOk, setFinishedOk] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [log, setLog] = useState<{ s: "o" | "e"; t: string }[]>([]);
  const [logOpen, setLogOpen] = useState(true);
  const [runMsg, setRunMsg] = useState<{ text: string; fix?: string } | null>(null);
  const [endText, setEndText] = useState("");
  // Results.
  const [analysis, setAnalysis] = useState<SlackerAnalysis | null>(null);
  const [tab, setTab] = useState<ResultTab>("impact");
  const logRef = useRef<HTMLPreElement>(null);
  const attached = useRef(false);

  const autoName = site.trim() && goal.trim() ? deriveRecipeName(site.trim(), goal.trim()) : "";
  const nameBad = name.trim() !== "" && !RECIPE_NAME_RE.test(name.trim());

  const refresh = useCallback(async () => {
    try {
      const [st, rc, rn] = await Promise.all([api.slackerStatus(), api.slackerRecipes(), api.slackerRuns()]);
      setStatus(st);
      setRecipes(rc.recipes);
      setRuns(rn.runs);
      setLoadErr("");
      return st;
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  const loadAnalysis = useCallback(async (id: string, pickTab?: ResultTab) => {
    try {
      setAnalysis(await api.slackerAnalysis(id));
      if (pickTab) setTab(pickTab);
    } catch (e) {
      setRunMsg({ text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  /** Re-attach to a run that is still going (started in another tab, or before a reload). */
  const attach = useCallback(
    async (id: string) => {
      setRunning(true);
      setRunId(id);
      setAnalysis(null);
      for (;;) {
        let r: Awaited<ReturnType<typeof api.slackerRun>>;
        try {
          r = await api.slackerRun(id);
        } catch {
          break;
        }
        setLog(r.run.log.slice(-LOG_LIMIT));
        setReached(r.run.stage ?? null);
        setStartedAt(Date.parse(r.run.startedAt));
        if (!r.running) {
          setFinishedOk(r.run.exitCode === 0);
          setEndText(r.run.aborted ? "Aborted." : `Finished (exit ${r.run.exitCode ?? "by a signal"}).`);
          break;
        }
        await new Promise((res) => setTimeout(res, POLL_MS));
      }
      setRunning(false);
      await refresh();
      await loadAnalysis(id, "impact");
    },
    [refresh, loadAnalysis],
  );

  useEffect(() => {
    void refresh().then((st) => {
      if (st?.running && st.runningId && !attached.current) {
        attached.current = true;
        void attach(st.runningId);
      }
    });
  }, [refresh, attach]);

  // The elapsed timer ticks only while a run is going.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);

  // Autoscroll the log while it grows, unless the user scrolled up to read.
  const stick = useRef(true);
  useEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [log, logOpen]);

  function onEvent(ev: SlackerRunEvent): void {
    if (ev.stream === "start") setRunId(ev.id);
    else if (ev.stream === "stdout" || ev.stream === "stderr") {
      const chunk = { s: ev.stream === "stdout" ? ("o" as const) : ("e" as const), t: ev.text };
      setLog((l) => (l.length >= LOG_LIMIT ? [...l.slice(-LOG_LIMIT + 1), chunk] : [...l, chunk]));
    } else if (ev.stream === "stage") setReached(ev.stage);
    else if (ev.stream === "error") setRunMsg({ text: ev.text });
    else if (ev.stream === "end") {
      setNow(Date.now());
      setFinishedOk(ev.code === 0 && !ev.aborted);
      setEndText(ev.aborted ? "Aborted." : ev.code === 0 ? "Finished." : `Finished with exit code ${ev.code}.`);
      setRunId(ev.id);
    }
  }

  async function start(body: Parameters<typeof api.slackerStart>[0]): Promise<void> {
    setRunMsg(null);
    setEndText("");
    setAnalysis(null);
    setLog([]);
    setReached(null);
    setFinishedOk(false);
    setStartedAt(Date.now());
    setNow(Date.now());
    setRunning(true);
    stick.current = true;
    let id: string | null = null;
    try {
      const r = await api.slackerStart(body, (ev) => {
        if (ev.stream === "start" || ev.stream === "end") id = ev.id;
        onEvent(ev);
      });
      if (!r.streamed) setRunMsg({ text: r.error, ...(r.fix ? { fix: r.fix } : {}) });
    } catch (e) {
      // The stream broke (network, reload): the run itself goes on; re-attach to it.
      setRunMsg({ text: `Lost the live stream (${e instanceof Error ? e.message : String(e)}); following the run instead.` });
      if (id) return void (await attach(id));
    } finally {
      setRunning(false);
    }
    await refresh();
    if (id) await loadAnalysis(id, "impact");
  }

  function build(e: FormEvent): void {
    e.preventDefault();
    if (nameBad) return;
    void start({ site: site.trim(), goal: goal.trim(), ...(name.trim() ? { recipeName: name.trim() } : {}), browser, incognito, importCookies });
  }

  function runFree(): void {
    void start({ prompt: prompt.trim(), browser, incognito, importCookies });
  }

  async function abort(): Promise<void> {
    try {
      await api.slackerAbort();
    } catch (e) {
      setRunMsg({ text: e instanceof Error ? e.message : String(e) });
    }
  }

  /** Library "Run again": fill the form from the last run that made this recipe (or its description). */
  function prefill(r: SlackerRecipeSummary): void {
    const last = runs.find((x) => x.recipeName === r.name && x.site);
    setSite(last?.site ?? "");
    setGoal(last?.goal ?? r.description);
    setName(r.name);
    document.getElementById(ids.site)?.focus();
  }

  async function openRun(r: SlackerRunSummary): Promise<void> {
    if (running) return;
    setRunMsg(null);
    try {
      const { run } = await api.slackerRun(r.id);
      setRunId(r.id);
      setLog(run.log.slice(-LOG_LIMIT));
      setReached(run.stage ?? null);
      setFinishedOk(run.exitCode === 0 && !run.aborted);
      setStartedAt(Date.parse(run.startedAt));
      setNow(run.endedAt ? Date.parse(run.endedAt) : Date.now());
      setEndText(run.aborted ? "Aborted." : `Finished (exit ${run.exitCode ?? "by a signal"}).`);
      await loadAnalysis(r.id, "impact");
    } catch (e) {
      setRunMsg({ text: e instanceof Error ? e.message : String(e) });
    }
  }

  const states = stageStates(reached, finishedOk);
  const ready = status?.ready === true;
  const canBuild = ready && !running && site.trim() !== "" && goal.trim() !== "" && !nameBad;
  const elapsed = startedAt ? elapsedText(now - startedAt) : "";

  return (
    <section aria-label="Site Decoder" data-testid="slacker-view" className="vs-scroll vs-page vs-slk">
      <header className="vs-page-head">
        <div>
          <h2>Site Decoder</h2>
        </div>
        <span className="vs-topbar-spacer" />
        <StatusChip status={status} onSettings={() => openSettingsAt("slacker")} />
      </header>
      <SectionIntro view="slacker" />

      <section className="vs-card vs-slk-card" aria-label="About" data-testid="slacker-header">
        <p className="vs-slk-lede">Type a site. Site Decoder maps its screens, finds the real API behind them, freezes a recipe and explains the impact.</p>
        {status && !status.ready && <SetupChecklist status={status} onSettings={() => openSettingsAt("slacker")} />}
        {browser && <p className="vs-home-dim" data-testid="slacker-browser-note">Headless browser only on this machine; sign-in-walled pages need a browser session (turn on Import browser cookies, or sign in where the Site Decoder CLI runs).</p>}
        {loadErr && <p className="vs-health-err" role="alert">{loadErr}</p>}
      </section>

      <form className="vs-card vs-slk-card vs-slk-form" aria-label="Build from a site" data-testid="slacker-form" onSubmit={build}>
        <div>
          <label htmlFor={ids.site} className="vs-field-label">Site URL</label>
          <input id={ids.site} className="vs-input" inputMode="url" autoComplete="url" placeholder="https://example.com/reports" data-testid="slacker-site" value={site} onChange={(e) => setSite(e.target.value)} />
        </div>
        <div>
          <label htmlFor={ids.goal} className="vs-field-label">Goal</label>
          <textarea id={ids.goal} className="vs-input" rows={3} placeholder="e.g. read the capacity table for today" data-testid="slacker-goal" value={goal} onChange={(e) => setGoal(e.target.value)} />
          {!goal.trim() && runs.length === 0 && (
            <div className="vs-slk-row" role="group" aria-label="Example goals" data-testid="slacker-examples">
              <span className="vs-home-dim">Try:</span>
              {EXAMPLE_GOALS.map((g) => (
                <button key={g} type="button" className="vs-btn-ghost vs-btn" onClick={() => setGoal(g)}>{g}</button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label htmlFor={ids.name} className="vs-field-label">Recipe name</label>
          <input id={ids.name} className="vs-input mono" placeholder={autoName || "made from the site and goal"} aria-invalid={nameBad} aria-describedby={`${ids.name}-help`} data-testid="slacker-name" value={name} onChange={(e) => setName(e.target.value)} />
          <p id={`${ids.name}-help`} className={nameBad ? "vs-health-err" : "vs-home-dim vs-slk-help"}>
            {nameBad ? "Letters, digits, _ and - only (at most 64)." : autoName && !name.trim() ? `Leave empty to use ${autoName}.` : "Letters, digits, _ and -."}
          </p>
        </div>
        <fieldset className="vs-slk-toggles">
          <legend className="vs-field-label">Options</legend>
          <label><input type="checkbox" checked={browser} data-testid="slacker-browser" onChange={(e) => { setBrowser(e.target.checked); if (!e.target.checked) setImportCookies(false); }} /> Browser</label>
          <label><input type="checkbox" checked={incognito} data-testid="slacker-incognito" onChange={(e) => setIncognito(e.target.checked)} /> Incognito</label>
          <label><input type="checkbox" checked={importCookies} disabled={!browser} data-testid="slacker-cookies" aria-describedby="slacker-cookies-note" onChange={(e) => setImportCookies(e.target.checked)} /> Import browser cookies</label>
        </fieldset>
        {/* Review m7: the honest scope of the flag (the CLI is passed --import-firefox-cookies all). Off by default. */}
        <p className="vs-home-dim" id="slacker-cookies-note" data-testid="slacker-cookies-note">Imports every cookie from your Firefox profile, for all sites, into this run.</p>
        <div className="vs-slk-row">
          <button type="submit" className="vs-btn" disabled={!canBuild} data-testid="slacker-build">{running ? "Running…" : "Build from site"}</button>
          {!ready && status && <span className="vs-home-dim">Set up the Site Decoder CLI in Settings first.</span>}
        </div>
        <details className="vs-slk-free" open={freeOpen} onToggle={(e) => setFreeOpen((e.target as HTMLDetailsElement).open)}>
          <summary data-testid="slacker-free-toggle">Free prompt</summary>
          <label htmlFor={ids.prompt} className="vs-field-label">Prompt (sent to the Site Decoder CLI as you type it)</label>
          <textarea id={ids.prompt} className="vs-input" rows={3} placeholder="Ask the Site Decoder CLI anything" data-testid="slacker-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <button type="button" className="vs-btn-ghost vs-btn" disabled={!ready || running || !prompt.trim()} data-testid="slacker-run-free" onClick={runFree}>Run prompt</button>
        </details>
      </form>

      {runMsg && (
        <p className="vs-health-err" role="alert" data-testid="slacker-run-msg">
          {runMsg.text} {runMsg.fix && <span className="vs-home-dim">{runMsg.fix}</span>}
        </p>
      )}

      {(running || startedAt !== null) && (
        <section className="vs-card vs-slk-card" aria-label="Progress" data-testid="slacker-pipeline">
          <div className="vs-slk-row">
            <h3>Progress</h3>
            <span className="vs-home-dim" data-testid="slacker-elapsed" aria-live="off">{elapsed}</span>
            <span className="vs-topbar-spacer" />
            {running ? (
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-abort" onClick={() => void abort()}>Abort</button>
            ) : (
              <span className="vs-home-dim" data-testid="slacker-end" role="status">{endText}</span>
            )}
          </div>
          <ol className="vs-slk-stages" aria-label="Stages (follows the headings the Site Decoder CLI prints)">
            {SLACKER_STAGES.map((s) => (
              <li key={s} className="vs-slk-stage" data-state={states[s]} data-testid={`slacker-stage-${s}`}>
                <span className="vs-slk-stage-dot" aria-hidden="true" />
                <span className="vs-slk-stage-name">{STAGE_LABEL[s]}</span>
                <span className="vs-slk-stage-hint">{STAGE_HINT[s]}</span>
                <span className="vs-sr-only">{states[s] === "done" ? "done" : states[s] === "active" ? "in progress" : "not started"}</span>
              </li>
            ))}
          </ol>
          <details className="vs-slk-log-box" open={logOpen} onToggle={(e) => setLogOpen((e.target as HTMLDetailsElement).open)}>
            <summary data-testid="slacker-log-toggle">Live log{runId ? ` (run ${runId})` : ""}</summary>
            <pre
              ref={logRef}
              className="vs-svc-log vs-slk-log mono"
              data-testid="slacker-log"
              tabIndex={0}
              onScroll={(e) => {
                const el = e.currentTarget;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              }}
            >
              {log.length === 0 ? "Waiting for output…" : log.map((c, i) => (c.s === "e" ? <span key={i} className="vs-slk-stderr">{c.t}</span> : <span key={i}>{c.t}</span>))}
            </pre>
          </details>
        </section>
      )}

      {analysis && <Results a={analysis} tab={tab} setTab={setTab} />}

      <section className="vs-card vs-slk-card" aria-label="Recipes" data-testid="slacker-recipes">
        <div className="vs-slk-row">
          <h3>Recipes</h3>
          <span className="vs-home-dim mono">{status?.recipesDir}</span>
        </div>
        {recipes.length === 0 ? (
          <p className="vs-home-dim">No recipes yet. Build one from a site above.</p>
        ) : (
          <ul className="vs-slk-list">
            {recipes.map((r) => (
              <li key={r.file} className="vs-slk-recipe" data-testid="slacker-recipe" data-name={r.name}>
                <div className="vs-slk-row">
                  <strong className="mono">{r.name}</strong>
                  <span className={r.exportable ? "vs-chip vs-chip-ok" : "vs-chip"}>{r.type}</span>
                  <span className="vs-home-dim">{r.steps} step(s){r.createdAt ? ` · ${r.createdAt.slice(0, 10)}` : ""}</span>
                  <span className="vs-topbar-spacer" />
                  <button type="button" className="vs-btn-ghost vs-btn" disabled={running} onClick={() => prefill(r)}>Run again</button>
                </div>
                {r.description && <p className="vs-home-dim">{r.description}</p>}
                {r.exportable && <ExportFlow recipe={r} />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="vs-card vs-slk-card" aria-label="History" data-testid="slacker-history">
        <h3>History</h3>
        {runs.length === 0 ? (
          <p className="vs-home-dim">No runs yet. Pick a recipe and click Run, or type a prompt above.</p>
        ) : (
          <ul className="vs-slk-list">
            {runs.slice(0, 10).map((r) => (
              <li key={r.id}>
                <button type="button" className="vs-slk-run" disabled={running} data-testid="slacker-history-run" onClick={() => void openRun(r)}>
                  <span className="vs-slk-run-site">{r.site ?? "Free prompt"}</span>
                  <span className="vs-slk-run-goal">{r.goal}</span>
                  <span className="vs-home-dim">
                    {new Date(r.startedAt).toLocaleString()} · {duration(r)} · {r.aborted ? "aborted" : r.exitCode === undefined ? "running" : `exit ${r.exitCode ?? "signal"}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </section>
  );
}
