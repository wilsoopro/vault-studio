/**
 * web/src/lib/delta-batch.ts — chat window UX: streamed text deltas are
 * applied once per frame instead of once each.
 *
 * Stream events can arrive many at a time (a fast model, or events buffered
 * on the network and delivered in one burst). Applying each delta re-rendered
 * the reply once per delta: a 1,000-delta reply measured as one frozen task
 * of about 8 s with no frame painted. Queued text is applied before any other
 * event of the same chat, so the order of a reply never changes.
 */

export interface DeltaBatcher {
  /** Queue a delta; false means apply it now (there is no frame to wait for). */
  push(sessionId: string, delta: string): boolean;
  /** Apply everything queued. */
  flush(): void;
  /** Forget a chat's queued text (its transcript was reloaded, or it was closed). */
  drop(sessionId: string): void;
  /** Whether a chat has text queued. */
  has(sessionId: string): boolean;
}

export function createDeltaBatcher(opts: {
  /**
   * Run `cb` before the next paint and return a way to cancel it; null when
   * there is no frame to wait for (outside a browser, or the page is hidden).
   */
  schedule: (cb: () => void) => (() => void) | null;
  /** Apply one chat's queued text, in arrival order. */
  apply: (sessionId: string, delta: string) => void;
}): DeltaBatcher {
  // A Map keeps the order chats first queued text in.
  const pending = new Map<string, string>();
  let cancel: (() => void) | null = null;

  const flush = (): void => {
    if (cancel) {
      cancel();
      cancel = null;
    }
    if (pending.size === 0) return;
    const batch = [...pending];
    pending.clear();
    for (const [sessionId, delta] of batch) opts.apply(sessionId, delta);
  };

  return {
    push(sessionId, delta) {
      if (!cancel) {
        const next = opts.schedule(() => {
          cancel = null;
          flush();
        });
        if (!next) {
          // No frame coming: what is queued goes first, then this delta, now.
          flush();
          return false;
        }
        cancel = next;
      }
      pending.set(sessionId, (pending.get(sessionId) ?? "") + delta);
      return true;
    },
    flush,
    drop(sessionId) {
      pending.delete(sessionId);
    },
    has(sessionId) {
      return pending.has(sessionId);
    },
  };
}
