/**
 * server/brain-watch.test.ts — the Vault Brain's auto rebuild: which changed
 * files count, the debounce, and the watcher's life cycle (one per folder,
 * closed when the folders change and on shutdown, errors logged not thrown).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BRAIN_WATCH_MAX_RETRIES, BRAIN_WATCH_RETRY_MS, brainChangeMatters, createBrainWatcher, createDebouncer, listWatchDirs, type WatchFn } from "./brain-watch.js";

describe("brainChangeMatters", () => {
  it.each([
    ["STATE.md", true],
    ["alpha/STATE.md", true],
    ["alpha\\BACKLOG.MD", true],
    ["alpha/journal/2026-12-12.md", true],
    ["alpha/journal", true],
    ["alpha/journal/photo.png", true],
    ["alpha/notes.txt", false],
    ["alpha/src/index.ts", false],
    ["alpha/.git/HEAD", false],
    [".obsidian/workspace.md", false],
    ["alpha/node_modules/pkg/README.md", false],
    ["alpha", false],
  ])("%s -> %s", (filename, want) => {
    expect(brainChangeMatters(filename)).toBe(want);
  });

  it("a change with no name counts (some platforms give none)", () => {
    expect(brainChangeMatters(null)).toBe(true);
    expect(brainChangeMatters(undefined)).toBe(true);
    expect(brainChangeMatters("")).toBe(true);
  });
});

describe("createDebouncer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs once after the pokes stop", () => {
    const fn = vi.fn();
    const d = createDebouncer(fn, 2000, 30_000);
    d.poke();
    vi.advanceTimersByTime(1500);
    d.poke();
    vi.advanceTimersByTime(1999);
    expect(fn).not.toHaveBeenCalled();
    expect(d.pending()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(d.pending()).toBe(false);
  });

  it("a folder that never goes quiet still runs at the max wait", () => {
    const fn = vi.fn();
    const d = createDebouncer(fn, 2000, 5000);
    // A poke every second for 4.5 s: the quiet period never passes.
    d.poke();
    vi.advanceTimersByTime(1000);
    d.poke();
    vi.advanceTimersByTime(1000);
    d.poke();
    vi.advanceTimersByTime(1000);
    d.poke();
    vi.advanceTimersByTime(1000);
    d.poke();
    vi.advanceTimersByTime(999);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    // The next burst starts a new window.
    d.poke();
    vi.advanceTimersByTime(2000);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("cancel drops the pending run", () => {
    const fn = vi.fn();
    const d = createDebouncer(fn, 2000, 30_000);
    d.poke();
    d.cancel();
    vi.advanceTimersByTime(60_000);
    expect(fn).not.toHaveBeenCalled();
    expect(d.pending()).toBe(false);
  });
});

describe("createBrainWatcher on a real folder", () => {
  it("a note written in a sub-folder triggers one rebuild; a missing folder is logged, not thrown", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-brain-watch-")));
    const logs: string[] = [];
    const onChange = vi.fn();
    const w = createBrainWatcher({ onChange, log: (m) => logs.push(m), quietMs: 50, maxWaitMs: 1000 });
    try {
      fs.mkdirSync(path.join(dir, "alpha"));
      w.sync([dir, path.join(dir, "no-such-folder")]);
      // On Linux the folders are counted first (async); elsewhere this resolves at once.
      await w.idle();
      expect(w.count()).toBe(1);
      expect(logs).toHaveLength(1);
      fs.writeFileSync(path.join(dir, "alpha", "STATE.md"), "**hello**\n");
      await vi.waitFor(() => expect(onChange).toHaveBeenCalled(), { timeout: 5000, interval: 25 });
    } finally {
      w.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(w.count()).toBe(0);
  });
});

/** A fake fs.watch: records what is open and lets a test send events and errors. */
function fakeWatch(failFor: string[] = [], recursive = true) {
  const live = new Map<string, { emit: (filename: string | null) => void; fail: (err: Error) => void }>();
  const closed: string[] = [];
  const watch: WatchFn = (dir, opts, onEvent) => {
    expect(opts).toEqual({ recursive, persistent: false });
    if (failFor.includes(dir)) throw Object.assign(new Error("no"), { code: "ENOSPC" });
    let onError: ((err: Error) => void) | undefined;
    live.set(dir, { emit: (f) => onEvent("change", f), fail: (e) => onError?.(e) });
    return {
      on: (_ev, cb) => {
        onError = cb;
      },
      close: () => {
        live.delete(dir);
        closed.push(dir);
      },
    };
  };
  return { watch, live, closed };
}
const A = path.resolve("/brain/a");
const B = path.resolve("/brain/b");

