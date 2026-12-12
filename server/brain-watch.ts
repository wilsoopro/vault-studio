/**
 * server/brain-watch.ts — rebuild the Vault Brain when a Brain folder changes.
 *
 * One recursive fs.watch per Brain folder (Node 22 supports `recursive` on
 * every platform). Only notes count: a *.md file or anything under a journal/
 * folder; dot folders and node_modules never do. Changes are debounced, so a
 * sync client that writes many files causes one rescan, not one per file.
 *
 * Safety decisions:
 *  - the watcher only LISTENS; it reads and writes nothing itself (the rescan
 *    is the Brain's own, with its own containment and caps);
 *  - at most one watcher per folder, so the count is capped by the number of
 *    Brain folders;
 *  - every watcher is closed when the folder list changes and on shutdown;
 *  - a watcher that cannot start, or fails later, is logged and dropped: the
 *    Refresh button still works, and nothing is thrown at the caller;
 *  - watchers never keep the process alive (`persistent: false`).
 */
import fs from "node:fs";
import path from "node:path";

/** How long the folder must be quiet before the rescan runs. */
export const BRAIN_WATCH_DEBOUNCE_MS = 2000;
/** A folder that never goes quiet still gets a rescan this often. */
export const BRAIN_WATCH_MAX_WAIT_MS = 30_000;

/**
 * Whether a changed path (relative to a Brain folder, as fs.watch reports it)
 * can change what the Brain shows. No name at all (some platforms) counts:
 * a rescan is cheap next to a stale page.
 */
export function brainChangeMatters(filename: string | null | undefined): boolean {
  if (!filename) return true;
  const parts = filename.split(/[\\/]+/).filter(Boolean);
  const last = parts.at(-1);
  if (last === undefined) return true;
  if (parts.some((p) => p.startsWith(".") || p === "node_modules")) return false;
  return parts.includes("journal") || /\.md$/i.test(last);
}

export interface Debouncer {
  /** Something changed: (re)start the quiet period. */
  poke: () => void;
  /** Drop a pending run. */
  cancel: () => void;
  pending: () => boolean;
}

/**
 * Run `fn` once the pokes stop for `quietMs`, and at the latest `maxWaitMs`
 * after the first poke of a burst. Uses the global timers (fake timers in tests).
 */
export function createDebouncer(fn: () => void, quietMs: number, maxWaitMs: number): Debouncer {
  let timer: NodeJS.Timeout | undefined;
  let firstPoke: number | undefined;
  const fire = (): void => {
    timer = undefined;
    firstPoke = undefined;
    fn();
  };
  return {
    poke() {
      const now = Date.now();
      firstPoke ??= now;
      if (timer) clearTimeout(timer);
      const wait = Math.max(0, Math.min(quietMs, firstPoke + maxWaitMs - now));
      timer = setTimeout(fire, wait);
      // A pending rescan must not hold the process open at shutdown.
      timer.unref?.();
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      firstPoke = undefined;
    },
    pending: () => timer !== undefined,
  };
}

/** The part of fs.watch this module uses (a fake in tests). */
export type WatchFn = (
  dir: string,
  opts: { recursive: boolean; persistent: boolean },
  onEvent: (event: string, filename: string | null) => void,
) => { on: (event: "error", cb: (err: Error) => void) => unknown; close: () => void };

export interface BrainWatcher {
  /** Watch exactly these folders. The same list again is a no-op; a new list closes the old watchers first. */
  sync: (roots: readonly string[]) => void;
  /** Close every watcher and drop a pending rescan. */
  close: () => void;
  /** Open watchers (for tests and logs). */
  count: () => number;
}

export interface BrainWatcherOptions {
  /** Called (debounced) when a note changed under a watched folder. Must not throw. */
  onChange: () => void;
  log: (msg: string) => void;
  quietMs?: number;
  maxWaitMs?: number;
  watch?: WatchFn;
}

export function createBrainWatcher(opts: BrainWatcherOptions): BrainWatcher {
  const watch: WatchFn = opts.watch ?? ((dir, o, cb) => fs.watch(dir, o, cb));
  const debouncer = createDebouncer(opts.onChange, opts.quietMs ?? BRAIN_WATCH_DEBOUNCE_MS, opts.maxWaitMs ?? BRAIN_WATCH_MAX_WAIT_MS);
  const open = new Map<string, { close: () => void }>();
  let key: string | undefined;

  const drop = (dir: string): void => {
    const w = open.get(dir);
    if (!w) return;
    open.delete(dir);
    try {
      w.close();
    } catch {
      // Already closed: nothing to do.
    }
  };
  const closeAll = (): void => {
    for (const dir of [...open.keys()]) drop(dir);
  };

  return {
    sync(roots) {
      // One watcher per folder: the same folder written twice is watched once.
      const dirs = [...new Set(roots.map((r) => path.resolve(r)))];
      const next = JSON.stringify(dirs);
      if (next === key) return;
      key = next;
      closeAll();
      for (const dir of dirs) {
        try {
          const w = watch(dir, { recursive: true, persistent: false }, (_event, filename) => {
            if (brainChangeMatters(filename)) debouncer.poke();
          });
          // A folder that goes away (a drive unplugged) ends its watcher, not the server.
          w.on("error", (err) => {
            opts.log(`[brain] a folder watcher stopped (${(err as NodeJS.ErrnoException).code ?? err.name}); Refresh still works`);
            drop(dir);
          });
          open.set(dir, w);
        } catch (err) {
          // The path is not logged: it can hold the user's home folder name.
          opts.log(`[brain] could not watch a Brain folder (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); Refresh still works`);
        }
      }
    },
    close() {
      key = undefined;
      debouncer.cancel();
      closeAll();
    },
    count: () => open.size,
  };
}
