/**
 * server/backlog/selfbuild.ts — ONE self-build pass for a project (phase 3,
 * item 5). The scheduled `self-build` automation job (and its "Run now") call
 * this; it never runs on its own.
 *
 *   1. kill switch on            -> skipped (nothing touched)
 *   2. unknown project / no engine chosen for it -> error
 *   3. no queued backlog item    -> skipped
 *   4. pending-review cap full   -> skipped (item stays queued, no build queued)
 *   5. queue a build for the top item with the PROJECT's engine and start it
 *      (preflight runs here). On a refusal the queued build is cancelled so it
 *      does not hold a review slot, and the item goes back to the queue with
 *      the reason in `lastError`.
 *   6. started                   -> item marked `started` with its buildId
 *
 * It NEVER accepts a build: the build stops at `ready` and waits for a human,
 * exactly like a manually queued one. Accept/merge is only ever the
 * /builds/:id/accept route.
 */
import type { Build } from "../../shared/types.js";
import type { BuildRunner } from "../builds/runner.js";
import type { BacklogStore } from "./store.js";

export interface SelfBuildDeps {
  backlog: BacklogStore;
  runner: BuildRunner;
  killSwitch: () => boolean;
}

export type SelfBuildOutcome =
  | { status: "started"; itemId: string; buildId: string; done: Promise<Build> }
  | { status: "skipped"; reason: string }
  | { status: "error"; error: string; itemId?: string; buildId?: string };

export async function runSelfBuildPass(deps: SelfBuildDeps, projectId: string): Promise<SelfBuildOutcome> {
  const { backlog, runner } = deps;
  if (deps.killSwitch()) return { status: "skipped", reason: "the kill switch is on" };
  const project = runner.store.getProject(projectId);
  if (!project) return { status: "error", error: `unknown project "${projectId}"` };
  if (!project.engine) return { status: "error", error: `project "${projectId}" has no engine chosen for self-build` };
  const item = backlog.nextQueued(projectId);
  if (!item) return { status: "skipped", reason: `no queued backlog items for "${projectId}"` };
  // Check the cap BEFORE queueing so a full review queue never even creates a record.
  const pending = runner.store.pendingReviewCount();
  if (pending >= runner.pendingReviewCap) {
    return { status: "skipped", reason: `pending-review cap reached (${pending}/${runner.pendingReviewCap}): review a build first` };
  }

  let build: Build;
  try {
    build = runner.queue({
      projectId,
      title: item.title,
      ...(item.description ? { description: item.description } : {}),
      engine: project.engine,
    });
  } catch (err) {
    const message = (err as Error).message;
    backlog.update(item.id, { lastError: message });
    return { status: "error", error: message, itemId: item.id };
  }

  try {
    const { done } = await runner.start(build.id);
    backlog.setStatus(item.id, "started", { buildId: build.id, clear: ["lastError"] });
    return { status: "started", itemId: item.id, buildId: build.id, done };
  } catch (err) {
    // Preflight refused / another build running / kill switch flipped: free the
    // slot this queued build would hold and put the item back for next time.
    const message = (err as Error).message;
    try {
      runner.cancel(build.id);
    } catch {
      // Already settled by a concurrent path.
    }
    backlog.update(item.id, { lastError: message });
    return { status: "error", error: message, itemId: item.id, buildId: build.id };
  }
}
