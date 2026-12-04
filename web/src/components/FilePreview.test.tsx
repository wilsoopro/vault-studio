/**
 * web/src/components/FilePreview.test.tsx — the shared preview (S4): an
 * image renders an <img> (its bytes arrive later as an object URL), a .md
 * file renders as sanitised markdown, other text as text, an SVG never as an
 * image, and any other binary as "No preview" with a Download link.
 * Rendered with react-dom/server (node).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { downloadHref, FilePreview, previewKind, type PreviewFile } from "./FilePreview";

const base: PreviewFile = { path: "x", size: 10, mtime: 0, raw: "/api/files/raw?root=abc&path=x" };
const render = (f: Partial<PreviewFile>) => renderToStaticMarkup(<FilePreview theme="dark" file={{ ...base, ...f }} />);

describe("FilePreview", () => {
  it("renders an <img> for a png (read API: binary), and no text", () => {
    const html = render({ path: "shots/pic.png", binary: true });
    expect(html).toMatch(/<img[^>]*data-testid="file-preview-image"/);
    expect(html).toContain('alt="pic.png"');
    expect(html).not.toContain("files-preview-text");
    expect(html).not.toContain("file-preview-download");
  });

  it("renders markdown for a .md file, with raw HTML escaped", () => {
    const html = render({ path: "notes/a.md", binary: false, text: "# Title\n\n**bold** <script>alert(1)</script>", truncated: false });
    expect(html).toContain('data-testid="file-preview-markdown"');
    expect(html).toMatch(/<h1[^>]*>Title<\/h1>/);
    expect(html).toContain("<strong>bold</strong>");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
  });

  it("shows plain text as text, and an SVG as text, never as an image", () => {
    expect(render({ path: "a.txt", binary: false, text: "<b>hi</b>", truncated: false })).toContain('data-testid="files-preview-text">&lt;b&gt;hi&lt;/b&gt;</pre>');
    const svg = render({ path: "logo.svg", binary: false, text: "<svg/>", truncated: false });
    expect(svg).not.toContain("<img");
    expect(svg).toContain("files-preview-text");
    expect(previewKind("logo.svg", { mime: "text/plain; charset=utf-8" })).toBe("text");
  });

  it("offers Download for any other binary file, and says when a file is gone", () => {
    const html = render({ path: "pkg/out.zip", binary: true });
    expect(html).toContain('data-testid="files-preview-binary"');
    expect(html).toContain("No preview");
    expect(html).toContain(`href="${downloadHref(base.raw!).replace(/&/g, "&amp;")}"`);
    expect(html).toContain('download="out.zip"');
    expect(render({ path: "gone.png", missing: true })).toContain('data-testid="file-preview-missing"');
    expect(render({ path: "gone.png", missing: true })).not.toContain("<img");
  });

  it("picks the kind from the name, the read verdict and the served type", () => {
    expect(previewKind("a.JPEG")).toBe("image");
    expect(previewKind("a.webp", { binary: true })).toBe("image");
    expect(previewKind("a.md")).toBe("markdown");
    expect(previewKind("a.md", { binary: true })).toBe("other");
    expect(previewKind("a.json", { mime: "application/json; charset=utf-8" })).toBe("text");
    expect(previewKind("a.pdf", { mime: "application/pdf" })).toBe("other");
    expect(downloadHref("/api/artifacts/raw?id=1")).toBe("/api/artifacts/raw?id=1&download=1");
  });
});
