/**
 * web/src/lib/transcript-follow.test.ts — the follow rules the chat
 * transcript scrolls by (components/useTranscriptFollow.ts applies them).
 */
import { describe, expect, it } from "vitest";
import { END_THRESHOLD_PX, FOLLOWING, distanceFromEnd, isAtEnd, movedUpOutOfEnd, nextFollow, type FollowState } from "./transcript-follow";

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
});
