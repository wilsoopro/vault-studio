/**
 * server/usage/api.ts — wire the Usage report into the Express app (item 8).
 *
 * createUsage() exposes registerApiRoutes(api), which mounts GET /api/usage on
 * the token-gated /api router (same auth as the rest of the API). The route
 * reads the already-persisted sessions and aggregates their assistant-turn usage
 * records with computeUsageReport — nothing new is written. Per-model prices are
 * read fresh on each request via the injected getter, so a price edited in
 * Settings (applied in place without a restart) is reflected immediately.
 *
 * Overhaul W1-A:
 *   GET  /api/usage                {report} — the report also carries
 *        `unpricedModels` {count, ids (first 20)}: models seen in the sessions
 *        or the usage ledger that have no price.
 *   POST /api/usage/prices/import  a price file in the Vault Studio
 *        `modelPrices` shape, the dashboard `usage.prices` shape or a bare
 *        map (server/usage/prices.ts); merged over config.modelPrices (an
 *        imported id replaces the saved one) and persisted. Answers
 *        {imported, total, shape, prices} (prices = the imported entries).
 *
 * S1 onboarding:
 *   GET  /api/usage/prices/bundled  the bundled public price file
 *        (docs/prices/bedrock-public.json) as stored: {asOf, source,
 *        modelPrices}. Read-only; the client posts it to the import route,
 *        so the same all-or-nothing validation applies. 404 when the file
 *        is missing, 500 when it does not pass the import converter.
 */
import { type Router } from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ModelPrice, type SessionRecord, type UsageLedgerEntry } from "../../shared/types.js";
import { computeUsageReport } from "./report.js";
import { convertPriceImport, unpricedModelIds } from "./prices.js";

/** How many unpriced model ids GET /api/usage lists (the count is exact). */
export const UNPRICED_IDS_SHOWN = 20;

export interface CreateUsageDeps {
  /**
   * The session store, used to list and load every session. Only `list` + `load`
   * are needed, so a test can pass a stub.
   */
  sessions: { list(): { id: string }[]; load(id: string): SessionRecord };
  /** The current per-model price table (read fresh per request). */
  prices: () => Record<string, ModelPrice>;
  /** Overhaul W1-A: the usage ledger, read for the models it has seen (optional). */
  ledger?: { entries(): UsageLedgerEntry[] };
  /**
   * Overhaul W1-A: persist and apply a new full price table. Absent = the
   * import route answers 501 (a test stub without a config).
   */
  savePrices?: (prices: Record<string, ModelPrice>) => void;
  /**
   * S1 onboarding: the bundled public price file served by
   * GET /api/usage/prices/bundled. Defaults to the repo's
   * docs/prices/bedrock-public.json (BUNDLED_PRICES_FILE).
   */
  bundledPricesFile?: string;
  log?: (msg: string) => void;
}

/**
 * S1 onboarding: the price file shipped with the repo (public AWS Bedrock
 * list prices, Vault Studio `modelPrices` shape plus `asOf` / `source`).
 * Resolved from this module, so it is found however the server is started.
 */
export const BUNDLED_PRICES_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "prices", "bedrock-public.json");

/** Largest bundled price file the route will read (it is a few KB). */
const BUNDLED_PRICES_MAX_BYTES = 1024 * 1024;

export interface Usage {
  registerApiRoutes: (api: Router) => void;
}

export function createUsage(deps: CreateUsageDeps): Usage {
  function loadAll(): SessionRecord[] {
    const records: SessionRecord[] = [];
    for (const { id } of deps.sessions.list()) {
      try {
        records.push(deps.sessions.load(id));
      } catch (err) {
        // Skip a corrupt/half-written session rather than failing the report —
        // the same tolerance SessionStore.list() applies.
        deps.log?.(`usage: skipping unreadable session ${id}: ${(err as Error).message}`);
      }
    }
    return records;
  }

  function registerApiRoutes(api: Router): void {
    // The usage/cost report, aggregated per session / agent / model / provider /
    // day from the persisted usage records. Cost is included only when per-model
    // prices are configured in Settings.
    api.get("/usage", (_req, res) => {
      const records = loadAll();
      const prices = deps.prices();
      const report = computeUsageReport(records, prices);
      // Overhaul W1-A: which models in use have no price (so their cost, and
      // under allowUnpriced their spend, is not counted).
      const seen: string[] = [];
      for (const r of records) {
        if (r.meta.model !== undefined && r.turns.some((t) => t.message.role === "assistant")) seen.push(r.meta.model);
      }
      if (deps.ledger) {
        try {
          for (const e of deps.ledger.entries()) seen.push(e.model);
        } catch (err) {
          // An unreadable ledger is reported by the budget card; the session
          // models still count here.
          deps.log?.(`usage: the usage ledger could not be read for unpriced models: ${(err as Error).message}`);
        }
      }
      const unpriced = unpricedModelIds(seen, prices);
      res.json({ report: { ...report, unpricedModels: { count: unpriced.length, ids: unpriced.slice(0, UNPRICED_IDS_SHOWN) } } });
    });

    api.post("/usage/prices/import", (req, res) => {
      if (!deps.savePrices) return void res.status(501).json({ error: "price import is not available" });
      const r = convertPriceImport(req.body ?? {});
      if (!r.ok) return void res.status(400).json({ error: r.error });
      const next: Record<string, ModelPrice> = { ...deps.prices(), ...r.prices };
      try {
        deps.savePrices(next);
      } catch (err) {
        return void res.status(500).json({ error: `could not save the prices: ${(err as Error).message}` });
      }
      const imported = Object.keys(r.prices).length;
      const total = Object.keys(next).length;
      deps.log?.(`[usage] imported ${imported} model price(s) (${r.shape} shape); ${total} priced`);
      res.json({ imported, total, shape: r.shape, prices: r.prices });
    });

    // S1 onboarding: the bundled public price file, for "Load bundled prices".
    // Nothing is written here; the import route saves it.
    api.get("/usage/prices/bundled", (_req, res) => {
      const file = deps.bundledPricesFile ?? BUNDLED_PRICES_FILE;
      let doc: unknown;
      try {
        const st = fs.statSync(file);
        if (!st.isFile() || st.size > BUNDLED_PRICES_MAX_BYTES) return void res.status(500).json({ error: "the bundled price file is not readable" });
        doc = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT") return void res.status(404).json({ error: "no bundled price file ships with this install" });
        deps.log?.(`[usage] the bundled price file could not be read: ${(err as Error).message}`);
        return void res.status(500).json({ error: "the bundled price file is not readable" });
      }
      // The file must pass the same converter the import route applies.
      const r = convertPriceImport(doc);
      if (!r.ok) return void res.status(500).json({ error: `the bundled price file is invalid: ${r.error}` });
      res.json(doc);
    });
  }

  return { registerApiRoutes };
}
