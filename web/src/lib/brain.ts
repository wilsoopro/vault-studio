/**
 * web/src/lib/brain.ts — wave 2 (#5) helpers for the Vault Brain view.
 *
 * Search snippets are file text, so they are NEVER turned into HTML: the
 * highlighter returns plain text parts and the view renders each one as a
 * text node (a <mark> element for matches). The query is matched literally.
 */
export interface HighlightPart {
  text: string;
  mark: boolean;
}

/** Split `text` around case-insensitive literal matches of `q`. */
export function highlightParts(text: string, q: string): HighlightPart[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return [{ text, mark: false }];
  const hay = text.toLowerCase();
  const out: HighlightPart[] = [];
  let pos = 0;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, pos)) {
    if (at > pos) out.push({ text: text.slice(pos, at), mark: false });
    out.push({ text: text.slice(at, at + needle.length), mark: true });
    pos = at + needle.length;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), mark: false });
  return out;
}

/** "today", "1 day ago", "12 days ago", or "—". */
export function ageLabel(ageDays: number | null): string {
  if (ageDays === null) return "—";
  if (ageDays <= 0) return "today";
  return ageDays === 1 ? "1 day ago" : `${ageDays} days ago`;
}