describe("createBrainWatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("one watcher per folder; a note change rebuilds once after the quiet period, other files never", () => {
    const f = fakeWatch();
    const onChange = vi.fn();
    const w = createBrainWatcher({ onChange, log: () => {}, watch: f.watch, perDirectory: false });
    w.sync([A, B, A]);
    expect(w.count()).toBe(2);
    f.live.get(A)!.emit("alpha/src/app.ts");
    f.live.get(A)!.emit("alpha/.git/index");
    vi.advanceTimersByTime(10_000);
    expect(onChange).not.toHaveBeenCalled();
    f.live.get(A)!.emit("alpha/STATE.md");
    f.live.get(B)!.emit("beta/journal/2026-12-12.md");
    vi.advanceTimersByTime(1999);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    w.close();
  });

  it("the same folders again keep the watchers; a new list closes the old ones first", () => {
    const f = fakeWatch();
    const w = createBrainWatcher({ onChange: () => {}, log: () => {}, watch: f.watch, perDirectory: false });
    w.sync([A]);
    w.sync([A]);
    expect(f.closed).toEqual([]);
    w.sync([B]);
    expect(f.closed).toEqual([A]);
    expect([...f.live.keys()]).toEqual([B]);
    w.sync([]);
    expect(w.count()).toBe(0);
    expect(f.closed).toEqual([A, B]);
  });

  it("close shuts every watcher and drops a pending rebuild", () => {
    const f = fakeWatch();
    const onChange = vi.fn();
    const w = createBrainWatcher({ onChange, log: () => {}, watch: f.watch, perDirectory: false });
    w.sync([A, B]);
    f.live.get(A)!.emit("STATE.md");
    w.close();
    vi.advanceTimersByTime(60_000);
    expect(onChange).not.toHaveBeenCalled();
    expect(w.count()).toBe(0);
    expect(f.closed.sort()).toEqual([A, B].sort());
    // After a close the same list is watched again (a restart of the watcher).
    w.sync([A, B]);
    expect(w.count()).toBe(2);
    w.close();
  });

  it("a folder that cannot be watched, or fails later, is logged and dropped, never thrown", () => {
    const f = fakeWatch([B]);
    const logs: string[] = [];
    const w = createBrainWatcher({ onChange: () => {}, log: (m) => logs.push(m), watch: f.watch, perDirectory: false });
    expect(() => w.sync([A, B])).not.toThrow();
    expect(w.count()).toBe(1);
    expect(logs).toEqual(["[brain] could not watch a Brain folder (ENOSPC); Refresh still works"]);
    f.live.get(A)!.fail(Object.assign(new Error("gone"), { code: "EPERM" }));
    expect(w.count()).toBe(0);
    expect(logs[1]).toBe("[brain] a folder watcher stopped (EPERM); Refresh still works");
    // No path in a log line.
    expect(logs.join("\n")).not.toContain("brain/a");
    w.close();
  });

  it("a watcher dropped after an error is opened again at the next scan of the same folders", () => {
    const f = fakeWatch();
    const w = createBrainWatcher({ onChange: () => {}, log: () => {}, watch: f.watch, perDirectory: false });
    w.sync([A, B]);
    f.live.get(A)!.fail(Object.assign(new Error("gone"), { code: "EPERM" }));
    expect(w.count()).toBe(1);
    w.sync([A, B]);
    expect(w.count()).toBe(2);
    // B was never closed: only the dropped watcher was reopened.
    expect(f.closed).toEqual([A]);
    w.close();
  });

  it("a dropped watcher is retried by itself after the back-off, a few times, with one log line", () => {
    const failFor: string[] = [];
    const f = fakeWatch(failFor);
    const logs: string[] = [];
    const w = createBrainWatcher({ onChange: () => {}, log: (m) => logs.push(m), watch: f.watch, perDirectory: false });
    w.sync([A]);
    // The drive goes away: the watcher errors and the folder cannot be watched for now.
    failFor.push(A);
    f.live.get(A)!.fail(Object.assign(new Error("gone"), { code: "ENOENT" }));
    expect(w.count()).toBe(0);
    vi.advanceTimersByTime(BRAIN_WATCH_RETRY_MS);
    expect(w.count()).toBe(0);
    // The drive is back before the second retry.
    failFor.length = 0;
    vi.advanceTimersByTime(BRAIN_WATCH_RETRY_MS);
    expect(w.count()).toBe(1);
    expect(logs).toEqual(["[brain] a folder watcher stopped (ENOENT); Refresh still works"]);
    w.close();
  });

  it("the timer gives up after the retry limit; a later scan still tries again", () => {
    const failFor = [A];
    const f = fakeWatch(failFor);
    const logs: string[] = [];
    const w = createBrainWatcher({ onChange: () => {}, log: (m) => logs.push(m), watch: f.watch, perDirectory: false });
    w.sync([A]);
    vi.advanceTimersByTime(BRAIN_WATCH_RETRY_MS * (BRAIN_WATCH_MAX_RETRIES + 5));
    expect(w.count()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(logs).toHaveLength(1);
    failFor.length = 0;
    w.sync([A]);
    expect(w.count()).toBe(1);
    w.close();
  });
});

