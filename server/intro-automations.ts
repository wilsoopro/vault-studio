/**
 * server/intro-automations.ts — review m3: run `intro.runAutomations` at most
 * once per window, however many tabs play the intro.
 *
 * The intro's "played" flag is sessionStorage, which is PER TAB: every new
 * tab (and every ?intro=force) plays it again, as the old dashboard did. That
 * is fine for the animation, but the jobs it starts are real work, so the
 * server keeps one in-memory timestamp and starts the configured jobs only
 * when the last burst is older than INTRO_AUTOMATION_WINDOW_MS. The window is
 * per server process (a restart opens it again), which is the intent: "once
 * per sitting", not a persisted schedule.
 */
import type { Router } from "express";
import type { Config } from "../shared/types.js";

export const INTRO_AUTOMATION_WINDOW_MS = 10 * 60_000;

export type StartResult = { ok: true } | { ok: false; error: string };

export interface IntroRunResult {
  /** Whether this call opened a burst (false = inside the window, or nothing configured). */
  ran: boolean;
  started: string[];
  failed: { id: string; error: string }[];
  /** Epoch ms after which the next burst is allowed (present when a burst has run). */
  nextAllowedAt?: number;
}

export class IntroAutomationGate {
  private lastRunAt: number | undefined;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly windowMs: number = INTRO_AUTOMATION_WINDOW_MS,
  ) {}

  /** Start each id once via `start`, unless a burst ran within the window. An empty list never uses the window. */
  run(ids: readonly string[], start: (id: string) => StartResult): IntroRunResult {
    const unique = [...new Set(ids)];
    const t = this.now();
    if (this.lastRunAt !== undefined && t - this.lastRunAt < this.windowMs) {
      return { ran: false, started: [], failed: [], nextAllowedAt: this.lastRunAt + this.windowMs };
    }
    if (unique.length === 0) return { ran: false, started: [], failed: [] };
    this.lastRunAt = t;
    const started: string[] = [];
    const failed: { id: string; error: string }[] = [];
    for (const id of unique) {
      const r = start(id);
      if (r.ok) started.push(id);
      else failed.push({ id, error: r.error });
    }
    return { ran: true, started, failed, nextAllowedAt: t + this.windowMs };
  }
}

/**
 * POST /intro/run-automations on the token-gated /api router. The job ids come
 * from the live config, never from the request, so a page cannot ask the
 * server to start an arbitrary job through this route.
 */
export function registerIntroAutomationRoute(api: Router, config: Config, gate: IntroAutomationGate, start: (id: string) => StartResult): void {
  api.post("/intro/run-automations", (_req, res) => {
    const result = gate.run(config.intro.runAutomations, start);
    for (const f of result.failed) console.warn(`[vault-studio] intro automation ${f.id} did not start: ${f.error}`);
    res.json(result);
  });
}
