/**
 * web/src/lib/composer-focus.ts — chat window UX: when the message box takes
 * the keyboard.
 *
 * - Typing a letter with nothing editable focused (after clicking message
 *   text, say) goes to the active pane's message box; Space still scrolls.
 * - Pasting with nothing editable focused adds the text to the end of that box.
 * - Opening a chat with a mouse click (a tab, a session row, + New chat) and
 *   picking a preset or an option chip put the cursor in the box.
 *
 * The box never takes focus from a field the user is typing in, from a
 * control reached with Tab (keyboard users keep their place), while a dialog
 * is open, or on a touch screen, where the on-screen keyboard would cover the
 * chat. The exclusion lists follow t3code's composerFocusRedirect.ts (MIT,
 * pingdotgg/t3code); no code is copied.
 */
import { isEditableTarget } from "./escape";

/** Controls whose own keys (Space, Enter, letters for type-ahead) must stay theirs. */
export const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  "select",
  "audio[controls]",
  "video[controls]",
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="slider"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[role="combobox"]',
].join(",");

/** Any open modal layer (Settings, the palette, the optimiser, a confirm dialog). */
export const MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

interface KeyLike {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly isComposing: boolean;
  readonly defaultPrevented: boolean;
  readonly target: EventTarget | null;
}

function insideMatch(target: EventTarget | null, selector: string): boolean {
  const el = target as { closest?: (s: string) => unknown } | null;
  return typeof el?.closest === "function" && el.closest(selector) !== null;
}

/** A printable key typed with nothing editable or interactive focused: it belongs in the message box. */
export function shouldTypeToFocus(e: KeyLike): boolean {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
  // One character (an emoji counts as one); Space keeps scrolling the chat.
  if ([...e.key].length !== 1 || e.key === " ") return false;
  if (isEditableTarget(e.target)) return false;
  return !insideMatch(e.target, INTERACTIVE_SELECTOR);
}

/**
 * The text of a paste that belongs in the message box: plain text pasted
 * with nothing editable focused (a paste means nothing to a button, so a
 * focused button does not block it).
 */
export function pasteTargetText(e: { readonly defaultPrevented: boolean; readonly target: EventTarget | null; readonly clipboardData: Pick<DataTransfer, "getData"> | null }): string | null {
  if (e.defaultPrevented || isEditableTarget(e.target) || !e.clipboardData) return null;
  const text = e.clipboardData.getData("text/plain");
  return text.length > 0 ? text : null;
}

/** Whether opening a chat (or picking a chip) may move the cursor into this message box. */
export function composerMayTakeFocus(input: HTMLElement): boolean {
  const doc = input.ownerDocument;
  if (doc.defaultView?.matchMedia?.("(pointer: coarse)").matches) return false;
  if (doc.querySelector(MODAL_SELECTOR)) return false;
  const active = doc.activeElement;
  if (!active || active === doc.body || active === doc.documentElement || active === input) return true;
  if (isEditableTarget(active)) return false;
  try {
    // A control reached by keyboard (Tab, arrows) shows the focus ring.
    if (active.matches(":focus-visible")) return false;
  } catch {
    /* an engine without :focus-visible: treat as a mouse click */
  }
  return true;
}

/** A pane's message box, or null (no such pane, or a locked chat that has no box). */
export function composerInput(paneId: string, doc: Document = document): HTMLTextAreaElement | null {
  return doc.querySelector<HTMLTextAreaElement>(`[data-pane-id="${CSS.escape(paneId)}"] [data-testid="composer-input"]`);
}

/** Focus the box with the cursor at the end of its text, without scrolling anything else. */
export function focusInputAtEnd(input: HTMLTextAreaElement): void {
  input.focus({ preventScroll: true });
  const end = input.value.length;
  input.setSelectionRange(end, end);
}

/** After the next render (a new draft is in the box by then), focus a pane's box at the end. */
export function focusComposerAtEnd(paneId: string, opts: { onlyIfAllowed?: boolean } = {}): void {
  requestAnimationFrame(() => {
    const input = composerInput(paneId);
    if (!input || (opts.onlyIfAllowed && !composerMayTakeFocus(input))) return;
    focusInputAtEnd(input);
  });
}
