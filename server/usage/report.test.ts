/**
 * server/usage/report.test.ts — the usage/cost aggregator's math (item 8).
 *
 * The report is DERIVED on read from the usage records already persisted on
 * assistant turns (shared/types ProviderMessage.usage); nothing new is stored.
 * It groups token usage by session / agent / model / provider / day and, ONLY
 * when the user configured per-model prices, adds a cost estimate.
 *
 * The two headline ATs live here:
 *  - "report totals equal the sum of persisted usage records";
 *  - "turns without usage are counted as unknown, not zero-cost".
 */
import { describe, it, expect } from "vitest";
import { computeUsageReport } from "./report.js";
import { USAGE_UNKNOWN_KEY, type ModelPrice, type ProviderMessage, type SessionRecord } from "../../shared/types.js";

/** 2026-10-05T12:00:00Z and 2026-10-06T12:00:00Z — two distinct UTC days. */
const DAY_A = Date.UTC(2026, 9, 5, 12, 0, 0);
const DAY_B = Date.UTC(2026, 9, 6, 12, 0, 0);

function assistant(usage?: { in: number; out: number }): ProviderMessage {
  return { role: "assistant", content: "ok", ...(usage ? { usage } : {}) };
}

function session(
  meta: Partial<SessionRecord["meta"]> & { id: string },
  turns: { ts: number; message: ProviderMessage }[],
): SessionRecord {
  return {
    meta: {
      id: meta.id,
      title: meta.title ?? meta.id,
      createdAt: DAY_A,
      updatedAt: DAY_A,
      pinned: false,
      ...(meta.agent !== undefined ? { agent: meta.agent } : {}),
      ...(meta.provider !== undefined ? { provider: meta.provider } : {}),
      ...(meta.model !== undefined ? { model: meta.model } : {}),
    },
    turns,
  };
}

