/**
 * server/chat-hub.test.ts — review round 2 fixes to the multiplexed SSE hub.
 *
 * Drives ChatHub directly with a fake Response (write/on) so ring overflow and
 * the grace-window GC can be exercised deterministically:
 *  - Fix 2: a reconnect whose Last-Event-ID is older than the oldest buffered
 *    frame (the 256-frame ring overflowed) or that targets a stream the hub no
 *    longer knows gets a `resync` event instead of a partial replay.
 *  - Fix 3: a stream id that subscribes but never connects is GC'd after the
 *    grace window instead of living (and buffering every broadcast) forever.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import type { Response } from "express";
import { ChatHub } from "./index.js";

/** A minimal stand-in for an Express SSE response: records writes, holds `close`. */
function fakeRes(): { res: Response; written: string[]; close: () => void } {
  const written: string[] = [];
  let onClose: (() => void) | undefined;
  const res = {
    write: (chunk: string) => {
      written.push(chunk);
      return true;
    },
    on: (event: string, cb: () => void) => {
      if (event === "close") onClose = cb;
      return res;
    },
  } as unknown as Response;
  return { res, written, close: () => onClose?.() };
}

/** The ids of the enveloped data frames in a list of writes. */
function frameIds(written: string[]): number[] {
  return written.flatMap((w) => {
    const m = /^id: (\d+)$/m.exec(w);
    return m ? [Number(m[1])] : [];
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ChatHub resync (fix 2)", () => {
  it("replays normally when Last-Event-ID is still inside the buffer", () => {
    const hub = new ChatHub();
    const first = fakeRes();
    hub.connect("s", first.res);
    hub.subscribe("s", "sess");
    for (let i = 0; i < 10; i++) hub.broadcast("sess", { type: "text", delta: String(i) });
    first.close();

    const again = fakeRes();
    hub.connect("s", again.res, 7);
    expect(again.written.some((w) => w.startsWith("event: resync"))).toBe(false);
    expect(frameIds(again.written)).toEqual([8, 9, 10]);
  });

  it("sends resync (and no partial replay) when Last-Event-ID predates the oldest buffered frame", () => {
    const hub = new ChatHub();
    const first = fakeRes();
    hub.connect("s", first.res);
    hub.subscribe("s", "sess");
    // Overflow the ring: ids 1..300, of which only the newest 256 are kept.
    const total = ChatHub.BUFFER_LIMIT + 44;
    for (let i = 0; i < total; i++) hub.broadcast("sess", { type: "text", delta: "x" });
    first.close();

    // The client last saw id 5; ids 6..44 were evicted, so replay would silently
    // skip them. The hub must ask for a resync instead.
    const again = fakeRes();
    hub.connect("s", again.res, 5);
    const resync = again.written.find((w) => w.startsWith("event: resync"));
    expect(resync).toBeDefined();
    expect(JSON.parse(resync!.split("\ndata: ")[1]!.trim())).toEqual({ sessions: ["sess"] });
    expect(frameIds(again.written)).toEqual([]);

    // A client exactly at the eviction edge (saw 44, needs 45 = oldest kept) is
    // still replayable.
    const edge = fakeRes();
    hub.connect("s", edge.res, 44);
    expect(edge.written.some((w) => w.startsWith("event: resync"))).toBe(false);
    expect(frameIds(edge.written)[0]).toBe(45);
  });

  it("sends resync when a reconnect targets a stream the hub no longer knows (restart / GC)", () => {
    const hub = new ChatHub();
    const res = fakeRes();
    hub.connect("never-seen", res.res, 42);
    expect(res.written.some((w) => w.startsWith("event: resync"))).toBe(true);
  });

  it("sends resync when the buffer was re-created behind the client's position", () => {
    const hub = new ChatHub();
    // A subscribe re-creates the stream's state (fresh numbering from 1) before
    // the EventSource reconnects carrying an id from the previous incarnation.
    hub.subscribe("s", "sess");
    const res = fakeRes();
    hub.connect("s", res.res, 42);
    expect(res.written.some((w) => w.startsWith("event: resync"))).toBe(true);
  });

  it("does not resync a first connect (no Last-Event-ID)", () => {
    const hub = new ChatHub();
    const res = fakeRes();
    hub.connect("fresh", res.res);
    expect(res.written).toEqual([]);
  });
});

describe("ChatHub GC of never-connected streams (fix 3)", () => {
  it("expires a stream that subscribed but never connected", () => {
    vi.useFakeTimers();
    const hub = new ChatHub();
    hub.subscribe("orphan", "sess");
    expect(hub.hasStream("orphan")).toBe(true);
    // Broadcasts keep landing in its buffer while it exists.
    hub.broadcast("sess", { type: "text", delta: "x" });
    vi.advanceTimersByTime(ChatHub.GRACE_MS - 1);
    expect(hub.hasStream("orphan")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(hub.hasStream("orphan")).toBe(false);
  });

  it("keeps a subscribed stream once it connects, then GCs it after it disconnects", () => {
    vi.useFakeTimers();
    const hub = new ChatHub();
    hub.subscribe("tab", "sess");
    const res = fakeRes();
    hub.connect("tab", res.res);
    vi.advanceTimersByTime(ChatHub.GRACE_MS * 2);
    expect(hub.hasStream("tab")).toBe(true); // live: never GC'd

    res.close();
    vi.advanceTimersByTime(ChatHub.GRACE_MS);
    expect(hub.hasStream("tab")).toBe(false);
  });
});
