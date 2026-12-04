/**
 * web/src/lib/wave2.test.ts — wave 2 view helpers: the Home inbox filter
 * chips and counts, the Brief summary for the Home card, and the Brain
 * search highlighter (which must never build HTML from file text).
 */
import { describe, it, expect } from "vitest";
import type { BriefItem, InboxItem } from "@shared/types";
import { briefSummary, filterInbox, inboxCounts } from "./inbox";
import { highlightParts } from "./brain";
import { renderMarkdown } from "./markdown";

describe("review MAJOR 2: markdown never loads a remote image", () => {
  it("renders an image as a plain link (no <img>), and an unsafe image URL as text", () => {
    const html = renderMarkdown("Look ![a pixel](https://tracker.example/p.png?d=1) and ![x](javascript:alert(1))");
    expect(html).not.toContain("<img");
    expect(html).toContain('href="https://tracker.example/p.png?d=1"');
    expect(html).toContain("a pixel");
    expect(html).not.toContain("javascript:");
    const raw = renderMarkdown('<img src="https://tracker.example/q.png">');
    expect(raw).not.toContain("<img");
  });
});

const row = (source: InboxItem["source"], n: number, extra: Partial<InboxItem> = {}): InboxItem => ({ id: `${source}:${n}`, source, origin: "note", title: `t${n}`, raw: `t${n}`, ...extra });

describe("inbox helpers", () => {
  const items = [row("email", 1), row("slack", 2, { mentions: 2 }), row("slack", 3, { mentions: 0 }), row("asana", 4), row("other", 5)];
  it("counts per chip, with mentions as their own chip", () => {
    expect(inboxCounts(items)).toEqual({ all: 5, email: 1, slack: 2, mentions: 1, asana: 1, other: 1 });
  });
  it("filters by chip", () => {
    expect(filterInbox(items, "all")).toHaveLength(5);
    expect(filterInbox(items, "slack").map((i) => i.id)).toEqual(["slack:2", "slack:3"]);
    expect(filterInbox(items, "mentions").map((i) => i.id)).toEqual(["slack:2"]);
    expect(filterInbox(items, "asana").map((i) => i.id)).toEqual(["asana:4"]);
  });
});

describe("briefSummary", () => {
  it("counts needs-action / FYI / drafts / sent and lists the first needs-action items", () => {
    const it = (n: number, category: BriefItem["category"], extra: Partial<BriefItem> = {}): BriefItem => ({ id: `i${n}`, category, from: `F${n}`, fromAddress: "", subject: `S${n}`, received: "", note: "", suspicious: false, ...extra });
    const s = briefSummary([it(1, "needs-action", { draft: "d" }), it(2, "fyi"), it(3, "needs-action", { draft: "d", sent: { at: 1, ok: true, channel: "#c", detail: "" } }), it(4, "needs-action")], 2);
    expect(s).toMatchObject({ needsAction: 3, fyi: 1, drafts: 2, sent: 1 });
    expect(s.top.map((i) => i.id)).toEqual(["i1", "i3"]);
  });
});

describe("highlightParts", () => {
  it("splits case-insensitively into marked and plain text parts (no HTML)", () => {
    expect(highlightParts("The Pipeline and pipeline", "pipeline")).toEqual([
      { text: "The ", mark: false },
      { text: "Pipeline", mark: true },
      { text: " and ", mark: false },
      { text: "pipeline", mark: true },
    ]);
    expect(highlightParts("<b>x</b>", "x")).toEqual([
      { text: "<b>", mark: false },
      { text: "x", mark: true },
      { text: "</b>", mark: false },
    ]);
    expect(highlightParts("a.b", ".")).toEqual([
      { text: "a", mark: false },
      { text: ".", mark: true },
      { text: "b", mark: false },
    ]);
    expect(highlightParts("abc", "")).toEqual([{ text: "abc", mark: false }]);
  });
});
