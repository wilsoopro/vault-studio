/**
 * web/src/pages/Usage.tsx — the Usage / cost report overlay (item 8).
 *
 * Shows the token usage already persisted on assistant turns, aggregated by
 * session / agent / model / provider / day. A cost column appears ONLY when the
 * user has configured per-model prices in Settings (no price or model id is
 * hardcoded anywhere); otherwise the report is token counts only. Turns with no
 * usage record are surfaced as "unknown" — never folded in as zero-cost.
 *
 * Reachable from the top bar ("Usage") and the command palette. Follows the
 * Lessons overlay's structure + data-testids.
 *
 * Wave 5 (#17): the monthly budget card (off / warn / block) sits on top.
 * S1 onboarding: while the budget is off, the card offers "Set a monthly
 * budget" (dismissible; see lib/onboarding.ts).
 */
import { useEffect, useRef, useState } from "react";
import { useModalFocus } from "../lib/modalFocus";
import type { BudgetMode, BudgetStatus, UsageGroup, UsageReport } from "@shared/types";
import { useStore } from "../store";
import { LoadError } from "../components/LoadError";
import { api } from "../api/client";
import { budgetMeter } from "../lib/wave5";
import { showBudgetPrompt } from "../lib/onboarding";
import { BudgetPromptLink } from "../components/OnboardingPrompts";

type Dimension = "byDay" | "byModel" | "byAgent" | "byProvider" | "bySession";

const DIMENSIONS: { key: Dimension; label: string }[] = [
  { key: "byDay", label: "By day" },
  { key: "byModel", label: "By model" },
  { key: "byAgent", label: "By agent" },
  { key: "byProvider", label: "By provider" },
  { key: "bySession", label: "By session" },
];

const n = (v: number) => v.toLocaleString();
/** Cost shown to 4 dp; a partial (unpriceable) group is marked with a trailing +. */
function cost(group: { costUsd?: number; costPartial?: boolean }): string {
  if (group.costUsd === undefined) return "—";
  return `$${group.costUsd.toFixed(4)}${group.costPartial ? "+" : ""}`;
}

function Metric({ label, value, testid }: { label: string; value: string; testid?: string }) {
  return (
    <div {...(testid ? { "data-testid": testid } : {})}>
      <div style={{ fontSize: 11, color: "var(--text-faint)", textTransform: "uppercase", letterSpacing: 0.4 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600 }}>{value}</div>
    </div>
  );
}

function Totals({ report }: { report: UsageReport }) {
  const t = report.totals;
  return (
    <div className="vs-card" data-testid="usage-totals" style={{ padding: 12, marginBottom: 12 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 18 }}>
        <Metric label="Input tokens" value={n(t.inTokens)} />
        <Metric label="Output tokens" value={n(t.outTokens)} />
        <Metric label="Turns with usage" value={n(t.turnsWithUsage)} />
        <Metric label="Unknown (no usage)" value={n(t.turnsUnknown)} testid="usage-unknown" />
        {report.hasPrices && <Metric label="Est. cost" value={cost(t)} testid="usage-cost" />}
        {report.unpricedModels && report.unpricedModels.count > 0 && (
          <Metric label="Unpriced models" value={n(report.unpricedModels.count)} testid="usage-unpriced-models" />
        )}
      </div>
      {/* Overhaul W1-A: models in use with no price — their cost is not counted. */}
      {report.unpricedModels && report.unpricedModels.count > 0 && (
        <p className="vs-home-dim" data-testid="usage-unpriced-hint" style={{ margin: "8px 0 0" }} title={report.unpricedModels.ids.join("\n")}>
          {n(report.unpricedModels.count)} model(s) in use have no price, so their cost is not counted. Add prices in Settings.
        </p>
      )}
    </div>
  );
}

