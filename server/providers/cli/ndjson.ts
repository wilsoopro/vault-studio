/**
 * server/providers/cli/ndjson.ts — a tolerant NDJSON (JSON Lines) parser for
 * the stdout of agent CLIs (`claude --output-format stream-json`, `gemini -o
 * stream-json`, `codex exec --json`, `kiro-cli chat --output-format
 * stream-json`).
 *
 * Real CLI output is not clean JSONL: chunks split lines (and multi-byte UTF-8
 * characters) at arbitrary byte offsets, some CLIs print warnings or banners on
 * stdout, Windows tools end lines with CRLF, and a crashed process can leave a
 * final line with no newline. So:
 *  - bytes are decoded with a streaming decoder (a split character is held
 *    back until its remaining bytes arrive);
 *  - only complete lines are emitted; the remainder waits for the next chunk,
 *    and end() flushes it;
 *  - a line that parses to a JSON OBJECT is `json`; anything else (plain text,
 *    a bare number, an array, a broken fragment) is `text` — never a throw;
 *  - blank lines are skipped;
 *  - a line longer than `maxLineBytes` is cut (marked) instead of buffering
 *    without bound: a runaway CLI must not exhaust the server's memory.
 */
import { StringDecoder } from "node:string_decoder";

export type NdjsonLine = { kind: "json"; value: Record<string, unknown> } | { kind: "text"; text: string };

export interface NdjsonParserOptions {
  /** Longest line kept in full (default 4 MiB); longer lines are truncated and emitted as text. */
  maxLineBytes?: number;
}

const DEFAULT_MAX_LINE = 4 * 1024 * 1024;

export class NdjsonParser {
  private readonly decoder = new StringDecoder("utf8");
  private buf = "";
  /** True while discarding the tail of an over-long line (until its newline). */
  private discarding = false;
  private readonly maxLine: number;

  constructor(opts: NdjsonParserOptions = {}) {
    this.maxLine = opts.maxLineBytes ?? DEFAULT_MAX_LINE;
  }

  /** Feed a chunk; returns every line completed by it. */
  push(chunk: Buffer | string): NdjsonLine[] {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    const out: NdjsonLine[] = [];
    let start = 0;
    for (;;) {
      const nl = text.indexOf("\n", start);
      if (nl === -1) break;
      const piece = text.slice(start, nl);
      start = nl + 1;
      if (this.discarding) {
        // The rest of an over-long line ends here; it was already emitted.
        this.discarding = false;
        this.buf = "";
        continue;
      }
      this.emit(this.buf + piece, out);
      this.buf = "";
    }
    const rest = text.slice(start);
    if (!this.discarding && rest) {
      this.buf += rest;
      if (this.buf.length > this.maxLine) {
        // Emit what we have as a marked text line and drop the rest of this line.
        out.push({ kind: "text", text: `${this.buf.slice(0, this.maxLine)} [line truncated]` });
        this.buf = "";
        this.discarding = true;
      }
    }
    return out;
  }

  /** Flush a trailing line that had no newline (the process ended). */
  end(): NdjsonLine[] {
    const tail = this.decoder.end();
    const out: NdjsonLine[] = [];
    if (tail) out.push(...this.push(tail));
    if (!this.discarding && this.buf) this.emit(this.buf, out);
    this.buf = "";
    this.discarding = false;
    return out;
  }

  private emit(raw: string, out: NdjsonLine[]): void {
    // CRLF tolerance: drop a trailing CR (and surrounding whitespace).
    const line = raw.replace(/\r$/, "").trim();
    if (!line) return;
    if (line.startsWith("{")) {
      try {
        const value: unknown = JSON.parse(line);
        if (value && typeof value === "object" && !Array.isArray(value)) {
          out.push({ kind: "json", value: value as Record<string, unknown> });
          return;
        }
      } catch {
        // Not JSON after all: fall through to text.
      }
    }
    out.push({ kind: "text", text: line });
  }
}
