/**
 * server/usage/prices.test.ts — the price import converter (overhaul W1-A).
 *
 * Pins both input shapes (Vault Studio `modelPrices`, the older dashboard
 * `usage.prices`) plus the bare map, the unit mapping (per-1M = per-MTok),
 * that display-only fields are dropped, and that a negative, non-number or
 * non-USD rate refuses the WHOLE file. Model ids here are made-up fixtures.
 */
import { describe, it, expect } from "vitest";
import { PRICE_IMPORT_LIMITS, convertPriceImport, unpricedModelIds } from "./prices.js";

describe("convertPriceImport", () => {
  it("reads the Vault Studio shape (a whole config.json works too)", () => {
    const r = convertPriceImport({ providers: { mock: { type: "mock" } }, modelPrices: { "vendor.model-a": { inputPerMTok: 3, outputPerMTok: 15 } } });
    expect(r).toEqual({ ok: true, shape: "studio", prices: { "vendor.model-a": { inputPerMTok: 3, outputPerMTok: 15 } } });
  });

  it("reads the dashboard usage.prices shape, mapping per-1M to per-MTok and dropping display fields", () => {
    const r = convertPriceImport({
      usage: {
        prices: {
          "us.vendor.model-b:0": { inputPer1M: 0.33, outputPer1M: 2.75, currency: "USD", asOf: "2026-10-03", source: "price list" },
          "vendor.model-c": { inputPer1M: 0, outputPer1M: 0 },
        },
        budget: { monthlyUsd: 100, warnAtPct: 80, mode: "block" },
      },
    });
    expect(r).toEqual({
      ok: true,
      shape: "dashboard",
      prices: { "us.vendor.model-b:0": { inputPerMTok: 0.33, outputPerMTok: 2.75 }, "vendor.model-c": { inputPerMTok: 0, outputPerMTok: 0 } },
    });
  });

  it("reads a bare prices map in either entry form", () => {
    const r = convertPriceImport({ "m-one": { inputPer1M: 1, outputPer1M: 2 }, "m-two": { inputPerMTok: 4, outputPerMTok: 8 } });
    expect(r).toEqual({ ok: true, shape: "map", prices: { "m-one": { inputPerMTok: 1, outputPerMTok: 2 }, "m-two": { inputPerMTok: 4, outputPerMTok: 8 } } });
  });

  it("refuses a negative rate, naming the model, and imports nothing", () => {
    const r = convertPriceImport({ usage: { prices: { good: { inputPer1M: 1, outputPer1M: 1 }, bad: { inputPer1M: -1, outputPer1M: 1 } } } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/"bad".*inputPer1M.*negative/);
  });

  it("refuses a non-number rate (string, null, missing) in either shape", () => {
    for (const body of [
      { modelPrices: { m: { inputPerMTok: "3", outputPerMTok: 1 } } },
      { modelPrices: { m: { inputPerMTok: 1 } } },
      { usage: { prices: { m: { inputPer1M: 1, outputPer1M: null } } } },
      { usage: { prices: { m: 5 } } },
    ]) {
      const r = convertPriceImport(body);
      expect(r.ok, JSON.stringify(body)).toBe(false);
    }
  });

  it("refuses a non-USD currency, bad ids, empty and oversized files, and non-objects", () => {
    expect(convertPriceImport({ usage: { prices: { m: { inputPer1M: 1, outputPer1M: 1, currency: "EUR" } } } })).toEqual({ ok: false, error: 'price for "m": currency must be USD' });
    expect(convertPriceImport({ modelPrices: { "has space": { inputPerMTok: 1, outputPerMTok: 1 } } }).ok).toBe(false);
    expect(convertPriceImport(JSON.parse('{"modelPrices":{"__proto__":{"inputPerMTok":1,"outputPerMTok":1}}}')).ok).toBe(false);
    expect(convertPriceImport({ modelPrices: { ["x".repeat(PRICE_IMPORT_LIMITS.maxIdLength + 1)]: { inputPerMTok: 1, outputPerMTok: 1 } } }).ok).toBe(false);
    expect(convertPriceImport({ modelPrices: {} })).toEqual({ ok: false, error: "the file holds no prices" });
    expect(convertPriceImport({ modelPrices: [] }).ok).toBe(false);
    const many: Record<string, unknown> = {};
    for (let i = 0; i <= PRICE_IMPORT_LIMITS.maxModels; i++) many[`m${i}`] = { inputPerMTok: 1, outputPerMTok: 1 };
    expect(convertPriceImport(many).ok).toBe(false);
    expect(convertPriceImport([]).ok).toBe(false);
    expect(convertPriceImport("x").ok).toBe(false);
    expect(convertPriceImport(null).ok).toBe(false);
  });
});

describe("unpricedModelIds", () => {
  it("lists seen models with no price, sorted and de-duplicated, skipping engine pseudo-models", () => {
    const prices = { priced: { inputPerMTok: 1, outputPerMTok: 1 } };
    expect(unpricedModelIds(["zeta", "priced", "alpha", "zeta", "engine:claude-code", ""], prices)).toEqual(["alpha", "zeta"]);
    expect(unpricedModelIds(["constructor"], prices)).toEqual(["constructor"]);
  });
});
