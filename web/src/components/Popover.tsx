/**
 * web/src/components/Popover.tsx — the composer menus' shell (design
 * 2026-12-11, D3): a panel anchored to its chip on desktop and a bottom sheet
 * under PHONE_SHEET_MAX_WIDTH.
 *
 * It uses the HTML `popover` attribute, so the panel is drawn in the top
 * layer, above the panes, the transcript and the Jarvis orb, and the browser
 * closes it on an outside click (light dismiss) without code here. The
 * attribute is in every engine since January 2025 (web.dev/blog/popover-baseline);
 * where `showPopover` is missing the panel is a fixed element instead and
 * this component closes it on an outside press itself. Escape is handled
 * here in both cases, so the composer can put the cursor back in the box.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

/** Below this window width the panel is a bottom sheet. */
export const PHONE_SHEET_MAX_WIDTH = 640;
/** Room kept between the panel and the window edges. */
const EDGE = 8;
/** Gap between the chip and the panel. */
const GAP = 6;
/** A taller panel is harder to scan than a scrolled one. */
const MAX_PANEL_HEIGHT = 600;

/** escape: Escape was pressed; dismiss: an outside click; done: the sheet's Done button. */
export type PopoverCloseReason = "escape" | "dismiss" | "done";

type Placement = { sheet: true } | { sheet: false; left: number; bottom?: number; top?: number; maxHeight: number; width: number };

function placeFor(anchor: HTMLElement | null, width: number): Placement {
  if (typeof window === "undefined" || window.innerWidth < PHONE_SHEET_MAX_WIDTH || !anchor) return { sheet: true };
  const r = anchor.getBoundingClientRect();
  const w = Math.min(width, window.innerWidth - EDGE * 2);
  const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - w - EDGE));
  const above = r.top - GAP - EDGE;
  const below = window.innerHeight - r.bottom - GAP - EDGE;
  // The composer sits at the bottom, so the panel opens upwards unless there is clearly more room below.
  return above >= Math.min(320, below)
    ? { sheet: false, left, bottom: window.innerHeight - r.top + GAP, maxHeight: Math.min(above, MAX_PANEL_HEIGHT), width: w }
    : { sheet: false, left, top: r.bottom + GAP, maxHeight: Math.min(below, MAX_PANEL_HEIGHT), width: w };
}

export function Popover({
  open,
  onClose,
  anchor,
  label,
  testId,
  width = 360,
  sheetTitle,
  className,
  onKeyDown,
  children,
}: {
  open: boolean;
  onClose: (reason: PopoverCloseReason) => void;
  /** The chip it opens from: placement, and a press on it is not an outside press. */
  anchor: RefObject<HTMLElement | null>;
  label: string;
  testId: string;
  /** Desktop width in px (capped by the window). */
  width?: number;
  /** The phone sheet's heading. */
  sheetTitle?: string;
  className?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Placement>(() => placeFor(anchor.current, width));
  const native = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const reposition = useCallback(() => setPlace(placeFor(anchor.current, width)), [anchor, width]);

  // Into the top layer as soon as it mounts; out of it when it unmounts.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    reposition();
    native.current = typeof el.showPopover === "function";
    if (native.current && !el.matches(":popover-open")) {
      try {
        el.showPopover();
      } catch {
        native.current = false;
      }
    }
    const first = el.querySelector<HTMLElement>("[data-autofocus]") ?? el;
    first.focus({ preventScroll: true });
  }, [open, reposition]);

  // Follow the chip while the window resizes or the page scrolls under it.
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const onMove = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(reposition);
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open, reposition]);

  // Without the popover attribute: an outside press closes it (a press on the chip toggles it there).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (native.current) return;
      const t = e.target as Node | null;
      if (!t || ref.current?.contains(t) || anchor.current?.contains(t)) return;
      closeRef.current("dismiss");
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, anchor]);

  if (!open) return null;
  const style = place.sheet
    ? undefined
    : { left: place.left, width: place.width, maxHeight: place.maxHeight, ...(place.bottom !== undefined ? { bottom: place.bottom } : { top: place.top }) };
  return (
    <div
      ref={ref}
      popover="auto"
      role="dialog"
      aria-label={label}
      data-testid={testId}
      data-sheet={place.sheet ? "true" : undefined}
      tabIndex={-1}
      className={`vs-popover${className ? ` ${className}` : ""}`}
      style={style}
      // The browser closed it (an outside click): tell the owner, which unmounts it.
      onToggle={(e) => {
        if (e.newState === "closed") closeRef.current("dismiss");
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          closeRef.current("escape");
          return;
        }
        onKeyDown?.(e);
      }}
    >
      {place.sheet && (
        <div className="vs-popover-sheet-head">
          <span className="vs-popover-grip" aria-hidden="true" />
          <strong>{sheetTitle ?? label}</strong>
          <button type="button" className="vs-popover-done" data-testid={`${testId}-done`} onClick={() => closeRef.current("done")}>
            Done
          </button>
        </div>
      )}
      {children}
    </div>
  );
}
