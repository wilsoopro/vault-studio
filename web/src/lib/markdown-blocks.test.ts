/**
 * web/src/lib/markdown-blocks.test.ts — chat window UX: a reply is rendered
 * block by block, and that must look exactly like rendering it whole.
 */
import { describe, expect, it } from "vitest";
import { markdownBlocks, renderMarkdown } from "./markdown";

const SAMPLE = [
  "# Plan",
  "",
  "First paragraph with **bold**, `code` and a [link](https://example.com).",
  "A second line in the same paragraph.",
  "",
  "- one",
  "- two",
  "",
  "  still the second item",
  "",
  "1. first",
  "2. second",
  "",
  "```ts",
  "const x = 1;",
  "",
  "const y = 2;",
  "```",
  "",
  "> a quote",
  "> over two lines",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "Title",
  "-----",
  "",
  "---",
  "",
  "<b>raw html</b> stays escaped",
  "",
  "Last paragraph.",
].join("\n");

describe("markdownBlocks", () => {
  it("the blocks add up to the source", () => {
    const blocks = markdownBlocks(SAMPLE);
    expect(blocks.length).toBeGreaterThan(8);
    expect(blocks.join("")).toBe(SAMPLE);
  });

  it("rendering the blocks one by one gives the same HTML as rendering the whole text", () => {
    expect(markdownBlocks(SAMPLE).map(renderMarkdown).join("")).toBe(renderMarkdown(SAMPLE));
  });

  it("every prefix of a streamed reply renders the same block by block as whole", () => {
    // A reply arrives a few characters at a time: each step must match.
    for (let end = 1; end <= SAMPLE.length; end += 7) {
      const partial = SAMPLE.slice(0, end);
      expect(markdownBlocks(partial).map(renderMarkdown).join("")).toBe(renderMarkdown(partial));
    }
  });

  it("an unclosed code fence is one block that runs to the end", () => {
    const blocks = markdownBlocks("Intro.\n\n```js\nconst a = 1;\nconst b");
    expect(blocks).toEqual(["Intro.\n\n", "```js\nconst a = 1;\nconst b"]);
  });

  it("a link reference definition keeps the text in one block", () => {
    const text = "See [the docs][d].\n\nMore text.\n\n[d]: https://example.com/docs";
    expect(markdownBlocks(text)).toEqual([text]);
  });

  it("an empty text is one empty block, and Windows line endings fall back to one block", () => {
    expect(markdownBlocks("").join("")).toBe("");
    expect(markdownBlocks("a\r\n\r\nb")).toEqual(["a\r\n\r\nb"]);
  });
});
