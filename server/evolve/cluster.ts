/**
 * server/evolve/cluster.ts — the DETERMINISTIC clusterer at the heart of the
 * evolve step. Given the raw observations (one row per tool round) and the live
 * lessons (for de-duplication), it groups the signal into PROPOSED lessons and
 * skills. It is pure and dependency-free beyond hashing + the shared redactor:
 *
 *  - No LLM is involved. The same inputs always produce the same proposals,
 *    with the same ids, so an evolve run is reproducible and idempotent (a
 *    re-run stages nothing new). An optional LLM step may later REFINE a
 *    proposal's title (see runner.ts), but it can never change which clusters
 *    are proposed, and it always falls back to the deterministic title.
 *  - A proposal's `id` is derived from its `clusterKey` (a stable hash), so the
 *    staging layer can skip a cluster it already holds.
 *  - Two kinds of cluster are produced:
 *      * "trouble": a tool whose rounds errored / were denied, or whose turns
 *        the user then corrected (VS-M5: a correction row counts against the
 *        tools of the turn it corrects), at least `minCluster` times -> a
 *        NEGATIVE lesson proposal
 *        ("review how this tool is used before relying on it").
 *      * "playbook": a tool used successfully at least `minSkill` times with NO
 *        trouble -> a SKILL proposal documenting the recurring successful usage.
 *  - A trouble lesson is NOT proposed when a live lesson with the same trigger
 *    already exists (the clusterer de-dups against the lesson store).
 *
 * All text is run through the shared redactor on the way out, so even though the
 * observation summaries were already redacted on capture, nothing a proposal
 * carries can reintroduce a secret.
 *
 * Learning-system design inspired by ECC (MIT, Affaan Mustafa); reimplemented
 * independently, no source copied. See the NOTICE file.
 */
import crypto from "node:crypto";
import {
  EvolveProposalSchema,
  LESSON_CONFIDENCE_MIN,
  type EvolveProposal,
  type Lesson,
  type Observation,
} from "../../shared/types.js";
import { redactString, type RedactOptions } from "../redact.js";

/** Minimum trouble rounds on a tool before a (negative) lesson is proposed. */
export const EVOLVE_MIN_CLUSTER = 3;
/** Minimum clean successful rounds on a tool before a skill is proposed. */
export const EVOLVE_MIN_SKILL = 5;
/** How many sample snippets a proposal carries (bounded for size). */
export const EVOLVE_MAX_SAMPLES = 3;

export interface ClusterInput {
  observations: Observation[];
  /** Live lessons, used only to de-dup (never mutated). */
  existingLessons: Lesson[];
  now: number;
  minCluster?: number;
  minSkill?: number;
  /** Redaction options (extra literal secrets to scrub), applied to all text. */
  redact?: RedactOptions;
}

/** Per-tool tally built deterministically from the observations. */
interface ToolAgg {
  tool: string;
  ok: number;
  err: number;
  denied: number;
  correction: number;
  samples: string[];
  /** VS-M6: distinct sessions with a clean round (a count for the skill body). */
  sessions: Set<string>;
}

