/**
 * server/usage/report.ts — the usage/cost aggregator (item 8).
 *
 * PURE and deterministic: given the sessions already on disk (their meta + the
 * usage records persisted on assistant turns) and the user's optional per-model
 * prices, it produces the Usage report. It writes nothing and reads no clock —
 * the only time it uses is each turn's own persisted timestamp (for the per-day
 * bucket, in UTC).
 *
 * Design notes that the tests pin:
 *  - A "usage record" is an assistant turn carrying `message.usage`. The report
 *    totals are exactly the SUM of those records, so a breakdown can never show
 *    more (or fewer) tokens than were persisted.
 *  - An assistant turn WITHOUT a usage record is counted as `turnsUnknown`, never
 *    as a zero-token / zero-cost turn, so it cannot silently deflate a cost.
 *  - Cost is added ONLY when the user configured a price for the model (no model
 *    id or price is hardcoded anywhere). A group whose turns are not all priceable
 *    is flagged `costPartial` so the UI can show the cost as a lower bound.
 */
import {
  USAGE_UNKNOWN_KEY,
  type ModelPrice,
  type SessionRecord,
  type UsageGroup,
  type UsageReport,
  type UsageTotals,
} from "../../shared/types.js";

/** Mutable accumulator for one grouping key, finalised into a UsageGroup. */
interface Acc {
  key: string;
  label?: string;
  inTokens: number;
  outTokens: number;
  turns: number;
  turnsWithUsage: number;
  turnsUnknown: number;
  /** Cost accrued from the turns that COULD be priced. */
  cost: number;
  /** A usage-bearing turn whose model had no configured price was seen. */
  sawUnpriced: boolean;
}

/** One assistant turn's contribution, pre-classified against the price table. */
interface Contribution {
  in: number;
  out: number;
  hasUsage: boolean;
  /** Cost if the model was priced, else undefined. */
  cost?: number;
  /** True when the turn has usage but its model has no configured price. */
  unpriced: boolean;
}

function newAcc(key: string, label?: string): Acc {
  return {
    key,
    ...(label !== undefined ? { label } : {}),
    inTokens: 0,
    outTokens: 0,
    turns: 0,
    turnsWithUsage: 0,
    turnsUnknown: 0,
    cost: 0,
    sawUnpriced: false,
  };
}

function add(acc: Acc, c: Contribution): void {
  acc.turns += 1;
  if (c.hasUsage) {
    acc.turnsWithUsage += 1;
    acc.inTokens += c.in;
    acc.outTokens += c.out;
    if (c.cost !== undefined) acc.cost += c.cost;
    if (c.unpriced) acc.sawUnpriced = true;
  } else {
    acc.turnsUnknown += 1;
  }
}

/** Finalise the token/cost fields common to totals and a group. */
function finalizeTotals(acc: Acc, hasPrices: boolean): UsageTotals {
  const totals: UsageTotals = {
    inTokens: acc.inTokens,
    outTokens: acc.outTokens,
    turns: acc.turns,
    turnsWithUsage: acc.turnsWithUsage,
    turnsUnknown: acc.turnsUnknown,
  };
  if (hasPrices) {
    totals.costUsd = acc.cost;
    // The cost is a lower bound when any turn in the group could not be priced:
    // either it had no usage record, or its model had no configured price.
    if (acc.turnsUnknown > 0 || acc.sawUnpriced) totals.costPartial = true;
  }
  return totals;
}

/** Finalise an accumulator into a UsageGroup (totals + key/label). */
function finalize(acc: Acc, hasPrices: boolean): UsageGroup {
  return {
    key: acc.key,
    ...(acc.label !== undefined ? { label: acc.label } : {}),
    ...finalizeTotals(acc, hasPrices),
  };
}

/** Finalise a key->acc map into a stable, key-sorted array of groups. */
function finalizeMap(map: Map<string, Acc>, hasPrices: boolean): UsageGroup[] {
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key)).map((acc) => finalize(acc, hasPrices));
}

/** Get-or-create an accumulator for a key. */
function bucket(map: Map<string, Acc>, key: string, label?: string): Acc {
  let acc = map.get(key);
  if (!acc) {
    acc = newAcc(key, label);
    map.set(key, acc);
  }
  return acc;
}

/** The UTC calendar day (YYYY-MM-DD) a timestamp falls on. */
function utcDay(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Build the usage/cost report from the persisted sessions and the optional
 * per-model price table. With an empty price table the report carries token
 * counts only (no cost anywhere).
 */
export function computeUsageReport(
  sessions: SessionRecord[],
  prices: Record<string, ModelPrice>,
): UsageReport {
  const hasPrices = Object.keys(prices).length > 0;

  const bySession = new Map<string, Acc>();
  const byAgent = new Map<string, Acc>();
  const byModel = new Map<string, Acc>();
  const byProvider = new Map<string, Acc>();
  const byDay = new Map<string, Acc>();
  const totals = newAcc("(all)");

  for (const { meta, turns } of sessions) {
    const agent = meta.agent ?? USAGE_UNKNOWN_KEY;
    const provider = meta.provider ?? USAGE_UNKNOWN_KEY;
    const model = meta.model ?? USAGE_UNKNOWN_KEY;
    const price = meta.model !== undefined ? prices[meta.model] : undefined;

    for (const turn of turns) {
      // Usage is only ever recorded on assistant turns; ignore the rest so a
      // tool/user/system turn never inflates the turn population.
      if (turn.message.role !== "assistant") continue;

      const usage = turn.message.usage;
      const contribution: Contribution = usage
        ? {
            in: usage.in,
            out: usage.out,
            hasUsage: true,
            unpriced: price === undefined,
            ...(price !== undefined
              ? { cost: (usage.in * price.inputPerMTok + usage.out * price.outputPerMTok) / 1_000_000 }
              : {}),
          }
        : { in: 0, out: 0, hasUsage: false, unpriced: false };

      add(totals, contribution);
      add(bucket(bySession, meta.id, meta.title), contribution);
      add(bucket(byAgent, agent), contribution);
      add(bucket(byModel, model), contribution);
      add(bucket(byProvider, provider), contribution);
      add(bucket(byDay, utcDay(turn.ts)), contribution);
    }
  }

  const totalsOut: UsageTotals = finalizeTotals(totals, hasPrices);

  return {
    totals: totalsOut,
    bySession: finalizeMap(bySession, hasPrices),
    byAgent: finalizeMap(byAgent, hasPrices),
    byModel: finalizeMap(byModel, hasPrices),
    byProvider: finalizeMap(byProvider, hasPrices),
    byDay: finalizeMap(byDay, hasPrices),
    hasPrices,
  };
}
