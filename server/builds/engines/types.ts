/**
 * server/builds/engines/types.ts — the contract every CI build engine
 * implements (Strands today; the CLI engines — claude / antigravity / codex /
 * kiro-cli — plug into the same interface later).
 *
 * Division of labour (the runner owns everything that must be trustworthy):
 *  - The RUNNER creates the worktree, moves the state machine, commits the
 *    engine's changes, runs the project's verify argv, and decides
 *    ready/failed. An engine cannot skip verify or mark itself ready.
 *  - The ENGINE plans and edits files inside the worktree via `ctx.files`
 *    (containment enforced on every call) and calls `ctx.phase("building")`
 *    when it moves from planning to editing. It may call `ctx.runVerify()` to
 *    iterate, but the runner always re-runs verify itself after committing.
 *  - An engine MAY provide `review()`: it runs after verify with READ-ONLY
 *    files and returns a verdict. Without it the verify result is the gate.
 */
import type { Build, BuildEvent, BuildProject, BuildReview, EnginePreflight, VerifyResult } from "../../../shared/types.js";
import type { ContainedFs } from "../worktree.js";

export interface EngineContext {
  /** Snapshot of the build at the time the engine was called. */
  build: Build;
  project: BuildProject;
  /** Absolute worktree path (the engine's whole world). */
  worktree: string;
  /** Contained file ops rooted at the worktree (read-only during review). */
  files: ContainedFs;
  /** Aborted on cancel or when the run's wall-clock budget is spent. */
  signal: AbortSignal;
  /** Append a redacted line to the build timeline. */
  trace: (kind: BuildEvent["kind"], message: string, data?: unknown) => void;
  /** Advance planning -> building. Only "building" is accepted from an engine. */
  phase: (next: "building") => void;
  /** Run the project's verify argv in the worktree (same sandboxing as the gate). */
  runVerify: () => Promise<VerifyResult>;
  /**
   * Fix round F1 (M3): the build's private HOME / XDG dirs / TMPDIR / npm
   * cache. An engine that spawns a process applies `env` after its env
   * scrubber; `home` is where a CLI's per-run profile goes (C1).
   */
  scratch?: { home: string; env: Record<string, string> };
  /** Fix round F1 (C1): VAULT_STUDIO_HOME, whose settings/secrets an engine must never touch. */
  dataHome?: string;
  /** Fix round F1 (M4): report a spawned child's pid (= process-group id) so it lands on build.owner. */
  onChild?: (pid: number) => void;
}

export interface EngineRunResult {
  /** One-paragraph summary of what changed (shown in the CI view, used as the commit body). */
  summary: string;
  /** The plan the engine followed, if it produced one. */
  plan?: string;
}

export interface ReviewEvidence {
  verify: VerifyResult;
  /** Unified diff base..head of the committed change (size-capped). */
  diff: string;
  summary: string;
}

export interface BuildEngine {
  /** Stable id used in API calls and stored on each build (e.g. "strands"). */
  readonly id: string;
  /** Human label for the UI. */
  readonly label: string;
  /**
   * Real readiness check BEFORE a run starts (credentials valid, binary
   * present, model reachable). A failing preflight leaves the build queued —
   * the old engine lost 32 runs to expired credentials because its probe only
   * checked that credentials existed.
   */
  preflight(): Promise<EnginePreflight>;
  run(ctx: EngineContext): Promise<EngineRunResult>;
  review?(ctx: EngineContext, evidence: ReviewEvidence): Promise<BuildReview>;
}
