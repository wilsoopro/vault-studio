/**
 * web/src/lib/transcript-follow.test.ts — the follow rules the chat
 * transcript scrolls by (components/useTranscriptFollow.ts applies them).
 */
import { describe, expect, it } from "vitest";
import {
  END_THRESHOLD_PX,
  FOLLOWING,
  MAX_REMEMBERED_POSITIONS,
  distanceFromEnd,
  isAtEnd,
  movedUpOutOfEnd,
  nextFollow,
  pageDistance,
  recallPosition,
  rememberPosition,
  type FollowState,
} from "./transcript-follow";

const view = (scrollTop: number, scrollHeight = 2000, clientHeight = 500) => ({ scrollTop, scrollHeight, clientHeight });

describe("nextFollow", () => {
  it("a reader gesture releases follow, and leaving the end marks it", () => {
    const released = nextFollow(FOLLOWING, { type: "navigated" });
    expect(released).toEqual({ mode: "released", atEnd: true });
    expect(nextFollow(released, { type: "leftEnd" })).toEqual({ mode: "released", atEnd: false });
  });

  it("coming back to the end follows again", () => {
    const away: FollowState = { mode: "released", atEnd: false };
    expect(nextFollow(away, { type: "reachedEnd" })).toBe(FOLLOWING);
  });

  it("a release that has not left the end yet cannot re-arm itself", () => {
    const justReleased: FollowState = { mode: "released", atEnd: true };
    expect(nextFollow(justReleased, { type: "reachedEnd" })).toBe(justReleased);
  });

  it("while following, leaving or reaching the end changes nothing (a chunk lands before the pin)", () => {
    expect(nextFollow(FOLLOWING, { type: "leftEnd" })).toBe(FOLLOWING);
    expect(nextFollow(FOLLOWING, { type: "reachedEnd" })).toBe(FOLLOWING);
  });

  it("Jump to latest or a sent message follows from any state", () => {
    expect(nextFollow({ mode: "released", atEnd: false }, { type: "followEnd" })).toBe(FOLLOWING);
    expect(nextFollow({ mode: "released", atEnd: true }, { type: "followEnd" })).toBe(FOLLOWING);
  });

  it("a second gesture while released keeps the same state", () => {
    const away: FollowState = { mode: "released", atEnd: false };
    expect(nextFollow(away, { type: "navigated" })).toBe(away);
  });
});

describe("scroll metrics", () => {
  it("measures the distance to the end and never goes negative", () => {
    expect(distanceFromEnd(view(1500))).toBe(0);
    expect(distanceFromEnd(view(1000))).toBe(500);
    expect(distanceFromEnd(view(1600))).toBe(0); // overscrolled (elastic) views clamp to 0
    expect(distanceFromEnd(view(0, 300, 500))).toBe(0); // content shorter than the view
  });

  it("counts the end band as the end", () => {
    expect(isAtEnd(view(1500 - END_THRESHOLD_PX))).toBe(true);
    expect(isAtEnd(view(1500 - END_THRESHOLD_PX - 1))).toBe(false);
  });

  it("only an upward move out of the end band can release follow", () => {
    expect(movedUpOutOfEnd(1500, view(1200))).toBe(true);
    expect(movedUpOutOfEnd(1500, view(1495))).toBe(false); // still inside the end band
    expect(movedUpOutOfEnd(1200, view(1300))).toBe(false); // moved down (the app's own pin)
    expect(movedUpOutOfEnd(1200, view(1199.5))).toBe(false); // sub-pixel jitter
  });

  it("a page keeps about two lines of overlap, and is never tiny", () => {
    expect(pageDistance(500)).toBe(452);
    expect(pageDistance(60)).toBe(40);
  });
});

describe("remembered positions", () => {
  it("returns where each chat was left", () => {
    rememberPosition("chat-a", { top: 120, following: false });
    rememberPosition("chat-b", { top: 0, following: true });
    expect(recallPosition("chat-a")).toEqual({ top: 120, following: false });
    expect(recallPosition("chat-b")).toEqual({ top: 0, following: true });
    expect(recallPosition("never-shown")).toBeUndefined();
  });

  it("keeps only the most recently left chats", () => {
    for (let i = 0; i <= MAX_REMEMBERED_POSITIONS; i++) rememberPosition(`cap-${i}`, { top: i, following: false });
    expect(recallPosition("cap-0")).toBeUndefined();
    expect(recallPosition(`cap-${MAX_REMEMBERED_POSITIONS}`)).toEqual({ top: MAX_REMEMBERED_POSITIONS, following: false });
    // Leaving a chat again makes it the newest, so it survives the next trim.
    rememberPosition("cap-1", { top: 1, following: false });
    rememberPosition("cap-extra", { top: 0, following: true });
    expect(recallPosition("cap-1")).toBeDefined();
    expect(recallPosition("cap-2")).toBeUndefined();
  });
});
