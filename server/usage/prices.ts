/**
 * server/usage/prices.ts — the per-model price import converter (overhaul W1-A).
 *
 * PURE: it turns an uploaded price file into Vault Studio's `modelPrices`
 * shape (USD per 1,000,000 tokens per side) and writes nothing. It accepts
 *  - the Vault Studio shape:  {modelPrices: {<id>: {inputPerMTok, outputPerMTok}}}
 *    (a whole Vault Studio config.json works too; other keys are ignored);
 *  - the older dashboard shape: {usage: {prices: {<id>: {inputPer1M, outputPer1M,
 *    currency?, asOf?, source?}}}} (a whole dashboard config.json works too);
 *  - a bare prices map in either entry form: {<id>: {...}}.
 * `asOf` / `source` are display-only in the dashboard and are dropped here.
 *
 * Security decisions: the import is all-or-nothing (one bad entry refuses the
 * file, so a half-applied table can never under-count a blocking budget); a
 * negative, non-finite or non-number rate is refused; a currency other than
 * USD is refused (the budget counts USD); ids are bounded printable strings,
 * and prototype keys are refused. No model id or price is hardcoded.
 */
import { z } from "zod/v3";
import type { ModelPrice } from "../../shared/types.js";

export const PRICE_IMPORT_LIMITS = {
  /** Most models one import may carry. */
  maxModels: 2000,
  /** Longest model id accepted (Bedrock ARNs fit comfortably). */
  maxIdLength: 256,
} as const;

/** Which input shape a file was read as. */
export type PriceImportShape = "studio" | "dashboard" | "map";

export type PriceImportResult =
  | { ok: true; shape: PriceImportShape; prices: Record<string, ModelPrice> }
  | { ok: false; error: string };

const rate = z.number({ invalid_type_error: "must be a number" }).finite("must be a finite number").nonnegative("must not be negative");

const StudioEntrySchema = z.object({ inputPerMTok: rate, outputPerMTok: rate });
const DashboardEntrySchema = z.object({
  inputPer1M: rate,
  outputPer1M: rate,
  currency: z.string().optional(),
  asOf: z.string().optional(),
  source: z.string().optional(),
});

const ID_RE = /^[\x21-\x7e]+$/;
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One entry, in either form, to a ModelPrice; or the reason it is refused. */
function convertEntry(id: string, value: unknown): ModelPrice | string {
  const label = JSON.stringify(id.slice(0, 80));
  if (!isObject(value)) return `price for ${label} must be an object`;
  const dashboard = "inputPer1M" in value || "outputPer1M" in value;
  if (dashboard) {
    const p = DashboardEntrySchema.safeParse(value);
    if (!p.success) {
      const issue = p.error.issues[0];
      return `price for ${label}: ${issue?.path.join(".") || "entry"} ${issue?.message ?? "is invalid"}`;
    }
    if (p.data.currency !== undefined && p.data.currency.toUpperCase() !== "USD") return `price for ${label}: currency must be USD`;
    return { inputPerMTok: p.data.inputPer1M, outputPerMTok: p.data.outputPer1M };
  }
  const p = StudioEntrySchema.safeParse(value);
  if (!p.success) {
    const issue = p.error.issues[0];
    return `price for ${label}: ${issue?.path.join(".") || "entry"} ${issue?.message ?? "is invalid"}`;
  }
  return { inputPerMTok: p.data.inputPerMTok, outputPerMTok: p.data.outputPerMTok };
}

/** Find the prices map inside an uploaded body and say which shape it was. */
function locate(body: Record<string, unknown>): { shape: PriceImportShape; map: unknown } {
  if ("modelPrices" in body) return { shape: "studio", map: body.modelPrices };
  if ("usage" in body && isObject(body.usage) && "prices" in body.usage) return { shape: "dashboard", map: body.usage.prices };
  return { shape: "map", map: body };
}

/**
 * Convert an uploaded price file (already JSON-parsed) to `modelPrices`.
 * All-or-nothing: the first invalid entry refuses the whole import.
 */
export function convertPriceImport(body: unknown): PriceImportResult {
  if (!isObject(body)) return { ok: false, error: "expected a JSON object" };
  const { shape, map } = locate(body);
  if (!isObject(map)) return { ok: false, error: shape === "studio" ? "modelPrices must be an object" : "usage.prices must be an object" };
  const ids = Object.keys(map);
  if (ids.length === 0) return { ok: false, error: "the file holds no prices" };
  if (ids.length > PRICE_IMPORT_LIMITS.maxModels) return { ok: false, error: `too many prices (at most ${PRICE_IMPORT_LIMITS.maxModels})` };
  const prices: Record<string, ModelPrice> = {};
  for (const id of ids) {
    if (id.length > PRICE_IMPORT_LIMITS.maxIdLength || !ID_RE.test(id) || FORBIDDEN_IDS.has(id)) {
      return { ok: false, error: `invalid model id ${JSON.stringify(id.slice(0, 80))}` };
    }
    const converted = convertEntry(id, map[id]);
    if (typeof converted === "string") return { ok: false, error: converted };
    prices[id] = converted;
  }
  return { ok: true, shape, prices };
}

/**
 * The model ids seen in use that have no price, sorted and de-duplicated.
 * Build-engine pseudo-models (`engine:<id>`, priced by budget.engineRunUsd)
 * and blank ids are not models and are left out.
 */
export function unpricedModelIds(seen: Iterable<string>, prices: Record<string, ModelPrice>): string[] {
  const out = new Set<string>();
  for (const id of seen) {
    if (!id || id.startsWith("engine:")) continue;
    if (!Object.prototype.hasOwnProperty.call(prices, id)) out.add(id);
  }
  return [...out].sort((a, b) => a.localeCompare(b));
}
