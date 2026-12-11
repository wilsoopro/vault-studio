/**
 * web/src/lib/markdown.ts — markdown rendering for assistant messages.
 *
 * Security: model output is UNTRUSTED. We render markdown with `marked` but
 * (a) escape any raw HTML the model emits (no live tags), and (b) restrict link
 * hrefs to http/https/mailto/relative so a `javascript:` URL cannot execute.
 * Code blocks are highlighted best-effort with shiki after mount; if shiki is
 * unavailable the plain <pre><code> text still renders.
 */
import { Marked, type TokensList } from "marked";
import type { BundledTheme, Highlighter } from "shiki";
import { themeInfo, type ThemeId } from "./theme";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHref(href: string): string {
  const trimmed = href.trim();
  // Allow relative, http(s) and mailto; reject javascript:, data:, etc.
  if (/^(https?:|mailto:|\/|#|\.)/i.test(trimmed)) return trimmed;
  return "#";
}

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    // Escape raw HTML blocks/inline so model markup never becomes live DOM.
    html({ text }) {
      return escapeHtml(text);
    },
    /*
     * ui-themes: fenced code renders inside a `.vs-code` frame with a header
     * (language label + Copy button). Both the language and the code are
     * escaped; the language is also reduced to a safe token so it can never
     * break out of the class attribute. The Copy button is wired by event
     * delegation in <Markdown> (no inline handlers: the HTML is a string).
     * highlightCodeBlocks later swaps only the inner <pre>, keeping the frame.
     */
    code({ text, lang }) {
      const safeLang = (lang ?? "").trim().split(/\s+/)[0]?.replace(/[^A-Za-z0-9_+#.-]/g, "") ?? "";
      const cls = safeLang ? ` class="language-${escapeHtml(safeLang)}"` : "";
      const label = escapeHtml(safeLang || "text");
      return (
        `<div class="vs-code"><div class="vs-code-head"><span class="vs-code-lang">${label}</span>` +
        `<button type="button" class="vs-code-copy" aria-label="Copy code">Copy</button></div>` +
        `<pre><code${cls}>${escapeHtml(text)}</code></pre></div>\n`
      );
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      const t = title ? ` title="${escapeHtml(title)}"` : "";
      // External links open in a new, opener-isolated tab.
      return `<a href="${escapeHtml(safeHref(href))}"${t} target="_blank" rel="noopener noreferrer">${text}</a>`;
    },
    /*
     * Wave 2 review (MAJOR 2): an image is NEVER loaded. Rendering `<img>`
     * from model (or mail-derived) text would fetch a URL with no click — a
     * tracking pixel, or a way to leak text into a query string. An image is
     * shown as a plain link labelled with its alt text instead (an unsafe
     * URL becomes plain text). The app's CSP (img-src 'self' data: blob:)
     * backs this up.
     */
    image({ href, text }) {
      const label = escapeHtml(text || "image");
      const safe = safeHref(href);
      if (safe === "#") return `<span class="vs-md-image">[image: ${label}]</span>`;
      return `<a class="vs-md-image" href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">[image: ${label}]</a>`;
    },
  },
});

export function renderMarkdown(src: string): string {
  return marked.parse(src, { async: false }) as string;
}

/**
 * Chat window UX: the source cut into its top-level blocks (a paragraph, a
 * list, a code fence, a table...), each with the blank lines after it. A
 * streaming reply then re-renders only its last, growing block, and every
 * finished block keeps its DOM and its code highlighting. Rendering the
 * blocks one by one gives the same HTML as rendering the whole text, with one
 * exception handled here: a link reference definition ("[x]: https://...")
 * applies across blocks, so such a text stays one block. Anything unexpected
 * (the pieces do not add up to the source) also gives one block.
 */
export function markdownBlocks(src: string): string[] {
  let tokens: TokensList;
  try {
    tokens = marked.lexer(src);
  } catch {
    return [src];
  }
  if (Object.keys(tokens.links ?? {}).length > 0) return [src];
  const blocks: string[] = [];
  for (const token of tokens) {
    const last = blocks.length - 1;
    if (token.type === "space" && last >= 0) blocks[last] += token.raw;
    else blocks.push(token.raw);
  }
  return blocks.join("") === src ? blocks : [src];
}

/* ---------------- shiki code highlighting (lazy, best-effort) -------------- */

let highlighterPromise: Promise<Highlighter> | null = null;

async function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    const { createHighlighter } = await import("shiki");
    highlighterPromise = createHighlighter({
      themes: ["github-dark", "github-light"],
      langs: ["javascript", "typescript", "tsx", "json", "bash", "python", "markdown", "html", "css"],
    });
  }
  return highlighterPromise;
}

/**
 * ui-themes: each app theme names a bundled shiki palette (THEMES[].shiki).
 * Only Dark/Light are preloaded; the others load lazily the first time they
 * are needed, so an unused theme costs no download.
 */
async function ensureShikiTheme(hl: Highlighter, name: string): Promise<string> {
  if (hl.getLoadedThemes().includes(name)) return name;
  try {
    await hl.loadTheme(name as BundledTheme);
    return name;
  } catch {
    return "github-dark"; // unknown/failed theme: keep highlighting with a preloaded one
  }
}

const LANG_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  sh: "bash",
  shell: "bash",
  py: "python",
};

/**
 * Highlight every `pre > code` inside a container. Reads the language from the
 * `language-xxx` class marked emits. Theme follows the document's data-theme.
 */
export async function highlightCodeBlocks(container: HTMLElement, theme: ThemeId): Promise<void> {
  const blocks = Array.from(container.querySelectorAll("pre > code"));
  if (blocks.length === 0) return;
  let hl: Highlighter;
  try {
    hl = await getHighlighter();
  } catch {
    return; // highlighting is best-effort
  }
  const shikiTheme = await ensureShikiTheme(hl, themeInfo(theme).shiki);
  const loaded = new Set(hl.getLoadedLanguages());
  for (const code of blocks) {
    const pre = code.parentElement as HTMLElement | null;
    if (!pre || pre.dataset["highlighted"] === "1") continue;
    const cls = Array.from(code.classList).find((c) => c.startsWith("language-"));
    let lang = cls ? cls.slice("language-".length) : "text";
    lang = LANG_ALIASES[lang] ?? lang;
    if (!loaded.has(lang)) continue; // unknown language -> leave as plain text
    try {
      const html = hl.codeToHtml(code.textContent ?? "", { lang, theme: shikiTheme });
      pre.outerHTML = html;
    } catch {
      /* leave the plain block in place */
    }
  }
}
