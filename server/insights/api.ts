/**
 * server/insights/api.ts — Insights routes (wave 3, #11).
 *
 *   GET  /api/insights?days=30          the report over the user's own assistant histories
 *   POST /api/insights/save-skill       {name, days?} -> STAGES an evolve skill proposal
 *
 * Both are on the token-gated /api router. The scan is read-only and bounded
 * (server/insights/scan.ts). A report is cached for a minute and a second
 * request during a scan shares the first one, so a busy UI cannot start
 * parallel walks.
 *
 * "Save as skill" never writes a live skill: it puts a proposal in the evolve
 * staging area (the same place the evolve run writes), and the skill only
 * becomes live when a human Accepts it in the Lessons → Evolve view.
 *
 * Logging: counts and timings only. Prompt text is never logged.
 */
import crypto from "node:crypto";
import os from "node:os";
import type { Router } from "express";
import { z } from "zod/v3";
import type { Config, EvolveProposal, InsightsReport } from "../../shared/types.js";
import type { EvolveStore } from "../evolve/store.js";
import { analyzePrompts } from "./analyze.js";
import { historyStores, scanHistories } from "./scan.js";

const CACHE_MS = 60_000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 3650;

export interface CreateInsightsDeps {
  config: Config;
  /** Whose histories are read (default: the OS home of the server's user). */
  historyHome?: string;
  evolve: EvolveStore;
  log?: (msg: string) => void;
}

export function createInsights(deps: CreateInsightsDeps) {
  const home = deps.historyHome ?? os.homedir();
  const log = deps.log ?? ((m: string) => console.warn(m));
  const cache = new Map<string, { at: number; report: Promise<InsightsReport> }>();

  function report(days: number): Promise<InsightsReport> {
    const sources = deps.config.insights.sources;
    const key = `${days}|${[...sources].sort().join(",")}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.report;
    const p = (async (): Promise<InsightsReport> => {
      const scan = await scanHistories(home, { days, sources });
      const a = analyzePrompts(scan.rows);
      // Counts only: never the prompts themselves.
      log(`[insights] read ${scan.files} file(s), ${scan.rows.length} session(s) in ${scan.ms} ms${scan.truncated ? " (stopped at a limit)" : ""}.`);
      return {
        generatedAt: Date.now(),
        days,
        ...a,
        scan: {
          files: scan.files,
          bytesRead: scan.bytesRead,
          skipped: scan.skipped,
          truncated: scan.truncated,
          timedOut: scan.timedOut,
          ms: scan.ms,
          sources: scan.sources.map((s) => ({ source: s.source, root: s.root, present: s.present, files: s.files })),
        },
      };
    })();
    // A failed scan must not stay cached.
    p.catch(() => cache.delete(key));
    cache.set(key, { at: Date.now(), report: p });
    return p;
  }

  const DaysSchema = z.coerce.number().int().min(1).max(MAX_DAYS);
  const SaveSchema = z.object({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "name must be a skill name (lowercase letters, digits, -)"),
    days: DaysSchema.optional(),
  });

  function registerApiRoutes(api: Router): void {
    api.get("/insights", async (req, res) => {
      const raw = req.query["days"];
      const parsed = raw === undefined ? { success: true as const, data: DEFAULT_DAYS } : DaysSchema.safeParse(raw);
      if (!parsed.success) return void res.status(400).json({ error: `days must be a whole number from 1 to ${MAX_DAYS}` });
      try {
        res.json(await report(parsed.data));
      } catch (err) {
        log(`[insights] scan failed: ${(err as Error).message}`);
        res.status(500).json({ error: "the history scan failed" });
      }
    });

    // Which folders are read (shown in the view so the user knows exactly what Insights looks at).
    api.get("/insights/sources", (_req, res) => {
      res.json({ sources: historyStores(home).map((s) => ({ source: s.source, root: s.root, enabled: deps.config.insights.sources.includes(s.source) })) });
    });

    api.post("/insights/save-skill", async (req, res) => {
      const p = SaveSchema.safeParse(req.body ?? {});
      if (!p.success) return void res.status(400).json({ error: p.error.issues[0]?.message ?? "invalid body" });
      const r = await report(p.data.days ?? DEFAULT_DAYS);
      const cand = r.skillCandidates.find((c) => c.name === p.data.name);
      if (!cand) return void res.status(404).json({ error: "no skill candidate by that name in this report" });
      // A deterministic id: saving the same candidate twice never stages two proposals.
      const id = `ins-${crypto.createHash("sha256").update(cand.name).digest("hex").slice(0, 16)}`;
      const existing = deps.evolve.getProposal(id);
      if (existing) return void res.json({ proposal: existing, existing: true });
      const proposal: EvolveProposal = deps.evolve.putProposal({
        id,
        kind: "skill",
        clusterKey: `insights:${cand.name}`,
        title: `Skill from Insights: ${cand.name}`,
        trigger: "",
        action: "",
        negative: false,
        scope: "project",
        suggestedConfidence: 0.3,
        skillName: cand.name,
        body: cand.skillMarkdown,
        evidence: { observationCount: cand.occurrences, correctionCount: 0, errorCount: 0, tools: [], samples: cand.examples.slice(0, 3) },
        createdAt: Date.now(),
      });
      log(`[insights] staged skill proposal ${id} (awaits a human Accept).`);
      res.status(201).json({ proposal });
    });
  }

  return { report, registerApiRoutes };
}
