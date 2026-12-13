/**
 * web/src/pages/Slacker.tsx — the Slacker tab (edition 3, package A): type a
 * site and a goal; the user's own Site Decoder CLI (an external site
 * reverse-engineering tool) maps the screens, captures the real API calls,
 * proves them standalone, freezes a recipe and writes an impact summary.
 *
 * One column, top to bottom: header (status chip + what it does), input,
 * the Orient / Capture / Prove / Freeze strip with an elapsed timer and
 * Stop, the live log, the results tabs (Report / Screens / Data / Steps),
 * the saved steps (the program calls them recipes) and the run history.
 *
 * Every word on the page is for a reader who does not code: the four
 * stages read Look around / Record / Test / Save, and until setup is done
 * the page shows the same three questions as Settings with one button,
 * Finish setup (shared/slacker-setup.ts).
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
import { Check, Circle } from "@phosphor-icons/react";
import { deriveRecipeName, RECIPE_NAME_RE } from "@shared/slacker-names";
import { SETUP_QUESTIONS, rowsDone, setupRows, type SetupRow, type SetupRowId } from "@shared/slacker-setup";
import { SETTINGS_PATHS as SP } from "@shared/settings-paths";
import { api } from "../api/client";
import { SectionIntro } from "../components/SectionIntro";
import { useStore } from "../store";

// What the reader sees for each stage the program reports (orient, capture, prove, freeze).
const STAGE_LABEL: Record<SlackerStage, string> = { orient: "Look around", capture: "Record", prove: "Test", freeze: "Save" };
const STAGE_HINT: Record<SlackerStage, string> = {
  orient: "finds the screens it needs",
  capture: "records what the site sends",
  prove: "tries each one by itself",
  freeze: "saves the steps",
};
type StageState = "idle" | "active" | "done";
type ResultTab = "screens" | "apis" | "recipe" | "impact";
const TABS: { id: ResultTab; label: string }[] = [
  { id: "impact", label: "Report" },
  { id: "screens", label: "Screens" },
  { id: "apis", label: "Data" },
  { id: "recipe", label: "Steps" },
];
/** Where a result was read from, in the reader's words. */
const SOURCE_LABEL = { recipe: "the saved steps", log: "the log" } as const;
/** The two kinds of saved steps: one runs with no AI, the other asks an AI every time. */
export function stepsKind(type: string): string {
  return type === "programmatic" ? "Runs by itself" : type === "agentic" ? "Needs an AI each time" : type;
}
const stepCount = (n: number): string => (n === 1 ? "1 step" : `${n} steps`);
/** How a run ended, in one short line. */
export function endLine(code: number | null | undefined, aborted: boolean | undefined): string {
  if (aborted) return "Stopped.";
  return code === 0 ? "Finished." : "Stopped with a problem. Open Technical details.";
}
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

/** One word for how a past run went. */
export function runOutcome(r: Pick<SlackerRunSummary, "aborted" | "exitCode">): string {
  if (r.aborted) return "stopped";
  if (r.exitCode === undefined) return "running";
  return r.exitCode === 0 ? "finished" : "had a problem";
}

function duration(r: SlackerRunSummary): string {
  if (!r.endedAt) return "running";
  return elapsedText(Date.parse(r.endedAt) - Date.parse(r.startedAt));
}

function StatusChip({ status }: { status: SlackerStatus | null }) {
  if (!status) return <span className="vs-chip" data-testid="slacker-status">Checking…</span>;
  if (status.ready) return <span className="vs-chip vs-chip-ok" data-testid="slacker-status">Ready</span>;
  // The way to fix it is the checklist's one button, just below.
  return <span className="vs-chip vs-chip-warn" data-testid="slacker-status">Not set up yet</span>;
}

const ROW_ORDER: readonly SetupRowId[] = ["program", "ai", "check"];
const ROW_STATE_WORD = { todo: "to do", done: "done", problem: "needs fixing" } as const;