function BreakdownTable({ groups, hasPrices }: { groups: UsageGroup[]; hasPrices: boolean }) {
  if (groups.length === 0) {
    return <div style={{ color: "var(--text-faint)", padding: "8px 0" }}>No usage recorded yet.</div>;
  }
  return (
    <table className="vs-table" data-testid="usage-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
      <thead>
        <tr style={{ textAlign: "left", color: "var(--text-dim)" }}>
          <th style={{ padding: "4px 8px" }}>Group</th>
          <th style={{ padding: "4px 8px", textAlign: "right" }}>In</th>
          <th style={{ padding: "4px 8px", textAlign: "right" }}>Out</th>
          <th style={{ padding: "4px 8px", textAlign: "right" }}>Turns</th>
          <th style={{ padding: "4px 8px", textAlign: "right" }}>Unknown</th>
          {hasPrices && <th style={{ padding: "4px 8px", textAlign: "right" }}>Est. cost</th>}
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => (
          <tr key={g.key} data-testid={`usage-row-${g.key}`} style={{ borderTop: "1px solid var(--border)" }}>
            <td style={{ padding: "4px 8px" }} title={g.key}>{g.label ?? g.key}</td>
            <td style={{ padding: "4px 8px", textAlign: "right" }}>{n(g.inTokens)}</td>
            <td style={{ padding: "4px 8px", textAlign: "right" }}>{n(g.outTokens)}</td>
            <td style={{ padding: "4px 8px", textAlign: "right" }}>{n(g.turnsWithUsage)}</td>
            <td style={{ padding: "4px 8px", textAlign: "right", color: g.turnsUnknown > 0 ? "var(--text-dim)" : "var(--text-faint)" }}>
              {n(g.turnsUnknown)}
            </td>
            {hasPrices && <td style={{ padding: "4px 8px", textAlign: "right" }}>{cost(g)}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * Wave 5 (#17): the monthly budget. Warn shows the meter; block also refuses
 * every metered call once the month's spend reaches it (and, failing closed,
 * when the spend cannot be worked out or a model has no price).
 */
function BudgetCard() {
  const [st, setSt] = useState<BudgetStatus | undefined>();
  const [mode, setMode] = useState<BudgetMode>("off");
  const [monthly, setMonthly] = useState("");
  const [warnAt, setWarnAt] = useState("80");
  const [allowUnpriced, setAllowUnpriced] = useState(false);
  const [reserve, setReserve] = useState("0.05");
  const [msg, setMsg] = useState<string | undefined>();
  // S1 onboarding: "Set a monthly budget" (here or from the composer) lands on
  // this form: it scrolls in, picks Warn when the budget is off (Off disables
  // the amount), and focuses the amount once it is enabled.
  const usageFocus = useStore((s) => s.usageFocus);
  const clearOverlayFocus = useStore((s) => s.clearOverlayFocus);
  const promptDismissed = useStore((s) => s.budgetPromptDismissed);
  // vs-anim: the prompt steps aside while the setup wizard (and its Cost step) is open.
  const setupOpen = useStore((s) => s.setupOpen);
  const dismissBudgetPrompt = useStore((s) => s.dismissBudgetPrompt);
  const cardRef = useRef<HTMLElement>(null);
  const monthlyRef = useRef<HTMLInputElement>(null);
  const [focusMonthly, setFocusMonthly] = useState(false);
  const startBudget = (): void => {
    cardRef.current?.scrollIntoView?.({ block: "start" });
    setMode((m) => (m === "off" ? "warn" : m));
    setFocusMonthly(true);
  };
  useEffect(() => {
    if (usageFocus !== "budget" || !st) return;
    startBudget();
    clearOverlayFocus();
  }, [usageFocus, st, clearOverlayFocus]);
  useEffect(() => {
    if (!focusMonthly || mode === "off") return;
    monthlyRef.current?.focus();
    setFocusMonthly(false);
  }, [focusMonthly, mode]);

  const load = (b: BudgetStatus): void => {
    setSt(b);
    setMode(b.mode);
    setMonthly(b.monthlyUsd ? String(b.monthlyUsd) : "");
    setWarnAt(String(b.warnAtPct));
    setAllowUnpriced(b.allowUnpriced);
    if (b.reserveUsd !== undefined) setReserve(String(b.reserveUsd));
  };
  useEffect(() => {
    let live = true;
    api.getBudget().then((b) => live && load(b)).catch((e: unknown) => live && setMsg(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, []);

  async function save(): Promise<void> {
    try {
      load(await api.saveBudget({ mode, monthlyUsd: Number(monthly) || 0, warnAtPct: Math.round(Number(warnAt)) || 80, allowUnpriced, reserveUsd: Number(reserve) >= 0 ? Number(reserve) : 0.05 }));
      // S1 onboarding: a budget that is set needs no more prompting.
      if (mode !== "off") dismissBudgetPrompt();
      setMsg("Saved.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }

  const meter = st ? budgetMeter(st) : undefined;
  return (
    <section ref={cardRef} className="vs-card" aria-label="Monthly budget" data-testid="usage-budget" style={{ padding: 12, marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <strong>Monthly budget</strong>
        {st && <span className="vs-home-dim" style={{ margin: 0 }}>{st.month}</span>}
        {meter && <span data-testid="usage-budget-label" className={`vs-budget-label vs-budget-${meter.tone}`}>{meter.label}</span>}
        {showBudgetPrompt(st?.mode, promptDismissed, setupOpen) && <BudgetPromptLink testid="usage-budget-prompt" onOpen={startBudget} />}
      </div>
      {meter && st && st.mode !== "off" && (
        <div className="vs-budget-meter" role="meter" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter.widthPct} data-testid="usage-budget-meter" data-tone={meter.tone}>
          <span className={`vs-budget-${meter.tone}`} style={{ width: `${meter.widthPct}%` }} />
        </div>
      )}
      {st?.state === "over" && st.mode === "block" && (
        <div role="alert" className="vs-brief-warn" data-testid="usage-budget-blocked">The budget is spent: chat, automations, builds and other model calls are refused until you raise it or switch it to warn.</div>
      )}
      {st?.state === "over" && st.mode === "warn" && <div role="status" className="vs-brief-warn">Over budget. Warn mode never refuses a call.</div>}
      {st?.state === "unknown" && <div role="alert" className="vs-brief-warn">{st.error ?? "This month's spend could not be worked out."}{st.mode === "block" ? " Metered calls are refused until it can." : ""}</div>}
      {/* Wave 5 re-review (m-a): one click drops corrupt ledger lines; the server
          only does it with the signed checkpoint as the floor. */}
      {st?.repairable && (
        <button
          type="button"
          className="vs-btn"
          data-testid="usage-ledger-repair"
          onClick={() => {
            api.repairLedger().then((b) => { load(b); setMsg("The usage ledger was repaired."); }).catch((e: unknown) => setMsg(e instanceof Error ? e.message : String(e)));
          }}
        >
          Repair the usage ledger
        </button>
      )}
      {/* Wave 5 re-review (M2-bis): the ledger changed without the server; the spend is held. */}
      {st?.integrity && st.integrity.length > 0 && (
        <div role="alert" className="vs-brief-warn" data-testid="usage-integrity">
          {st.integrity.map((n) => <div key={n}>{n}</div>)}
        </div>
      )}
      {st?.tornLines ? <p className="vs-home-dim">{st.tornLines} half-written ledger line(s) were skipped.</p> : null}
      {st && st.unpricedTurns > 0 && <p className="vs-home-dim">{st.unpricedTurns} model call(s) this month used a model or engine with no price, so their cost is not counted.</p>}
      <div className="vs-budget-form">
        <div className="vs-seg" role="group" aria-label="Budget mode">
          {(["off", "warn", "block"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} data-testid={`usage-budget-mode-${m}`} onClick={() => setMode(m)}>
              {m === "off" ? "Off" : m === "warn" ? "Warn" : "Block"}
            </button>
          ))}
        </div>
        <label>
          $ a month <input ref={monthlyRef} className="vs-input" type="number" min={0} step="0.01" inputMode="decimal" data-testid="usage-budget-monthly" value={monthly} onChange={(e) => setMonthly(e.target.value)} disabled={mode === "off"} />
        </label>
        <label>
          warn at % <input className="vs-input" type="number" min={1} max={100} data-testid="usage-budget-warn" value={warnAt} onChange={(e) => setWarnAt(e.target.value)} disabled={mode === "off"} />
        </label>
        <label title="What each call that is still running holds against the budget, so parallel calls cannot all pass">
          $ held per running call <input className="vs-input" type="number" min={0} step="0.01" inputMode="decimal" data-testid="usage-budget-reserve" value={reserve} onChange={(e) => setReserve(e.target.value)} disabled={mode !== "block"} />
        </label>
        <label className="vs-mem-check">
          <input type="checkbox" checked={allowUnpriced} data-testid="usage-budget-unpriced" onChange={(e) => setAllowUnpriced(e.target.checked)} disabled={mode !== "block"} /> allow models with no price
        </label>
        <button type="button" className="vs-btn" data-testid="usage-budget-save" onClick={() => void save()}>Save budget</button>
      </div>
      {msg && <p role="status" className="vs-home-dim" data-testid="usage-budget-msg">{msg}</p>}
    </section>
  );
}

export function Usage() {
  const open = useStore((s) => s.usageOpen);
  const loadError = useStore((s) => s.overlayErrors.usage);
  const setUsage = useStore((s) => s.setUsage);
  const report = useStore((s) => s.usageReport);
  const setSettings = useStore((s) => s.setSettings);
  const [dim, setDim] = useState<Dimension>("byModel");

  const cardRef = useRef<HTMLDivElement>(null);
  useModalFocus(cardRef, open);
  if (!open) return null;

  return (
    <div className="vs-modal-backdrop" role="dialog" aria-modal="true" aria-label="Usage" data-testid="usage-page" onClick={() => setUsage(false)}>
      <div ref={cardRef} className="vs-card vs-scroll vs-modal-card" style={{ width: "min(820px, 94vw)", maxHeight: "90vh", padding: 20 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ margin: 0, flex: 1, fontSize: 18 }}>Usage</h2>
          <button type="button" className="vs-btn-ghost vs-btn" data-testid="usage-close" onClick={() => setUsage(false)}>Close</button>
        </div>

        <p style={{ fontSize: 13, color: "var(--text-dim)", marginTop: 0 }}>
          Token usage recorded on assistant turns, grouped per session, agent, model, provider and day (UTC).
          {report?.hasPrices ? (
            " Cost is estimated from the per-model prices you set in Settings."
          ) : report ? (
            <>
              {" "}No per-model prices are configured, so no cost is shown.{" "}
              <button type="button" className="vs-link" data-testid="usage-open-settings" onClick={() => { setUsage(false); setSettings(true); }}>
                Set prices in Settings
              </button>
              {" "}to see a cost estimate.
            </>
          ) : null}
        </p>

        <LoadError message={loadError} onRetry={() => setUsage(true)} />

        <BudgetCard />

        {!report && loadError ? null : !report ? (
          <div data-testid="usage-loading" style={{ color: "var(--text-faint)" }}>Loading…</div>
        ) : (
          <>
            <Totals report={report} />

            <div className="vs-seg" role="group" aria-label="Breakdown dimension" data-testid="usage-dim-picker" style={{ marginBottom: 10 }}>
              {DIMENSIONS.map((d) => (
                <button
                  key={d.key}
                  type="button"
                  aria-pressed={dim === d.key}
                  data-testid={`usage-dim-${d.key}`}
                  onClick={() => setDim(d.key)}
                >
                  {d.label}
                </button>
              ))}
            </div>

            <BreakdownTable groups={report[dim]} hasPrices={report.hasPrices} />
          </>
        )}
      </div>
    </div>
  );
}