describe("computeUsageReport", () => {
  it("totals equal the sum of the persisted usage records (headline AT)", () => {
    const sessions: SessionRecord[] = [
      session({ id: "s1", agent: "coder", provider: "bedrock", model: "m1" }, [
        { ts: DAY_A, message: assistant({ in: 100, out: 10 }) },
        { ts: DAY_A, message: assistant({ in: 200, out: 20 }) },
        // A non-assistant turn and a user turn never carry usage; ignored.
        { ts: DAY_A, message: { role: "tool", content: "result", toolCallId: "t1" } },
      ]),
      session({ id: "s2", agent: "writer", provider: "anthropic", model: "m2" }, [
        { ts: DAY_B, message: assistant({ in: 5, out: 7 }) },
      ]),
    ];

    const report = computeUsageReport(sessions, {});

    // Hand-summed over every usage record: 100+200+5 = 305 in, 10+20+7 = 37 out.
    expect(report.totals.inTokens).toBe(305);
    expect(report.totals.outTokens).toBe(37);
    expect(report.totals.turnsWithUsage).toBe(3);

    // Each breakdown re-partitions the SAME records, so each sums to the totals.
    for (const groups of [report.bySession, report.byAgent, report.byModel, report.byProvider, report.byDay]) {
      expect(groups.reduce((n, g) => n + g.inTokens, 0)).toBe(305);
      expect(groups.reduce((n, g) => n + g.outTokens, 0)).toBe(37);
      expect(groups.reduce((n, g) => n + g.turnsWithUsage, 0)).toBe(3);
    }
  });

  it("counts turns without usage as unknown, not zero-cost (headline AT)", () => {
    const price: Record<string, ModelPrice> = { m1: { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 } };
    const sessions: SessionRecord[] = [
      session({ id: "s1", agent: "coder", provider: "bedrock", model: "m1" }, [
        { ts: DAY_A, message: assistant({ in: 100, out: 10 }) }, // priced
        { ts: DAY_A, message: assistant() }, //                     unknown usage
        { ts: DAY_A, message: assistant() }, //                     unknown usage
      ]),
    ];

    const report = computeUsageReport(sessions, price);

    expect(report.totals.turns).toBe(3);
    expect(report.totals.turnsWithUsage).toBe(1);
    expect(report.totals.turnsUnknown).toBe(2);
    // Price is 1 USD per token here, so cost = 100 + 10 = 110 from the ONE
    // priced turn. The two unknown turns add neither tokens nor zero cost — they
    // are flagged as partial, not folded in as free.
    expect(report.totals.costUsd).toBeCloseTo(110, 6);
    expect(report.totals.costPartial).toBe(true);
    // The unknown turns did not add tokens.
    expect(report.totals.inTokens).toBe(100);
    expect(report.totals.outTokens).toBe(10);
  });

  it("buckets an absent agent/model/provider under the unknown key", () => {
    const sessions: SessionRecord[] = [
      session({ id: "s1" }, [{ ts: DAY_A, message: assistant({ in: 3, out: 4 }) }]),
    ];
    const report = computeUsageReport(sessions, {});
    expect(report.byAgent).toHaveLength(1);
    expect(report.byAgent[0]!.key).toBe(USAGE_UNKNOWN_KEY);
    expect(report.byModel[0]!.key).toBe(USAGE_UNKNOWN_KEY);
    expect(report.byProvider[0]!.key).toBe(USAGE_UNKNOWN_KEY);
    expect(report.byAgent[0]!.inTokens).toBe(3);
  });

  it("buckets by UTC day from the turn timestamp", () => {
    const sessions: SessionRecord[] = [
      session({ id: "s1", model: "m1" }, [
        { ts: DAY_A, message: assistant({ in: 1, out: 1 }) },
        { ts: DAY_B, message: assistant({ in: 2, out: 2 }) },
      ]),
    ];
    const report = computeUsageReport(sessions, {});
    const days = report.byDay.map((g) => g.key).sort();
    expect(days).toEqual(["2026-10-05", "2026-10-06"]);
  });

  it("carries the session title as the bySession label", () => {
    const sessions: SessionRecord[] = [
      session({ id: "s1", title: "My chat", model: "m1" }, [
        { ts: DAY_A, message: assistant({ in: 1, out: 1 }) },
      ]),
    ];
    const report = computeUsageReport(sessions, {});
    expect(report.bySession[0]!.key).toBe("s1");
    expect(report.bySession[0]!.label).toBe("My chat");
  });

  it("adds no cost at all when no price is configured", () => {
    const sessions: SessionRecord[] = [
      session({ id: "s1", model: "m1" }, [{ ts: DAY_A, message: assistant({ in: 100, out: 10 }) }]),
    ];
    const report = computeUsageReport(sessions, {});
    expect(report.hasPrices).toBe(false);
    expect(report.totals.costUsd).toBeUndefined();
    expect(report.byModel[0]!.costUsd).toBeUndefined();
    expect(report.totals.costPartial).toBeUndefined();
  });

  it("prices per model and flags a group as partial when a model is unpriced", () => {
    // Price m1 at 2/Mtok in, 3/Mtok out; leave m2 unpriced.
    const prices: Record<string, ModelPrice> = { m1: { inputPerMTok: 2, outputPerMTok: 3 } };
    const sessions: SessionRecord[] = [
      session({ id: "s1", provider: "p", model: "m1" }, [
        { ts: DAY_A, message: assistant({ in: 1_000_000, out: 1_000_000 }) },
      ]),
      session({ id: "s2", provider: "p", model: "m2" }, [
        { ts: DAY_A, message: assistant({ in: 1_000_000, out: 1_000_000 }) },
      ]),
    ];
    const report = computeUsageReport(sessions, prices);
    expect(report.hasPrices).toBe(true);

    const m1 = report.byModel.find((g) => g.key === "m1")!;
    const m2 = report.byModel.find((g) => g.key === "m2")!;
    // m1: 1e6 * 2/1e6 + 1e6 * 3/1e6 = 5 USD; fully priced.
    expect(m1.costUsd).toBeCloseTo(5, 6);
    expect(m1.costPartial).toBeUndefined();
    // m2 has usage but no price -> no cost, flagged partial.
    expect(m2.costUsd).toBe(0);
    expect(m2.costPartial).toBe(true);

    // The provider "p" group mixes a priced and an unpriced model -> partial.
    const p = report.byProvider.find((g) => g.key === "p")!;
    expect(p.costUsd).toBeCloseTo(5, 6);
    expect(p.costPartial).toBe(true);
  });

  it("returns empty breakdowns and zero totals with no sessions", () => {
    const report = computeUsageReport([], {});
    expect(report.totals).toMatchObject({ inTokens: 0, outTokens: 0, turns: 0, turnsWithUsage: 0, turnsUnknown: 0 });
    expect(report.bySession).toEqual([]);
    expect(report.byDay).toEqual([]);
  });
});
