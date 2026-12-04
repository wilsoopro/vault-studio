/**
 * web/src/components/FilePreview.tsx — one file's preview (S4), shared by the
 * Files and Artifacts views.
 *
 *  - an image (png, jpg, gif, webp) is fetched from its raw URL with the auth
 *    cookie and shown through an object URL, revoked as soon as the file
 *    changes or the pane closes (the CSP allows img-src blob:). An SVG is
 *    never drawn as an image: the server sends it as text/plain;
 *  - a .md file is rendered by <Markdown> (lib/markdown.ts escapes raw HTML
 *    and unsafe link schemes, and never loads an image);
 *  - other text is shown as text (a <pre>), never as HTML;
 *  - anything else says "No preview" and offers Download (the raw URL with
 *    download=1, which the server sends as an attachment).
 * The text comes from the caller (Files: /files/read) or, when the caller
 * has none (Artifacts), is fetched from the raw URL; at most 512 KB is shown.
 */
import { useEffect, useState } from "react";
import type { ThemeId } from "../lib/theme";
import { Markdown } from "./cards";

/** Characters of fetched text shown at most (the Files read preview's 512 KB). */
export const PREVIEW_TEXT_MAX = 512 * 1024;
const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;
const MARKDOWN_RE = /\.(md|markdown)$/i;

export type PreviewKind = "image" | "markdown" | "text" | "other";

/** What a file is shown as. `binary` is the read API's verdict; `mime` the type /raw serves. */
export function previewKind(name: string, opts: { binary?: boolean; mime?: string } = {}): PreviewKind {
  if (IMAGE_RE.test(name)) return "image";
  if (opts.binary) return "other";
  if (MARKDOWN_RE.test(name)) return "markdown";
  if (opts.binary === false) return "text";
  if (opts.mime && /^(text\/|application\/json)/.test(opts.mime)) return "text";
  return "other";
}

export interface PreviewFile {
  path: string;
  size: number;
  mtime: number;
  /** Same-origin URL of the bytes (/api/files/raw or /api/artifacts/raw); absent when it cannot be served. */
  raw?: string;
  binary?: boolean;
  text?: string;
  truncated?: boolean;
  mime?: string;
  missing?: boolean;
}

/** "12 KB" style sizes. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function baseName(p: string): string {
  return p.split("/").pop() || p;
}

/** The raw URL with download=1 (the server answers it as an attachment). */
export function downloadHref(raw: string): string {
  return `${raw}${raw.includes("?") ? "&" : "?"}download=1`;
}

/** Fetch `url` with the cookie and hand back an object URL, revoked on change and unmount. */
function useObjectUrl(url: string | undefined): { src?: string; err?: string } {
  const [state, setState] = useState<{ src?: string; err?: string }>({});
  useEffect(() => {
    setState({});
    if (!url) return;
    const ctl = new AbortController();
    let made: string | undefined;
    fetch(url, { credentials: "include", signal: ctl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        const blob = await res.blob();
        if (ctl.signal.aborted) return;
        made = URL.createObjectURL(blob);
        setState({ src: made });
      })
      .catch((e: unknown) => {
        if (!ctl.signal.aborted) setState({ err: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      ctl.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  return state;
}

/** Fetch `url` as text when `enabled` (cut to PREVIEW_TEXT_MAX characters). */
function useRawText(url: string | undefined, enabled: boolean): { text?: string; truncated?: boolean; err?: string } {
  const [state, setState] = useState<{ text?: string; truncated?: boolean; err?: string }>({});
  useEffect(() => {
    setState({});
    if (!url || !enabled) return;
    const ctl = new AbortController();
    fetch(url, { credentials: "include", signal: ctl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        const t = await res.text();
        if (!ctl.signal.aborted) setState({ text: t.slice(0, PREVIEW_TEXT_MAX), truncated: t.length > PREVIEW_TEXT_MAX });
      })
      .catch((e: unknown) => {
        if (!ctl.signal.aborted) setState({ err: e instanceof Error ? e.message : String(e) });
      });
    return () => ctl.abort();
  }, [url, enabled]);
  return state;
}

/** An image fetched from a raw URL (cookie auth) and shown through an object URL. */
export function RawImage({ raw, alt, className, testId }: { raw: string; alt: string; className?: string; testId?: string }) {
  const { src, err } = useObjectUrl(raw);
  if (err) return <p role="alert" className="vs-cie-err">The image could not be loaded: {err}</p>;
  // Rendered before the bytes arrive (no src yet) so the pane keeps its place.
  return <img className={className} data-testid={testId} alt={alt} src={src} hidden={!src} />;
}

function ImageBody({ file }: { file: PreviewFile }) {
  return <RawImage raw={file.raw!} alt={baseName(file.path)} className="vs-file-preview-img" testId="file-preview-image" />;
}

function TextBody({ file, kind, theme }: { file: PreviewFile; kind: "markdown" | "text"; theme: ThemeId }) {
  const fetched = useRawText(file.raw, file.text === undefined);
  const text = file.text ?? fetched.text;
  const truncated = file.text !== undefined ? file.truncated : fetched.truncated;
  if (fetched.err && file.text === undefined) return <p role="alert" className="vs-cie-err">The file could not be loaded: {fetched.err}</p>;
  if (text === undefined) return <p className="vs-home-dim">Loading…</p>;
  return (
    <>
      {kind === "markdown" ? (
        <div className="vs-file-preview-md" data-testid="file-preview-markdown">
          <Markdown text={text} theme={theme} />
        </div>
      ) : (
        <pre className="vs-files-text" data-testid="files-preview-text">{text}</pre>
      )}
      {truncated && <p className="vs-home-dim">Only the first {formatBytes(text.length)} are shown.</p>}
    </>
  );
}

/** The header and body of one file's preview (the caller draws the pane around it). */
export function FilePreview({ file, theme }: { file: PreviewFile; theme: ThemeId }) {
  const kind = previewKind(file.path, { ...(file.binary !== undefined ? { binary: file.binary } : {}), ...(file.mime ? { mime: file.mime } : {}) });
  return (
    <>
      <header className="vs-files-preview-head">
        <strong className="mono">{file.path}</strong>
        <span className="vs-home-dim">{formatBytes(file.size)} · {new Date(file.mtime).toLocaleString()}</span>
      </header>
      {file.missing ? (
        <p className="vs-home-dim" data-testid="file-preview-missing">This file is no longer there.</p>
      ) : !file.raw && (file.text === undefined || (kind !== "text" && kind !== "markdown")) ? (
        <p className="vs-home-dim" data-testid="files-preview-binary">No preview: this file cannot be opened here.</p>
      ) : kind === "image" ? (
        <ImageBody key={file.raw} file={file} />
      ) : kind === "markdown" || kind === "text" ? (
        <TextBody key={file.raw ?? file.path} file={file} kind={kind} theme={theme} />
      ) : (
        <div className="vs-file-preview-none" data-testid="files-preview-binary">
          <p className="vs-home-dim">No preview for this kind of file.</p>
          <a className="vs-btn" href={downloadHref(file.raw!)} download={baseName(file.path)} data-testid="file-preview-download">
            Download
          </a>
        </div>
      )}
    </>
  );
}
