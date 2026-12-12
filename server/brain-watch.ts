/**
 * server/brain-watch.ts — rebuild the Vault Brain when a Brain folder changes.
 *
 * One recursive fs.watch per Brain folder on Windows and macOS, where the
 * system watches a whole tree with one handle. On Linux a recursive watch
 * costs one inotify watch per sub-folder (dot folders and node_modules
 * included), so there the folders are counted first and each one that can
 * hold notes gets its own plain watch; a tree above the cap is not watched at
 * all and the Brain page says to press Refresh. Only notes count: a *.md file
 * or anything under a journal/ folder; dot folders and node_modules never do.
 * Changes are debounced, so a sync client that writes many files causes one
 * rescan, not one per file.
 *
 * Safety decisions:
 *  - the watcher only LISTENS; it reads and writes nothing itself (the rescan
 *    is the Brain's own, with its own containment and caps);
 *  - at most one watcher per folder, so the count is capped by the number of
 *    Brain folders;
 *  - every watcher is closed when the folder list changes and on shutdown;
 *  - a watcher that cannot start, or fails later, is logged and dropped: the
 *    Refresh button still works, and nothing is thrown at the caller. It is
 *    tried again at the next scan and a few times by itself after a back-off,
 *    so a drive that comes back is watched again without a restart;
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

/** Linux: a Brain folder with more sub-folders than this is not watched (one inotify watch each). */
export const BRAIN_WATCH_MAX_DIRS = 5000;
/** A watcher that failed is tried again by itself after this long … */
export const BRAIN_WATCH_RETRY_MS = 60_000;
/** … at most this many times (every scan also tries again). */
export const BRAIN_WATCH_MAX_RETRIES = 3;

/** Folders that never hold notes: not watched and not counted. */
const skipDir = (name: string): boolean => name.startsWith(".") || name === "node_modules";

type ReadDirFn = (dir: string) => Promise<{ name: string; isDirectory: () => boolean }[]>;

/**
 * `root` and every folder under it that can hold notes (dot folders and
 * node_modules are not entered; a symlink is not followed). Stops reading and
 * answers "too-big" as soon as the count would pass `cap`. A sub-folder that
 * cannot be read is left out; an unreadable `root` throws.
 */
export async function listWatchDirs(
  root: string,
  cap: number,
  readDir: ReadDirFn = (d) => fs.promises.readdir(d, { withFileTypes: true }),
): Promise<string[] | "too-big"> {
  const out = [root];
  for (let i = 0; i < out.length; i++) {
    const dir = out[i]!;
    let entries: Awaited<ReturnType<ReadDirFn>>;
    try {
      entries = await readDir(dir);
    } catch (err) {
      if (i === 0) throw err;
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory() || skipDir(e.name)) continue;
      if (out.length >= cap) return "too-big";
      out.push(path.join(dir, e.name));
    }
  }
  return out;
}

export interface BrainWatcher {
  /**
   * Watch exactly these folders. A new list closes the old watchers first.
   * The same list again keeps the open watchers and tries the ones that are
   * not open (failed earlier, or too big) once more.
   */
  sync: (roots: readonly string[]) => void;
  /** Close every watcher and drop a pending rescan. */
  close: () => void;
  /** Watched Brain folders (for tests and logs). */
  count: () => number;
  /** Brain folders (resolved paths) with too many sub-folders to watch. */
  tooBig: () => string[];
  /** Resolves when the folder counting started by `sync` has ended (tests). */
  idle: () => Promise<void>;
}

export interface BrainWatcherOptions {
  /** Called (debounced) when a note changed under a watched folder. Must not throw. */
  onChange: () => void;
  log: (msg: string) => void;
  quietMs?: number;
  maxWaitMs?: number;
  watch?: WatchFn;
  /** One plain watch per sub-folder, counted first. Default: on Linux only. */
  perDirectory?: boolean;
  maxDirs?: number;
  retryMs?: number;
}

