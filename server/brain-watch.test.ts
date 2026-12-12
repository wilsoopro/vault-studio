/**
 * server/brain-watch.test.ts — the Vault Brain's auto rebuild: which changed
 * files count, the debounce, and the watcher's life cycle (one per folder,
 * closed when the folders change and on shutdown, errors logged not thrown).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { brainChangeMatters, createBrainWatcher, createDebouncer, type WatchFn } from "./brain-watch.js";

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
function fakeWatch(failFor: string[] = []) {
  const live = new Map<string, { emit: (filename: string | null) => void; fail: (err: Error) => void }>();
  const closed: string[] = [];
  const watch: WatchFn = (dir, opts, onEvent) => {
    expect(opts).toEqual({ recursive: true, persistent: false });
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
    const w = createBrainWatcher({ onChange, log: () => {}, watch: f.watch });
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
    const w = createBrainWatcher({ onChange: () => {}, log: () => {}, watch: f.watch });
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
    const w = createBrainWatcher({ onChange, log: () => {}, watch: f.watch });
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
    const w = createBrainWatcher({ onChange: () => {}, log: (m) => logs.push(m), watch: f.watch });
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
});
