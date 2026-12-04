/**
 * server/shutdown.test.ts — SIGTERM/SIGINT handling (review round 2, fix 6).
 *
 * installShutdownHandlers is driven with a fake process (signal registry +
 * exit spy) and a fake server, so no real signal is sent to the test runner.
 */
import { describe, it, expect, vi, type Mock } from "vitest";
import { installShutdownHandlers, type ShutdownProcess } from "./index.js";

function fakes() {
  const handlers = new Map<string, () => void>();
  const proc: ShutdownProcess & { exit: Mock<(code: number) => void> } = {
    on: (signal, handler) => {
      handlers.set(signal, handler);
    },
    exit: vi.fn<(code: number) => void>(),
  };
  let closeCb: (() => void) | undefined;
  const server = {
    close: vi.fn((cb?: () => void) => {
      closeCb = cb;
      return server;
    }),
    closeAllConnections: vi.fn(),
  };
  const scheduler = { stop: vi.fn() };
  return { handlers, proc, server, scheduler, finishClose: () => closeCb?.() };
}

describe("installShutdownHandlers", () => {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it(`${signal} stops the scheduler, closes the server and exits 0`, () => {
      const f = fakes();
      installShutdownHandlers({
        server: f.server as never,
        scheduler: f.scheduler,
        proc: f.proc,
        log: () => undefined,
      });
      f.handlers.get(signal)!();
      expect(f.scheduler.stop).toHaveBeenCalledTimes(1);
      expect(f.server.close).toHaveBeenCalledTimes(1);
      // Long-lived SSE streams would hold close() open; they are dropped.
      expect(f.server.closeAllConnections).toHaveBeenCalledTimes(1);
      expect(f.proc.exit).not.toHaveBeenCalled();
      f.finishClose();
      expect(f.proc.exit).toHaveBeenCalledWith(0);
    });
  }

  it("ignores a second signal while already shutting down", () => {
    const f = fakes();
    installShutdownHandlers({ server: f.server as never, scheduler: f.scheduler, proc: f.proc, log: () => undefined });
    f.handlers.get("SIGTERM")!();
    f.handlers.get("SIGINT")!();
    expect(f.scheduler.stop).toHaveBeenCalledTimes(1);
    expect(f.server.close).toHaveBeenCalledTimes(1);
  });

  it("force-exits if close() never completes", () => {
    vi.useFakeTimers();
    try {
      const f = fakes();
      installShutdownHandlers({
        server: f.server as never,
        scheduler: f.scheduler,
        proc: f.proc,
        log: () => undefined,
        forceExitMs: 1000,
      });
      f.handlers.get("SIGTERM")!();
      vi.advanceTimersByTime(1000);
      expect(f.proc.exit).toHaveBeenCalledWith(0);
    } finally {
      vi.useRealTimers();
    }
  });

  // Fix round F1 (M4): builds and CLI chat runs are aborted and awaited
  // (bounded) BEFORE the process exits, so no agent process group or temp
  // MCP config outlives the server.
  it("runs the drain hook and waits for it before exiting", async () => {
    const f = fakes();
    let release!: () => void;
    const drain = vi.fn(() => new Promise<void>((r) => (release = r)));
    installShutdownHandlers({ server: f.server as never, scheduler: f.scheduler, proc: f.proc, log: () => undefined, drain, drainTimeoutMs: 5000, forceExitMs: 10_000 });
    f.handlers.get("SIGTERM")!();
    expect(drain).toHaveBeenCalledTimes(1);
    f.finishClose();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.proc.exit).not.toHaveBeenCalled();
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.proc.exit).toHaveBeenCalledWith(0);
  });

  it("does not wait for a drain hook longer than drainTimeoutMs", async () => {
    const f = fakes();
    installShutdownHandlers({
      server: f.server as never,
      scheduler: f.scheduler,
      proc: f.proc,
      log: () => undefined,
      drain: () => new Promise<void>(() => undefined),
      drainTimeoutMs: 50,
      forceExitMs: 10_000,
    });
    f.handlers.get("SIGINT")!();
    f.finishClose();
    await new Promise((r) => setTimeout(r, 150));
    expect(f.proc.exit).toHaveBeenCalledWith(0);
  });
});