export function createBrainWatcher(opts: BrainWatcherOptions): BrainWatcher {
  const watch: WatchFn = opts.watch ?? ((dir, o, cb) => fs.watch(dir, o, cb));
  const perDirectory = opts.perDirectory ?? process.platform === "linux";
  const maxDirs = opts.maxDirs ?? BRAIN_WATCH_MAX_DIRS;
  const retryMs = opts.retryMs ?? BRAIN_WATCH_RETRY_MS;
  const debouncer = createDebouncer(opts.onChange, opts.quietMs ?? BRAIN_WATCH_DEBOUNCE_MS, opts.maxWaitMs ?? BRAIN_WATCH_MAX_WAIT_MS);
  type Handle = { close: () => void };
  /** Per Brain folder: its watches by watched folder (only the folder itself when recursive). */
  const open = new Map<string, Map<string, Handle>>();
  const tooBig = new Set<string>();
  /** Brain folders whose watcher failed: how often it was retried by timer, and the pending retry. */
  const failed = new Map<string, { tries: number; timer?: NodeJS.Timeout }>();
  /** Brain folders being counted right now (Linux). */
  const opening = new Map<string, Promise<void>>();
  let dirs: string[] = [];
  let key: string | undefined;
  /** Bumped when the folder list changes or on close: late async work for an old list is dropped. */
  let gen = 0;

  const code = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? (err as Error).name;
  const closeOne = (w: Handle): void => {
    try {
      w.close();
    } catch {
      // Already closed: nothing to do.
    }
  };
  const drop = (root: string): void => {
    const subs = open.get(root);
    if (!subs) return;
    open.delete(root);
    for (const w of subs.values()) closeOne(w);
  };
  const closeAll = (): void => {
    for (const root of [...open.keys()]) drop(root);
  };
  const reset = (): void => {
    gen++;
    closeAll();
    for (const f of failed.values()) if (f.timer) clearTimeout(f.timer);
    failed.clear();
    tooBig.clear();
    // A count still running belongs to the old list (its result is dropped).
    opening.clear();
  };

  /**
   * A Brain folder's watcher could not start or stopped: drop it and try
   * again after a back-off, a few times. One log line per run of failures
   * (the path is not logged: it can hold the user's home folder name).
   */
  const fail = (root: string, line: string, wasOpen: boolean): void => {
    drop(root);
    const f = failed.get(root) ?? { tries: 0 };
    if (wasOpen || !failed.has(root)) opts.log(line);
    failed.set(root, f);
    if (f.timer || f.tries >= BRAIN_WATCH_MAX_RETRIES) return;
    const g = gen;
    f.timer = setTimeout(() => {
      f.timer = undefined;
      if (g !== gen) return;
      f.tries++;
      start(root);
    }, retryMs);
    f.timer.unref?.();
  };
  const settled = (root: string): void => {
    const f = failed.get(root);
    if (f?.timer) clearTimeout(f.timer);
    if (f) f.timer = undefined;
  };
  const markTooBig = (root: string): void => {
    drop(root);
    if (!tooBig.has(root)) opts.log("[brain] a Brain folder has too many sub-folders to watch; press Refresh after changes");
    tooBig.add(root);
  };

  /** Open one watch on `dir` for the Brain folder `root` (throws when the system refuses). */
  const watchDir = (root: string, subs: Map<string, Handle>, dir: string): void => {
    const w = watch(dir, { recursive: !perDirectory, persistent: false }, (_event, filename) => {
      const rel = filename ? path.relative(root, path.join(dir, filename)) : null;
      if (brainChangeMatters(rel)) debouncer.poke();
      if (perDirectory && filename && !skipDir(path.basename(filename))) void follow(root, path.join(dir, filename));
    });
    w.on("error", (err) => {
      if (open.get(root) !== subs) return;
      if (dir !== root) {
        // A sub-folder that went away ends its own watch, not the Brain folder's.
        subs.delete(dir);
        closeOne(w);
        return;
      }
      // A folder that goes away (a drive unplugged) ends its watcher, not the server.
      fail(root, `[brain] a folder watcher stopped (${code(err)}); Refresh still works`, true);
    });
    subs.set(dir, w);
  };

  /**
   * Linux: something named `full` changed inside a watched folder. A new
   * sub-folder gets its own watches (still under the cap); one that is gone
   * gives its watches back.
   */
  const follow = async (root: string, full: string): Promise<void> => {
    const subs = open.get(root);
    if (!subs) return;
    const isDir = await fs.promises.lstat(full).then((st) => st.isDirectory(), () => false);
    if (open.get(root) !== subs) return;
    if (!isDir) {
      for (const [d, w] of [...subs]) {
        if (d !== full && !d.startsWith(full + path.sep)) continue;
        subs.delete(d);
        closeOne(w);
      }
      return;
    }
    if (subs.has(full)) return;
    const list = await listWatchDirs(full, maxDirs).catch(() => [] as string[]);
    if (open.get(root) !== subs) return;
    if (list === "too-big" || subs.size + list.filter((d) => !subs.has(d)).length > maxDirs) return markTooBig(root);
    try {
      for (const d of list) if (!subs.has(d)) watchDir(root, subs, d);
    } catch (err) {
      return fail(root, `[brain] a folder watcher stopped (${code(err)}); Refresh still works`, true);
    }
    // A folder moved in brings its notes without an event for each: rescan.
    if (list.length > 0) debouncer.poke();
  };

  /** Start watching one Brain folder unless it is watched or being counted already. */
  const start = (root: string): void => {
    if (open.has(root) || opening.has(root)) return;
    const cannot = (err: unknown): void => fail(root, `[brain] could not watch a Brain folder (${code(err)}); Refresh still works`, false);
    const openAll = (list: readonly string[]): void => {
      const subs = new Map<string, Handle>();
      open.set(root, subs);
      try {
        for (const d of list) {
          try {
            watchDir(root, subs, d);
          } catch (err) {
            // A sub-folder removed since the count is simply not watched.
            if (d === root || code(err) !== "ENOENT") throw err;
          }
        }
        settled(root);
      } catch (err) {
        cannot(err);
      }
    };
    if (!perDirectory) return openAll([root]);
    const g = gen;
    const counting = listWatchDirs(root, maxDirs)
      .then(
        (list) => {
          if (g !== gen) return;
          if (list === "too-big") return markTooBig(root);
          tooBig.delete(root);
          openAll(list);
        },
        (err: unknown) => {
          if (g === gen) cannot(err);
        },
      )
      .finally(() => {
        if (opening.get(root) === counting) opening.delete(root);
      });
    opening.set(root, counting);
  };

  return {
    sync(roots) {
      // One watcher per folder: the same folder written twice is watched once.
      const next = [...new Set(roots.map((r) => path.resolve(r)))];
      const nextKey = JSON.stringify(next);
      if (nextKey !== key) {
        reset();
        key = nextKey;
        dirs = next;
      }
      // The same list again: open watchers stay; a folder whose watcher
      // failed, or that was too big, is tried once more.
      for (const dir of dirs) start(dir);
    },
    close() {
      key = undefined;
      dirs = [];
      debouncer.cancel();
      reset();
    },
    count: () => open.size,
    tooBig: () => [...tooBig],
    idle: () => Promise.all([...opening.values()]).then(() => undefined),
  };
}
