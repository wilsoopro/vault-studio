/**
 * web/src/lib/modalFocus.ts — focus management for the modal dialogs
 * (Settings, Automations, Lessons, Usage).
 *
 * On open focus moves into the dialog (its first control, else the dialog
 * itself); Tab and Shift+Tab wrap inside it; on close focus returns to the
 * element that opened it (when that is still in the page). The wrap logic is
 * a pure function so it is unit-tested in node.
 */
import { useEffect, type RefObject } from "react";

/** Index to focus after Tab (or Shift+Tab) from `current` (-1 = outside) among `count` controls; undefined = let the browser move. */
export function wrapFocusIndex(count: number, current: number, shift: boolean): number | undefined {
  if (count <= 0) return undefined;
  if (current < 0) return shift ? count - 1 : 0;
  if (shift && current === 0) return count - 1;
  if (!shift && current === count - 1) return 0;
  return undefined;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest("[hidden]") && el.getClientRects().length > 0);
}

export function useModalFocus(ref: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const root = ref.current;
    if (!open || !root) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!root.hasAttribute("tabindex")) root.setAttribute("tabindex", "-1");
    // Keep the card focusable but start on a real control (the heading row's first button), not the scroll container.
    const first = focusables(root)[0];
    (first ?? root).focus({ preventScroll: true });
    function onKey(e: KeyboardEvent): void {
      if (e.key !== "Tab" || !root) return;
      const items = focusables(root);
      const idx = items.indexOf(document.activeElement as HTMLElement);
      const next = wrapFocusIndex(items.length, idx, e.shiftKey);
      if (next !== undefined) {
        e.preventDefault();
        items[next]!.focus();
      } else if (items.length === 0) {
        e.preventDefault();
        root.focus();
      }
    }
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("keydown", onKey);
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [ref, open]);
}
