/**
 * server/usage/budget.ts — the monthly usage budget (wave 5, #17): warn,
 * then block.
 *
 *   GET  /api/usage/budget   {budget: BudgetStatus}
 *   POST /api/usage/budget   {mode, monthlyUsd, warnAtPct?, allowUnpriced?, reserveUsd?, engineRunUsd?}
 *                            (persisted as config.budget)
 *
 * Wave 5 review (M2): the month's spend is the sum of the usage LEDGER
 * (<home>/usage-ledger.jsonl, server/usage/ledger.ts), which every model
 * call appends to through the one metering decorator on makeProvider() —
 * chat, automations, the Morning brief triage, meeting briefs, the
 * optimiser, the Pipeline pick, subagents and the Strands build engine —
 * plus a flat per-run charge for engines that report no usage. Session
 * turns are no longer read, so nothing is counted twice.
 *
 * `gate()` is called BEFORE every metered call (and, through the decorator,
 * before every model round). Security decision: in `block` mode it FAILS
 * CLOSED —
 *  - the month's spend has reached the budget: refused;
 *  - the spend plus what the calls IN FLIGHT have reserved reaches it
 *    (review m1): refused, so parallel calls cannot each pass;
 *  - the spend could not be worked out (an unreadable or corrupt ledger, or
 *    one past its size cap): refused, because "unknown" must not read as
 *    "under budget";
 *  - the call's model has no price, or a build engine reports no usage and
 *    has no `engineRunUsd`: refused unless the user ticked allowUnpriced.
 * `warn` never refuses; `off` does nothing. Every refusal message starts
 * with `budget_blocked:` so a run record, an HTTP body and a log line all
 * say the same thing.
 *
 * Logging: the decision and the amounts only, never prompts.
 */
import type { Router } from "express";
import { BudgetConfigSchema, type BudgetConfig, type BudgetStatus, type Config } from "../../shared/types.js";
import { localMonth, zoneOf } from "../zone.js";
import { RepairRefusedError, type UsageLedger } from "./ledger.js";

/** The prefix of every refusal (run errors, HTTP `error`, logs). */
export const BUDGET_BLOCKED = "budget_blocked";

/** Thrown where a metered path reports by exception (builds). HTTP 402 Payment Required. */
export class BudgetBlockedError extends Error {
  readonly status = 402;
}

/** What a metered call is, for the message and the log. */
export type MeteredCall = "chat" | "automation" | "build" | "optimizer" | "pipeline-pick" | "meeting-brief" | "brief-triage" | "subagent" | "cli-run" | "digest" | "jarvis-assist" | "capture-explain";

export type GateResult = { blocked: false } | { blocked: true; message: string };

export interface CreateBudgetDeps {
  config: Config;
  /** Review M2: the usage ledger every metered call appends to. */
  ledger: UsageLedger;
  now?: () => Date;
  log?: (msg: string) => void;
}

const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;
const usd = (n: number): string => `$${n.toFixed(2)}`;