describe("listWatchDirs", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-brain-dirs-")));
    for (const d of ["alpha/journal", "beta", "alpha/node_modules/pkg/lib", ".git/objects", "beta/.cache"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
    fs.writeFileSync(path.join(dir, "alpha", "STATE.md"), "x\n");
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lists the folder and its sub-folders, never dot folders or node_modules", async () => {
    const list = await listWatchDirs(dir, 100);
    expect([...(list as string[])].sort()).toEqual([dir, path.join(dir, "alpha"), path.join(dir, "alpha", "journal"), path.join(dir, "beta")].sort());
  });

  it("stops at the cap", async () => {
    expect(await listWatchDirs(dir, 3)).toBe("too-big");
    expect(await listWatchDirs(dir, 4)).toHaveLength(4);
  });

  it("an unreadable folder throws", async () => {
    await expect(listWatchDirs(path.join(dir, "nope"), 10)).rejects.toThrow();
  });
});

describe("createBrainWatcher, one watch per folder (Linux)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-brain-linux-")));
    for (const d of ["alpha/journal", "alpha/node_modules/pkg/lib", "alpha/node_modules/other", ".git/objects"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("a tree holding node_modules gets watches on the note folders only", async () => {
    const f = fakeWatch([], false);
    const onChange = vi.fn();
    const w = createBrainWatcher({ onChange, log: () => {}, watch: f.watch, perDirectory: true, quietMs: 10, maxWaitMs: 50 });
    w.sync([dir]);
    await w.idle();
    expect(w.count()).toBe(1);
    expect([...f.live.keys()].sort()).toEqual([dir, path.join(dir, "alpha"), path.join(dir, "alpha", "journal")].sort());
    // A name is reported relative to the watched sub-folder; the filter sees it from the Brain folder.
    f.live.get(path.join(dir, "alpha", "journal"))!.emit("notes.txt");
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    w.close();
    expect(f.live.size).toBe(0);
  });

  it("above the cap the folder is not watched, is logged once and is reported as too big", async () => {
    const f = fakeWatch([], false);
    const logs: string[] = [];
    const w = createBrainWatcher({ onChange: () => {}, log: (m) => logs.push(m), watch: f.watch, perDirectory: true, maxDirs: 2 });
    w.sync([dir]);
    await w.idle();
    expect(w.count()).toBe(0);
    expect(f.live.size).toBe(0);
    expect(w.tooBig()).toEqual([dir]);
    // The next scan counts again without a second log line.
    w.sync([dir]);
    await w.idle();
    expect(logs).toEqual(["[brain] a Brain folder has too many sub-folders to watch; press Refresh after changes"]);
    // Smaller now: it is watched, and no longer reported.
    fs.rmSync(path.join(dir, "alpha", "journal"), { recursive: true });
    w.sync([dir]);
    await w.idle();
    expect(w.count()).toBe(1);
    expect(w.tooBig()).toEqual([]);
    w.close();
  });

  it("a sub-folder made later is watched too (real watch)", async () => {
    const onChange = vi.fn();
    const w = createBrainWatcher({ onChange, log: () => {}, perDirectory: true, quietMs: 30, maxWaitMs: 500 });
    try {
      w.sync([dir]);
      await w.idle();
      fs.mkdirSync(path.join(dir, "gamma"));
      // The new folder itself causes one rescan (it may have arrived with notes).
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1), { timeout: 5000, interval: 25 });
      fs.writeFileSync(path.join(dir, "gamma", "STATE.md"), "**hello**\n");
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(2), { timeout: 5000, interval: 25 });
    } finally {
      w.close();
    }
  });
});
