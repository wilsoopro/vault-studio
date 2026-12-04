/**
 * server/evolve/runner.ts — execute ONE evolve run.
 *
 * A run reads the raw observations + the live lessons (bounded reads), clusters
 * them DETERMINISTICALLY (server/evolve/cluster.ts — no LLM), and writes any new
 * proposals to the STAGING AREA. The single most important invariant:
 *
 *   >>> an evolve run NEVER writes a live lesson, agent or skill. <<<
 *
 * It only calls `store.putProposal`, which writes a staging file. Promotion to a
 * live lesson/skill happens ONLY when a human Accepts a proposal through the API
 * (server/evolve/api.ts) — so an UNATTENDED scheduled run can never change the
 * agent's live behaviour. The run is idempotent: a cluster whose key is already
 * staged is skipped, so re-running stages nothing new.
 *
 * The OPTIONAL `summarize` hook may refine a proposal's title (e.g. with an LLM).
 * It is strictly best-effort: it is awaited inside a try/catch and, on ANY
 * failure, the deterministic title is kept. It is read-only text work (no tools,
 * so nothing to approve) and the caller is responsible for never running it
 * under an unbounded YOLO policy (see api.ts / index.ts — it is off by default).
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import type { EvolveProposal } from "../../shared/types.js";
import type { LessonStore } from "../lessons/store.js";
import type { ObservationStore } from "../observations/store.js";
import type { RedactOptions } from "../redact.js";
import { clusterObservations } from "./cluster.js";
import type { EvolveStore } from "./store.js";

/** How many observations an evolve run reads at most (bounded). */
export const EVOLVE_MAX_OBSERVATIONS = 1000;

export interface RunEvolveDeps {
  store: EvolveStore;
  observations: Pick<ObservationStore, "list">;
  lessons: Pick<LessonStore, "list">;
  now?: () => number;
  log?: (msg: string) => void;
  maxObservations?: number;
  /** Redaction options forwarded to the clusterer (extra literal secrets). */
  redact?: RedactOptions;
  /**
   * OPTIONAL best-effort title refinement (e.g. an LLM summary). Must never be
   * relied upon: it is awaited in a try/catch and the deterministic title is
   * kept on any failure. It receives the full proposal and returns a new title
   * (or undefined to keep the current one).
   */
  summarize?: (proposal: EvolveProposal) => Promise<string | undefined>;
}

export interface EvolveRunResult {
  created: number;
  skipped: number;
  totalClusters: number;
  lastRunAt: number;
}

/**
 * Run one evolve pass. Writes ONLY to staging (never live lessons/agents/skills)
 * and returns a small summary. Deterministic apart from the optional, guarded
 * `summarize` hook, which can only change a proposal's title.
 */
export async function runEvolve(deps: RunEvolveDeps): Promise<EvolveRunResult> {
  const now = (deps.now ?? Date.now)();
  const limit = deps.maxObservations ?? EVOLVE_MAX_OBSERVATIONS;

  const observations = deps.observations.list(limit);
  const existingLessons = deps.lessons.list();
  const proposals = clusterObservations({
    observations,
    existingLessons,
    now,
    ...(deps.redact ? { redact: deps.redact } : {}),
  });

  // Idempotency: skip any cluster already present in the staging area.
  const staged = new Set(deps.store.listProposals().map((p) => p.clusterKey));

  let created = 0;
  let skipped = 0;
  for (const proposal of proposals) {
    if (staged.has(proposal.clusterKey)) {
      skipped++;
      continue;
    }
    let title = proposal.title;
    if (deps.summarize) {
      try {
        const refined = await deps.summarize(proposal);
        if (refined && refined.trim()) title = refined.trim();
      } catch (err) {
        // Best-effort only: fall back cleanly to the deterministic title.
        deps.log?.(`[evolve] optional title summary failed (${(err as Error).message}); keeping the deterministic title.`);
      }
    }
    deps.store.putProposal({ ...proposal, title });
    created++;
  }

  deps.store.setLastRun(now);
  return { created, skipped, totalClusters: proposals.length, lastRunAt: now };
}