/** Normalise text for a stable comparison (lowercase + collapse whitespace). */
function normalize(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A deterministic, filesystem-safe id derived from the cluster key. */
function idForCluster(clusterKey: string): string {
  return crypto.createHash("sha1").update(clusterKey).digest("hex").slice(0, 16);
}

/**
 * Aggregate observations per tool. Observations are sorted by (ts, id) FIRST so
 * the tally and the sample selection do not depend on the order the store
 * happened to return rows in — a precondition for deterministic output.
 */
function aggregate(observations: Observation[], redact: RedactOptions | undefined): Map<string, ToolAgg> {
  const sorted = observations
    .slice()
    .sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byTool = new Map<string, ToolAgg>();
  const aggFor = (tool: string): ToolAgg => {
    let agg = byTool.get(tool);
    if (!agg) {
      agg = { tool, ok: 0, err: 0, denied: 0, correction: 0, samples: [], sessions: new Set() };
      byTool.set(tool, agg);
    }
    return agg;
  };
  for (const obs of sorted) {
    // VS-M5: a correction row is about the turn it CORRECTS, so it counts one
    // correction against each tool that turn ran (none when it ran no tool).
    // It is not a tool round of its own.
    if (obs.kind === "correction") {
      for (const tool of obs.correctedTools) aggFor(tool || "(unknown)").correction++;
      continue;
    }
    const agg = aggFor(obs.tool || "(unknown)");
    if (obs.outcome === "ok") {
      agg.ok++;
      agg.sessions.add(obs.session);
    } else if (obs.outcome === "err") agg.err++;
    else if (obs.outcome === "denied") agg.denied++;
    // A tool row's own `correction` flag is legacy (pre VS-M5 it marked the
    // rounds run in reply to a correction — the fix, not the mistake), so it is
    // deliberately not counted.
    if (agg.samples.length < EVOLVE_MAX_SAMPLES) {
      // Redact the WHOLE text before cutting it (VS-M2): a cut first could leave
      // a secret fragment that no rule recognises any more.
      const snippet = redactString(`${obs.outcome}: ${obs.result || obs.args || ""}`, redact).slice(0, 160);
      agg.samples.push(snippet);
    }
  }
  return byTool;
}

/**
 * Cluster observations into deterministic proposals. Output is sorted by
 * `clusterKey` so the ordering is stable, and each proposal is schema-parsed
 * (so every field has its documented default).
 */
export function clusterObservations(input: ClusterInput): EvolveProposal[] {
  const minCluster = input.minCluster ?? EVOLVE_MIN_CLUSTER;
  const minSkill = input.minSkill ?? EVOLVE_MIN_SKILL;
  const redact = input.redact;
  const byTool = aggregate(input.observations, redact);

  // De-dup set: the normalised triggers already present as live lessons.
  const existingTriggers = new Set(input.existingLessons.map((l) => normalize(l.trigger)));

  const proposals: EvolveProposal[] = [];
  for (const agg of byTool.values()) {
    const trouble = agg.err + agg.denied + agg.correction;
    const total = agg.ok + agg.err + agg.denied;

    if (trouble >= minCluster) {
      const trigger = `when the ${agg.tool} tool is used`;
      if (!existingTriggers.has(normalize(trigger))) {
        const clusterKey = `lesson:trouble:${agg.tool}`;
        const action =
          `${agg.tool} ran into trouble ${trouble} time(s) recently ` +
          `(${agg.err} error(s), ${agg.denied} denied, ${agg.correction} correction(s)); ` +
          `review how it is being used before relying on it.`;
        proposals.push(
          EvolveProposalSchema.parse({
            id: idForCluster(clusterKey),
            kind: "lesson",
            clusterKey,
            title: redactString(`Review ${agg.tool} usage (${trouble} troubled round(s))`, redact),
            trigger: redactString(trigger, redact),
            action: redactString(action, redact),
            negative: true,
            scope: "project",
            suggestedConfidence: LESSON_CONFIDENCE_MIN,
            evidence: {
              observationCount: total + agg.correction,
              correctionCount: agg.correction,
              errorCount: agg.err + agg.denied,
              tools: [agg.tool],
              samples: agg.samples,
            },
            createdAt: input.now,
          }),
        );
      }
    }

    if (agg.ok >= minSkill && trouble === 0) {
      const clusterKey = `skill:playbook:${agg.tool}`;
      const skillName = `${agg.tool}-playbook`;
      // VS-M6: the body becomes part of every later prompt once accepted, so it
      // carries ONLY the tool name and counts — never a tool argument or result
      // snippet (those stay in the proposal's evidence, shown as counts only).
      const body = redactString(
        [
          `# ${agg.tool} playbook`,
          ``,
          `Observed ${agg.ok} successful ${agg.tool} round(s) across ${agg.sessions.size} session(s), ` +
            `with no errors, denials or corrections.`,
          `When a task needs ${agg.tool}, it has worked reliably in this project; use it the same way.`,
        ].join("\n"),
        redact,
      );
      proposals.push(
        EvolveProposalSchema.parse({
          id: idForCluster(clusterKey),
          kind: "skill",
          clusterKey,
          title: redactString(`${agg.tool} playbook (${agg.ok} clean round(s))`, redact),
          skillName,
          body,
          suggestedConfidence: LESSON_CONFIDENCE_MIN,
          evidence: {
            observationCount: agg.ok,
            correctionCount: 0,
            errorCount: 0,
            tools: [agg.tool],
            samples: agg.samples,
          },
          createdAt: input.now,
        }),
      );
    }
  }

  return proposals.sort((a, b) => (a.clusterKey < b.clusterKey ? -1 : a.clusterKey > b.clusterKey ? 1 : 0));
}