export function createBudget(deps: CreateBudgetDeps) {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((m: string) => console.warn(m));
  // Review m1: what the metered calls running now hold against the budget.
  let inFlight = 0;
  let reserved = 0;

  /**
   * This month's spend from the ledger, or an error when it cannot be worked
   * out. Re-review M2-bis: monthTotals() never answers less than the
   * ledger's monotonic floor or its signed checkpoint.
   */
  function spend(month: string, tz: string): { spentUsd: number; unpricedTurns: number } | { error: string } {
    try {
      const t = deps.ledger.monthTotals(month, tz);
      return { spentUsd: t.spentUsd, unpricedTurns: t.unpriced };
    } catch (err) {
      return { error: (err as Error).message };
    }
  }

  /** Hold `amount` USD against the budget while a call runs (review m1). Release once. */
  function reserve(amount: number): () => void {
    const held = Math.max(0, Number.isFinite(amount) ? amount : 0);
    inFlight++;
    reserved += held;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      inFlight--;
      reserved = Math.max(0, reserved - held);
    };
  }

  function status(): BudgetStatus {
    const b = deps.config.budget;
    const tz = zoneOf(deps.config.timezone);
    const month = localMonth(now().getTime(), tz);
    const base = { mode: b.mode, month, monthlyUsd: b.monthlyUsd, warnAtPct: b.warnAtPct, allowUnpriced: b.allowUnpriced, inFlight, reservedUsd: round4(reserved), reserveUsd: b.reserveUsd };
    // Re-review M2-bis / m-a: what the Usage card needs to warn and offer a repair.
    const health = () => {
      const integrity = deps.ledger.integrity();
      const repairable = deps.ledger.repairable();
      return { ...(integrity.length ? { integrity } : {}), ...(deps.ledger.tornLines ? { tornLines: deps.ledger.tornLines } : {}), ...(repairable ? { repairable } : {}) };
    };
    if (b.mode === "off") return { ...base, state: "off", spentUsd: 0, pct: 0, unpricedTurns: 0 };
    const s = spend(month, tz);
    if ("error" in s) return { ...base, state: "unknown", spentUsd: 0, pct: 0, unpricedTurns: 0, error: s.error, ...health() };
    const pct = b.monthlyUsd > 0 ? (s.spentUsd / b.monthlyUsd) * 100 : 0;
    const state = pct >= 100 ? "over" : pct >= b.warnAtPct ? "warn" : "ok";
    return { ...base, state, spentUsd: round4(s.spentUsd), pct: Math.round(pct * 10) / 10, unpricedTurns: s.unpricedTurns, ...health() };
  }

  /**
   * Decide one metered call. `model` is the model it will use; `engine` a
   * build engine that reports no usage (an agent CLI), priced only by
   * config.budget.engineRunUsd. With neither, only the spend is checked.
   */
  function gate(call: { what: MeteredCall | string; model?: string; engine?: string }): GateResult {
    const b = deps.config.budget;
    if (b.mode !== "block") return { blocked: false };
    const st = status();
    let message: string | undefined;
    if (st.state === "unknown") {
      message = `${BUDGET_BLOCKED}: the usage budget is set to block, and the server could not work out this month's spend (${st.error ?? "unknown error"}), so nothing metered runs. Fix the usage ledger, or switch the budget to warn in Usage → Monthly budget.`;
    } else if (st.state === "over") {
      message = `${BUDGET_BLOCKED}: this month's spend (${usd(st.spentUsd)}) has reached the monthly budget (${usd(b.monthlyUsd)}). Raise the budget, or switch it to warn, in Usage → Monthly budget.`;
    } else if (inFlight > 0 && st.spentUsd + reserved >= b.monthlyUsd) {
      // Review m1: the calls already running could take the month to the budget.
      message = `${BUDGET_BLOCKED}: ${inFlight} metered call(s) are in flight; with the ${usd(b.reserveUsd)} each one holds, this month's spend (${usd(st.spentUsd)}) could reach the monthly budget (${usd(b.monthlyUsd)}). Try again when they finish.`;
    } else if (call.model !== undefined && !deps.config.modelPrices[call.model] && !b.allowUnpriced) {
      message = `${BUDGET_BLOCKED}: the model "${call.model.slice(0, 120)}" has no price in Settings, so the budget cannot count what it costs. Add its price, or allow unpriced models in Usage → Monthly budget.`;
    } else if (call.engine !== undefined && b.engineRunUsd[call.engine] === undefined && !b.allowUnpriced) {
      message = `${BUDGET_BLOCKED}: the build engine "${call.engine.slice(0, 64)}" reports no token usage, so the budget cannot count what it costs. Set budget.engineRunUsd["${call.engine.slice(0, 64)}"] to a per-run cost, or allow unpriced models in Usage → Monthly budget.`;
    }
    if (!message) return { blocked: false };
    log(`[budget] refused a ${call.what} call (${st.state}, ${usd(st.spentUsd)} of ${usd(b.monthlyUsd)}, ${inFlight} in flight)`);
    return { blocked: true, message };
  }

  /** gate(), throwing BudgetBlockedError when refused (for paths that report by exception). */
  function assert(call: { what: MeteredCall; model?: string; engine?: string }): void {
    const g = gate(call);
    if (g.blocked) throw new BudgetBlockedError(g.message);
  }

  function registerApiRoutes(api: Router, opts: { persist: (budget: BudgetConfig) => void }): void {
    api.get("/usage/budget", (_req, res) => res.json({ budget: status() }));
    // Re-review m-a: drop the ledger's corrupt lines, only with the signed
    // checkpoint as the floor (409 otherwise), so a repair never lowers spend.
    api.post("/usage/ledger/repair", (_req, res) => {
      try {
        const r = deps.ledger.repair();
        log(`[budget] the usage ledger was repaired (${r.dropped} corrupt line(s) dropped)`);
        res.json({ dropped: r.dropped, budget: status() });
      } catch (err) {
        if (err instanceof RepairRefusedError) return void res.status(409).json({ error: err.message });
        log(`[budget] the usage ledger repair failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
        res.status(500).json({ error: "the usage ledger could not be repaired" });
      }
    });
    api.post("/usage/budget", (req, res) => {
      const body: unknown = req.body ?? {};
      if (typeof body !== "object" || body === null || Array.isArray(body)) return void res.status(400).json({ error: "expected a JSON object" });
      // Review M2/m1: a field the request leaves out keeps its current value
      // (the Usage card does not send engineRunUsd), so a save never clears it.
      const p = BudgetConfigSchema.safeParse({ ...deps.config.budget, ...body });
      if (!p.success) return void res.status(400).json({ error: p.error.issues[0]?.message ?? "invalid budget" });
      try {
        opts.persist(p.data);
      } catch (err) {
        return void res.status(500).json({ error: `could not save the budget: ${(err as Error).message}` });
      }
      deps.config.budget = p.data;
      log(`[budget] set to ${p.data.mode}${p.data.mode === "off" ? "" : ` at ${usd(p.data.monthlyUsd)} a month`}`);
      res.json({ budget: status() });
    });
  }

  return { status, gate, assert, reserve, registerApiRoutes };
}

export type Budget = ReturnType<typeof createBudget>;

/** The JSON body of a 402 refusal. */
export function budgetBody(message: string): { error: string; message: string } {
  return { error: BUDGET_BLOCKED, message: message.startsWith(`${BUDGET_BLOCKED}: `) ? message.slice(BUDGET_BLOCKED.length + 2) : message };
}
