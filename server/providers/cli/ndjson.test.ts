/**
 * server/providers/cli/ndjson.test.ts — the tolerant NDJSON parser: lines
 * split across chunks (and mid UTF-8 character), CRLF, blank lines, non-JSON
 * and non-object lines as text, an unterminated final line, over-long lines.
 */
import { describe, it, expect } from "vitest";
import { NdjsonParser, type NdjsonLine } from "./ndjson.js";

const json = (value: Record<string, unknown>): NdjsonLine => ({ kind: "json", value });
const text = (t: string): NdjsonLine => ({ kind: "text", text: t });

describe("NdjsonParser", () => {
  it("joins a line split across chunks and emits only complete lines", () => {
    const p = new NdjsonParser();
    expect(p.push('{"type":"a",')).toEqual([]);
    expect(p.push('"n":1}\n{"type"')).toEqual([json({ type: "a", n: 1 })]);
    expect(p.push(':"b"}\n')).toEqual([json({ type: "b" })]);
    expect(p.end()).toEqual([]);
  });

  it("decodes a multi-byte character split between two Buffer chunks", () => {
    const p = new NdjsonParser();
    const bytes = Buffer.from('{"t":"héllo ✓"}\n', "utf8");
    const cut = bytes.indexOf(0xe2) + 1; // inside the 3-byte check mark
    expect(p.push(bytes.subarray(0, cut))).toEqual([]);
    expect(p.push(bytes.subarray(cut))).toEqual([json({ t: "héllo ✓" })]);
  });

  it("tolerates CRLF, blank lines, non-JSON text and non-object JSON", () => {
    const p = new NdjsonParser();
    const out = p.push('{"a":1}\r\n\r\n   \nWarning: banner\n42\n[1,2]\n{broken\n');
    expect(out).toEqual([json({ a: 1 }), text("Warning: banner"), text("42"), text("[1,2]"), text("{broken")]);
  });

  it("flushes an unterminated final line on end()", () => {
    const p = new NdjsonParser();
    expect(p.push('{"x":true}')).toEqual([]);
    expect(p.end()).toEqual([json({ x: true })]);
    const q = new NdjsonParser();
    q.push('{"type":"partial');
    expect(q.end()).toEqual([text('{"type":"partial')]);
  });

  it("cuts an over-long line instead of buffering it without bound", () => {
    const p = new NdjsonParser({ maxLineBytes: 16 });
    const out = p.push("x".repeat(40));
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(text(`${"x".repeat(16)} [line truncated]`));
    // The rest of that line is discarded; the next line parses normally.
    expect(p.push("yyyy\n{\"ok\":1}\n")).toEqual([json({ ok: 1 })]);
  });
});
