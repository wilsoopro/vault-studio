/**
 * web/src/components/useTranscriptFollow.ts — the DOM side of transcript
 * follow; the rules are in lib/transcript-follow.ts.
 *
 * While following, the view stays pinned to the newest message as content
 * grows: a ResizeObserver watches the content column (a streamed chunk, a
 * tool card, a code block once highlighted) and the scroller itself (it
 * shrinks when the composer grows). The pin runs in the observer callback,
 * after layout and before paint, so the view never shows a frame behind.
 *
 * A reader gesture (wheel, scroll keys, touch, a scrollbar or text-selection
 * drag) that moves the view up out of the end band releases follow; reaching
 * the end again re-arms it. "Jump to latest" is wanted while released and
 * away from the end; it shows after a short delay (so it never flashes while
 * a chat opens) and hides at once.
 *
 * Only this scroller moves (scrollTop). scrollIntoView, used before, also
 * scrolls every scrollable ancestor, such as the stacked pane grid on a phone.
 */
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { FOLLOWING, distanceFromEnd, isAtEnd, movedUpOutOfEnd, nextFollow, type FollowEvent, type FollowState } from "../lib/transcript-follow";
import { prefersReducedMotion } from "../lib/motion";
import { isEditableTarget } from "../lib/escape";

const SHOW_JUMP_DELAY_MS = 150;
/** A wheel or scroll-key gesture still counts this long after its last event (smooth scrolling animates). */
const GESTURE_MS = 500;
/** After a finger lifts, momentum scrolling carries on for a while. */
const TOUCH_MOMENTUM_MS = 1200;
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

export interface TranscriptFollow {
  /** Show "Jump to latest": the reader scrolled up, away from the newest message. */
  readonly showJump: boolean;
  /** Follow again and go to the newest message (smoothly, unless reduced motion). */
  readonly jumpToLatest: () => void;
  /** Follow again and pin to the end at once (the user just sent a message). */
  readonly followEnd: () => void;
}

export function useTranscriptFollow(
  scrollRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  sessionId: string | undefined,
  /** Whether this pane is the active one: a scroll key pressed with focus on the page belongs to it. */
  isActivePane: () => boolean,
): TranscriptFollow {
  // A ref, not state: scroll events read and write it many times a second,
  // and only the pill below needs to render.
  const follow = useRef<FollowState>(FOLLOWING);
  const [showJump, setShowJump] = useState(false);
  const jumpWanted = useRef(false);
  const jumpTimer = useRef<number | undefined>(undefined);
  const activeRef = useRef(isActivePane);
  activeRef.current = isActivePane;

  const syncJump = useCallback(() => {
    const el = scrollRef.current;
    const want = el !== null && follow.current.mode === "released" && !isAtEnd(el);
    if (want === jumpWanted.current) return;
    jumpWanted.current = want;
    if (jumpTimer.current !== undefined) {
      window.clearTimeout(jumpTimer.current);
      jumpTimer.current = undefined;
    }
    if (!want) {
      setShowJump(false);
      return;
    }
    jumpTimer.current = window.setTimeout(() => {
      jumpTimer.current = undefined;
      setShowJump(true);
    }, SHOW_JUMP_DELAY_MS);
  }, [scrollRef]);

  const dispatch = useCallback((event: FollowEvent) => {
    follow.current = nextFollow(follow.current, event);
  }, []);

  const followEnd = useCallback(() => {
    dispatch({ type: "followEnd" });
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    syncJump();
  }, [dispatch, scrollRef, syncJump]);

  const jumpToLatest = useCallback(() => {
    dispatch({ type: "followEnd" });
    const el = scrollRef.current;
    // A smooth scroll only moves down, so it can never release follow; if
    // content grows meanwhile, the pin jumps the rest of the way.
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    syncJump();
  }, [dispatch, scrollRef, syncJump]);

  // Per session (the Transcript remounts its scroller for each one): start
  // following at the end, and listen for the reader taking over.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    follow.current = FOLLOWING;
    jumpWanted.current = false;
    setShowJump(false);
    el.scrollTop = el.scrollHeight;

    let lastTop = el.scrollTop;
    let gestureUntil = 0;
    let pointerHeld = false;
    let touching = false;
    const inGesture = (): boolean => pointerHeld || touching || performance.now() < gestureUntil;

    const onScroll = (): void => {
      if (follow.current.mode === "following" && inGesture() && movedUpOutOfEnd(lastTop, el)) dispatch({ type: "navigated" });
      if (follow.current.mode === "released") dispatch({ type: isAtEnd(el) ? "reachedEnd" : "leftEnd" });
      lastTop = el.scrollTop;
      syncJump();
    };
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) gestureUntil = performance.now() + GESTURE_MS; // Ctrl+wheel zooms
    };
    // Keys with focus on the page (after clicking message text) scroll the
    // last-clicked scroller, so the active pane hears them too. Only a scroll
    // that follows decides; a key that moves nothing changes nothing.
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || !SCROLL_KEYS.has(e.key)) return;
      const t = e.target;
      const inside = t instanceof Node && el.contains(t);
      const onPage = t === document.body || t === document.documentElement;
      if ((!inside && !(onPage && activeRef.current())) || isEditableTarget(t)) return;
      gestureUntil = performance.now() + GESTURE_MS;
    };
    const onPointerDown = (e: PointerEvent): void => {
      if (e.pointerType !== "touch" && e.button === 0) pointerHeld = true;
    };
    const onPointerUp = (): void => {
      pointerHeld = false;
    };
    const onTouchStart = (): void => {
      touching = true;
    };
    const onTouchEnd = (): void => {
      if (!touching) return;
      touching = false;
      gestureUntil = performance.now() + TOUCH_MOMENTUM_MS;
    };

    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            if (follow.current.mode === "following" && distanceFromEnd(el) > 0) el.scrollTop = el.scrollHeight;
            syncJump();
          })
        : undefined;
    ro?.observe(content);
    ro?.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerUp, true);
    window.addEventListener("touchend", onTouchEnd, true);
    window.addEventListener("touchcancel", onTouchEnd, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      ro?.disconnect();
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      window.removeEventListener("touchend", onTouchEnd, true);
      window.removeEventListener("touchcancel", onTouchEnd, true);
      window.removeEventListener("keydown", onKeyDown, true);
      if (jumpTimer.current !== undefined) {
        window.clearTimeout(jumpTimer.current);
        jumpTimer.current = undefined;
      }
    };
  }, [sessionId, scrollRef, contentRef, dispatch, syncJump]);

  return { showJump, jumpToLatest, followEnd };
}
