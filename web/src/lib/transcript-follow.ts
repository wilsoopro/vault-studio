/**
 * web/src/lib/transcript-follow.ts — whether a chat transcript keeps its
 * newest message in view ("following") or the reader has taken over
 * ("released"). Pure, so it is unit-tested without a DOM; the DOM side is
 * components/useTranscriptFollow.ts.
 *
 * Follow is released by the reader, never by position alone: while a reply
 * streams, the content grows a moment before the view catches up, so "not at
 * the end" is briefly true on every chunk. Only a view that moves UP and out
 * of the end band during a reader gesture (wheel, scroll keys, a touch, a
 * scrollbar or text-selection drag) lets go. The app's own scrolling only
 * ever moves down to the end, so it can never release follow by accident.
 * Coming back to the end follows again.
 *
 * The state machine follows the one in t3code (MIT, pingdotgg/t3code,
 * apps/web/src/components/chat/timelineViewport.ts); no code is copied.
 */

/** Within this many pixels of the bottom counts as "at the end" (zoom rounding, sub-pixel layout). */
export const END_THRESHOLD_PX = 16;

export type FollowState =
  | { readonly mode: "following" }
  /** atEnd: the reader let go but the view has not left the end yet. */
  | { readonly mode: "released"; readonly atEnd: boolean };

export type FollowEvent =
  /** A reader gesture moved the view up: stop following. */
  | { readonly type: "navigated" }
  /** Follow again (Jump to latest, or the user just sent a message). */
  | { readonly type: "followEnd" }
  /** The view reached the end. */
  | { readonly type: "reachedEnd" }
  /** The view left the end. */
  | { readonly type: "leftEnd" };

export const FOLLOWING: FollowState = { mode: "following" };

export function nextFollow(state: FollowState, event: FollowEvent): FollowState {
  switch (event.type) {
    case "navigated":
      return state.mode === "released" ? state : { mode: "released", atEnd: true };
    case "followEnd":
      return FOLLOWING;
    case "reachedEnd":
      // A release that has not left the end yet stays released, so the
      // gesture that started it cannot re-arm follow before the view moves.
      return state.mode === "released" && !state.atEnd ? FOLLOWING : state;
    case "leftEnd":
      return state.mode === "released" && state.atEnd ? { mode: "released", atEnd: false } : state;
  }
}

/** The scroll metrics every check here needs (an HTMLElement has all three). */
export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

/** Pixels between the bottom of the view and the end of the content (never negative). */
export function distanceFromEnd(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.clientHeight - m.scrollTop);
}

export function isAtEnd(m: ScrollMetrics): boolean {
  return distanceFromEnd(m) <= END_THRESHOLD_PX;
}

/**
 * Whether a scroll moved the view up (from `previousTop`) and out of the end
 * band: the only scroll that may release follow, and only during a gesture.
 * The 1 px slack ignores sub-pixel jitter.
 */
export function movedUpOutOfEnd(previousTop: number, m: ScrollMetrics): boolean {
  return m.scrollTop < previousTop - 1 && !isAtEnd(m);
}