/** The three setup rows as the server sees them, for the page's checklist (the same rule Settings uses). */
export function pageSetupRows(status: SlackerStatus): Record<SetupRowId, SetupRow> {
  return setupRows({
    hasCommand: status.hasCommand ?? status.configured,
    installed: status.installed,
    hasModel: status.hasModel ?? status.configured,
    enabled: status.enabled,
    ready: status.ready,
  });
}

/** Until setup is finished: the same three questions as Settings, ticked off, and one button to answer them. */
export function SetupChecklist({ status, onSettings }: { status: SlackerStatus; onSettings: () => void }) {
  const rows = pageSetupRows(status);
  return (
    <div className="vs-slk-setup" data-testid="slacker-not-ready" role="region" aria-label="Finish setting up Site Decoder">
      <div className="vs-slk-row">
        <strong>Finish setting up Site Decoder</strong>
        <span className="vs-home-dim">{rowsDone(rows)} of {ROW_ORDER.length} done · about 2 minutes</span>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn" data-testid="slacker-setup-open" onClick={onSettings}>Finish setup</button>
      </div>
      <ol className="vs-slk-steps">
        {ROW_ORDER.map((id) => (
          <li key={id} data-testid={`slacker-setup-${id}`} data-state={rows[id].state} data-done={rows[id].state === "done"}>
            <span aria-hidden="true">{rows[id].state === "done" ? <Check weight="bold" /> : <Circle />}</span> {SETUP_QUESTIONS[id]}
            <span className="vs-sr-only"> ({ROW_STATE_WORD[rows[id].state]})</span>
            {rows[id].state === "problem" && <span> {rows[id].line}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Starter goals for a first run: they fill the "What do you want from it?" box only. */
const EXAMPLE_GOALS = [
  "read the table on this page and return it as rows",
  "use the search box and return what it finds",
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
        These steps need an AI each time, so they cannot become an app.
      </p>
    );
  }
  async function run(): Promise<void> {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.slackerExport([recipe.name]);
      setFiles(r.created.map((c) => ({ name: c.name })));
      setMsg({ ok: true, text: `Saved in ${r.dir}. Press Add to Apps to use it in chat.` });
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  async function add(name: string): Promise<void> {
    try {
      const r = await api.slackerAddToMcp(name);
      setFiles((fs) => fs.map((f) => (f.name === name ? { ...f, added: r.server.name } : f)));
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  }
  return (
    <div className="vs-slk-export" data-testid="slacker-export">
      <button type="button" className="vs-btn" disabled={busy} data-testid="slacker-export-btn" onClick={() => void run()}>
        {busy ? "Saving…" : "Save as an app"}
      </button>
      {msg && <p role="status" className={msg.ok ? "vs-home-dim" : "vs-health-err"}>{msg.text}</p>}
      {files.length > 0 && (
        <ul className="vs-slk-list">
          {files.map((f) => (
            <li key={f.name}>
              <span className="mono">{f.name}</span>{" "}
              {f.added ? (
                <span className="vs-chip" data-testid="slacker-added">Added to {SP.apps} as "{f.added}" (off until you turn it on)</span>
              ) : (
                <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-add-mcp" onClick={() => void add(f.name)}>Add to Apps</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One row of Saved steps: what it does as the title, the name the program gave it small and grey under that. */
export function SavedStepsItem({ recipe: r, running, onUseAgain }: { recipe: SlackerRecipeSummary; running: boolean; onUseAgain: () => void }) {
  return (
    <li className="vs-slk-recipe" data-testid="slacker-recipe" data-name={r.name}>
      <div className="vs-slk-row">
        <strong data-testid="slacker-recipe-title">{r.description || r.name}</strong>
        <span className={r.exportable ? "vs-chip vs-chip-ok" : "vs-chip"}>{stepsKind(r.type)}</span>
        <span className="vs-home-dim">{stepCount(r.steps)}{r.createdAt ? ` · ${r.createdAt.slice(0, 10)}` : ""}</span>
        <span className="vs-topbar-spacer" />
        <button type="button" className="vs-btn-ghost vs-btn" disabled={running} title="Fills the form above with this site and request" onClick={onUseAgain}>Use again</button>
      </div>
      {r.description && <p className="vs-home-dim vs-slk-recipe-name mono" data-testid="slacker-recipe-name">{r.name}</p>}
      {r.exportable && <ExportFlow recipe={r} />}
    </li>
  );
}

function Results({ a, tab, setTab }: { a: SlackerAnalysis; tab: ResultTab; setTab: (t: ResultTab) => void }) {
  const tabId = useId();
  return (
    <section className="vs-card vs-slk-card" aria-label="What it found" data-testid="slacker-results">
      <div className="vs-slk-row">
        <h3>What it found</h3>
        <span className="vs-home-dim">Worked out from the run's log and its saved steps.</span>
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
            <p className="vs-home-dim">This run listed no screens.</p>
          ) : (
            <ul className="vs-slk-list">
              {a.uiMap.map((s) => (
                <li key={s.label}>
                  {s.label} <span className="vs-chip">from {SOURCE_LABEL[s.source]}</span>
                </li>
              ))}
            </ul>
          ))}
        {tab === "apis" &&
          (a.apis.length === 0 ? (
            <p className="vs-home-dim">This run found no data the site sends.</p>
          ) : (
            <div className="vs-slk-table-wrap">
              <table className="vs-slk-table">
                <thead>
                  <tr><th scope="col">Kind</th><th scope="col">Web address</th><th scope="col">Found in</th></tr>
                </thead>
                <tbody>
                  {a.apis.map((x) => (
                    <tr key={`${x.method} ${x.url}`} data-testid="slacker-api-row">
                      <td className="mono">{x.method || "—"}</td>
                      <td className="mono vs-slk-url">{x.url}</td>
                      <td>{SOURCE_LABEL[x.source]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        {tab === "recipe" &&
          (!a.recipe ? (
            <p className="vs-home-dim">This run saved no steps.</p>
          ) : (
            <div>
              <p>
                <strong className="mono">{a.recipe.name}</strong> <span className="vs-chip" data-testid="slacker-recipe-type">{stepsKind(a.recipe.type)}</span>{" "}
                <span className="vs-home-dim">{stepCount(a.recipe.steps)}</span>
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
        {tab === "impact" && (a.impact ? <p className="vs-slk-impact" data-testid="slacker-impact">{a.impact}</p> : <p className="vs-home-dim" data-testid="slacker-impact">This run wrote no report.</p>)}
      </div>
    </section>
  );
}

export function Slacker() {
  const openSettingsAt = useStore((s) => s.openSettingsAt);
  const settingsOpen = useStore((s) => s.settingsOpen);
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
  // The program's raw output: closed until the reader asks for it.
  const [logOpen, setLogOpen] = useState(false);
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
          setEndText(endLine(r.run.exitCode, r.run.aborted));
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

  // Settings opens over this page, and setup is finished there: read the
  // status again when it closes, so the chip and the checklist are not stale.
  const wasSettingsOpen = useRef(settingsOpen);
  useEffect(() => {
    if (wasSettingsOpen.current && !settingsOpen) void refresh();
    wasSettingsOpen.current = settingsOpen;
  }, [settingsOpen, refresh]);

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
      setEndText(endLine(ev.code, ev.aborted));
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
      setRunMsg({ text: "The live view dropped. The run goes on, and this page is following it." });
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
      setEndText(endLine(run.exitCode, run.aborted));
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
        <StatusChip status={status} />
      </header>
      <SectionIntro view="slacker" />

      {/* What the page does is said once, by the intro above; this card shows only when there is something to do. */}
      {((status && !status.ready) || loadErr) && (
        <section className="vs-card vs-slk-card" aria-label="Setup" data-testid="slacker-header">
          {status && !status.ready && <SetupChecklist status={status} onSettings={() => openSettingsAt("slacker")} />}
          {loadErr && <p className="vs-health-err" role="alert">This page did not load. Refresh it to try again.</p>}
        </section>
      )}

      <form className="vs-card vs-slk-card vs-slk-form" aria-label="Decode a site" data-testid="slacker-form" onSubmit={build}>
        <div>
          <label htmlFor={ids.site} className="vs-field-label">Web address</label>
          <input id={ids.site} className="vs-input" inputMode="url" autoComplete="url" placeholder="https://example.com/reports" aria-describedby={`${ids.site}-help`} data-testid="slacker-site" value={site} onChange={(e) => setSite(e.target.value)} />
          <p id={`${ids.site}-help`} className="vs-home-dim vs-slk-help" data-help>The page to start from. Copy it from your browser.</p>
        </div>
        <div>
          <label htmlFor={ids.goal} className="vs-field-label">What do you want from it?</label>
          <textarea id={ids.goal} className="vs-input" rows={3} placeholder="e.g. read the capacity table for today" aria-describedby={`${ids.goal}-help`} data-testid="slacker-goal" value={goal} onChange={(e) => setGoal(e.target.value)} />
          <p id={`${ids.goal}-help`} className="vs-home-dim vs-slk-help" data-help>Say it in your own words. One thing works best.</p>
          {!goal.trim() && runs.length === 0 && (
            <div className="vs-slk-row" role="group" aria-label="Examples to try" data-testid="slacker-examples">
              <span className="vs-home-dim">Try:</span>
              {EXAMPLE_GOALS.map((g) => (
                <button key={g} type="button" className="vs-btn-ghost vs-btn" onClick={() => setGoal(g)}>{g}</button>
              ))}
            </div>
          )}
        </div>
        <div>
          <label htmlFor={ids.name} className="vs-field-label">Name for the saved steps (optional)</label>
          <input id={ids.name} className="vs-input mono" placeholder={autoName || "named for you"} aria-invalid={nameBad} aria-describedby={`${ids.name}-help`} data-testid="slacker-name" value={name} onChange={(e) => setName(e.target.value)} />
          <p id={`${ids.name}-help`} className={nameBad ? "vs-health-err" : "vs-home-dim vs-slk-help"}>
            {nameBad ? "Use letters, numbers, _ and - only, 64 at most." : autoName && !name.trim() ? `Leave empty to call it ${autoName}.` : "Leave empty and it is named for you."}
          </p>
        </div>
        <fieldset className="vs-slk-toggles">
          <legend className="vs-field-label">How it opens the site</legend>
          <div className="vs-slk-toggle">
            <label><input type="checkbox" checked={browser} data-testid="slacker-browser" aria-describedby="slacker-browser-note" onChange={(e) => { setBrowser(e.target.checked); if (!e.target.checked) setImportCookies(false); }} /> Open pages in a browser</label>
            <p className="vs-home-dim vs-slk-help" data-help id="slacker-browser-note" data-testid="slacker-browser-note">The browser stays hidden while it works.</p>
          </div>
          <div className="vs-slk-toggle">
            <label><input type="checkbox" checked={incognito} data-testid="slacker-incognito" aria-describedby="slacker-incognito-note" onChange={(e) => setIncognito(e.target.checked)} /> Private window</label>
            <p className="vs-home-dim vs-slk-help" data-help id="slacker-incognito-note" data-testid="slacker-incognito-note">Uses a fresh window with nothing saved in it.</p>
          </div>
          <div className="vs-slk-toggle">
            <label><input type="checkbox" checked={importCookies} disabled={!browser} data-testid="slacker-cookies" aria-describedby="slacker-cookies-note" onChange={(e) => setImportCookies(e.target.checked)} /> Use my Firefox sign-ins</label>
            {/* The honest scope of the option (the program is told to import every Firefox cookie). Off by default. */}
            <p className="vs-home-dim vs-slk-help" data-help id="slacker-cookies-note" data-testid="slacker-cookies-note">For pages behind a sign-in. Copies every site's sign-ins from Firefox.</p>
          </div>
        </fieldset>
        <div className="vs-slk-row">
          <button type="submit" className="vs-btn" disabled={!canBuild} data-testid="slacker-build">{running ? "Decoding…" : "Start decoding"}</button>
          {!ready && status && <span className="vs-home-dim">Finish setup first.</span>}
        </div>
        <details className="vs-slk-free" open={freeOpen} onToggle={(e) => setFreeOpen((e.target as HTMLDetailsElement).open)}>
          <summary data-testid="slacker-free-toggle">Ask it something else</summary>
          <label htmlFor={ids.prompt} className="vs-field-label">Your request</label>
          <textarea id={ids.prompt} className="vs-input" rows={3} placeholder="e.g. list the pages you can reach from example.com" aria-describedby={`${ids.prompt}-help`} data-testid="slacker-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
          <p id={`${ids.prompt}-help`} className="vs-home-dim vs-slk-help">Sent to the program exactly as you type it.</p>
          <button type="button" className="vs-btn-ghost vs-btn" disabled={!ready || running || !prompt.trim()} data-testid="slacker-run-free" onClick={runFree}>Send request</button>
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
              <button type="button" className="vs-btn-ghost vs-btn" data-testid="slacker-abort" onClick={() => void abort()}>Stop</button>
            ) : (
              <span className="vs-home-dim" data-testid="slacker-end" role="status">{endText}</span>
            )}
          </div>
          <ol className="vs-slk-stages" aria-label="Steps of this run">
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
            <summary data-testid="slacker-log-toggle">Technical details</summary>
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
              {log.length === 0 ? "Waiting for the program…" : log.map((c, i) => (c.s === "e" ? <span key={i} className="vs-slk-stderr">{c.t}</span> : <span key={i}>{c.t}</span>))}
            </pre>
          </details>
        </section>
      )}

      {analysis && <Results a={analysis} tab={tab} setTab={setTab} />}

      <section className="vs-card vs-slk-card" aria-label="Saved steps" data-testid="slacker-recipes">
        <h3>Saved steps</h3>
        {recipes.length === 0 ? (
          <p className="vs-home-dim">Nothing saved yet. Decode a site above.</p>
        ) : (
          <ul className="vs-slk-list">
            {recipes.map((r) => (
              <SavedStepsItem key={r.file} recipe={r} running={running} onUseAgain={() => prefill(r)} />
            ))}
          </ul>
        )}
        {status?.recipesDir && (
          <details className="vs-slk-where" data-testid="slacker-recipes-where">
            <summary>Where these are kept</summary>
            <p className="vs-home-dim">Kept in <span className="mono">{status.recipesDir}</span></p>
          </details>
        )}
      </section>

      <section className="vs-card vs-slk-card" aria-label="History" data-testid="slacker-history">
        <h3>History</h3>
        {runs.length === 0 ? (
          <p className="vs-home-dim">No runs yet. Type a web address above and press Start decoding.</p>
        ) : (
          <ul className="vs-slk-list">
            {runs.slice(0, 10).map((r) => (
              <li key={r.id}>
                <button type="button" className="vs-slk-run" disabled={running} data-testid="slacker-history-run" onClick={() => void openRun(r)}>
                  <span className="vs-slk-run-site">{r.site ?? "Your own request"}</span>
                  <span className="vs-slk-run-goal">{r.goal}</span>
                  <span className="vs-home-dim">
                    {new Date(r.startedAt).toLocaleString()} · {duration(r)} · {runOutcome(r)} · Open the report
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
