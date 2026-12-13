/**
 * web/src/components/cards.test.tsx — Fix3 (review W2 NEW 1): a shell card
 * whose command ran with no OS sandbox carries an "unconfined" badge (the
 * flag survives the SSE event and the saved turn's schemas, so a reload keeps
 * it), and the Settings approval help line says what that means. Rendered
 * with react-dom/server so it runs in node (no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ProviderMessageSchema, SHELL_UNCONFINED_NOTE, SseEventSchema } from "@shared/types";
import type { ToolItem } from "../store";
import { SHELL_ASK_LINE, SHELL_NOT_BOXED_LINE, ShellIsolationNote, shellNoteIsUrgent, ToolCallCard } from "./cards";

const shell = (extra: Partial<ToolItem> = {}): ToolItem => ({ kind: "tool", id: "t1", name: "shell", args: { command: "ls" }, result: "[exit 0]\nok", isError: false, ...extra });

describe("Fix3: the shell card's unconfined badge", () => {
  it("shows the badge (with the plain note as its tooltip) only when the result is flagged", () => {
    const html = renderToStaticMarkup(<ToolCallCard tool={shell({ unconfined: true })} />);
    expect(html).toContain('data-testid="tool-unconfined"');
    expect(html).toContain(">unconfined<");
    expect(html).toContain("the server&#x27;s environment through /proc");
    expect(renderToStaticMarkup(<ToolCallCard tool={shell()} />)).not.toContain("tool-unconfined");
  });

  it("the saved tool turn and the SSE event keep the flag (the schemas do not strip it)", () => {
    expect(ProviderMessageSchema.parse({ role: "tool", content: "[exit 0]", toolCallId: "t1", unconfined: true }).unconfined).toBe(true);
    expect(ProviderMessageSchema.parse({ role: "tool", content: "x", toolCallId: "t2" })).not.toHaveProperty("unconfined");
    const ev = SseEventSchema.parse({ type: "tool_result", id: "t1", result: "ok", isError: false, unconfined: true });
    expect(ev).toMatchObject({ type: "tool_result", unconfined: true });
  });
});

describe("Fix3: the Settings approval-mode shell isolation line", () => {
  it("says it in plain words when bwrap is missing, keeps the technical note in the Learn more fold, and waits while loading", () => {
    const none = renderToStaticMarkup(<ShellIsolationNote mode="none" />);
    expect(none).toContain(SHELL_NOT_BOXED_LINE);
    // The technical detail is still there, but only after the fold opens.
    const [before, fold] = none.split("<details");
    expect(before).not.toMatch(/bwrap|unconfined/);
    expect(fold).toContain(">Learn more</summary>");
    expect(fold).toContain("Shell isolation: bwrap missing, so commands run unconfined.");
    expect(fold).toContain(SHELL_UNCONFINED_NOTE.replace(/'/g, "&#x27;"));
    const boxed = renderToStaticMarkup(<ShellIsolationNote mode="bwrap" />);
    expect(boxed.split("<details")[0]).toContain("Commands are boxed in.");
    expect(boxed).toContain("Shell isolation: bwrap.");
    expect(renderToStaticMarkup(<ShellIsolationNote mode={undefined} />)).toBe("");
  });

  it("names No limits as the level that runs commands unasked, and does not say that of Don't ask", () => {
    const fold = renderToStaticMarkup(<ShellIsolationNote mode="none" approval="trust" />).split("<details")[1]!.replace(/&#x27;/g, "'");
    expect(fold).toContain(SHELL_ASK_LINE);
    expect(fold).toContain("In No limits a command runs without asking.");
    expect(fold).toContain("In Don't ask, Studio asks first.");
    expect(fold).not.toMatch(/In Don't ask[^.]*(without asking|unasked)/);
    expect(fold).not.toMatch(/trust and yolo/);
    // The one way a command runs unasked below No limits: approval for the chat.
    expect(fold).toContain("After Approve for this chat, later commands in that chat run without asking.");
  });

  it("is grey by default and red only at the two loosest approval modes", () => {
    for (const approval of [undefined, "ask", "trust-reads"]) {
      expect(renderToStaticMarkup(<ShellIsolationNote mode="none" approval={approval} />)).toContain('data-tone="neutral"');
    }
    for (const approval of ["trust", "yolo"]) {
      const html = renderToStaticMarkup(<ShellIsolationNote mode="none" approval={approval} />);
      expect(html).toContain('data-tone="danger"');
      expect(html).toContain("color:var(--danger)");
    }
    // Boxed in is never red, whatever the mode.
    expect(renderToStaticMarkup(<ShellIsolationNote mode="bwrap" approval="yolo" />)).toContain('data-tone="neutral"');
    expect(shellNoteIsUrgent("trust")).toBe(true);
    expect(shellNoteIsUrgent("trust-reads")).toBe(false);
  });
});
