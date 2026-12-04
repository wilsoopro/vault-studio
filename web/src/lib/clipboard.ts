/**
 * web/src/lib/clipboard.ts — copy text, with a fallback for insecure origins.
 *
 * navigator.clipboard only exists in a secure context (https or localhost), so
 * on a plain-HTTP LAN address (a phone reaching the dev box) it is undefined.
 * There we fall back to the legacy path: select a hidden, read-only textarea
 * and run document.execCommand("copy"). It is deprecated but still supported
 * by every current browser for exactly this case. Never throws; resolves to
 * whether the copy happened. The environment is injectable for unit tests.
 */

interface TextareaLike {
  value: string;
  style: Record<string, string> | CSSStyleDeclaration;
  setAttribute(name: string, value: string): void;
  select(): void;
  setSelectionRange(start: number, end: number): void;
}

export interface ClipboardEnv {
  clipboard: { writeText(text: string): Promise<void> } | undefined;
  document:
    | {
        activeElement: unknown;
        body: { appendChild(el: never): unknown; removeChild(el: never): unknown };
        createElement(tag: "textarea"): TextareaLike;
        execCommand(command: string): boolean;
      }
    | undefined;
}

function browserEnv(): ClipboardEnv {
  return {
    clipboard: typeof navigator !== "undefined" ? navigator.clipboard : undefined,
    document: typeof document !== "undefined" ? (document as unknown as ClipboardEnv["document"]) : undefined,
  };
}

function legacyCopy(text: string, doc: NonNullable<ClipboardEnv["document"]>): boolean {
  const previous = doc.activeElement as { focus?: () => void } | null;
  const ta = doc.createElement("textarea");
  ta.value = text;
  // Read-only + off-screen: no on-screen keyboard on phones, no layout shift.
  ta.setAttribute("readonly", "");
  ta.setAttribute("aria-hidden", "true");
  Object.assign(ta.style, { position: "fixed", top: "0", left: "-9999px", opacity: "0" });
  doc.body.appendChild(ta as never);
  try {
    ta.select();
    ta.setSelectionRange(0, text.length); // iOS ignores select() alone
    return doc.execCommand("copy");
  } catch {
    return false;
  } finally {
    doc.body.removeChild(ta as never);
    // select() moved focus to the helper; give it back to the Copy button.
    if (previous && typeof previous.focus === "function") previous.focus();
  }
}

export async function copyText(text: string, env: ClipboardEnv = browserEnv()): Promise<boolean> {
  if (env.clipboard && typeof env.clipboard.writeText === "function") {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      /* permission denied or not focused: try the legacy path below */
    }
  }
  if (!env.document) return false;
  return legacyCopy(text, env.document);
}
