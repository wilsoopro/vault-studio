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
import { ShellIsolationNote, ToolCallCard } from "./cards";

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
  it("warns with the plain note when bwrap is missing, describes the sandbox when it is there, and waits while loading", () => {
    const none = renderToStaticMarkup(<ShellIsolationNote mode="none" />);
    expect(none).toContain("Shell isolation: bwrap missing, so commands run unconfined.");
    expect(none).toContain(SHELL_UNCONFINED_NOTE.replace(/'/g, "&#x27;"));
    expect(renderToStaticMarkup(<ShellIsolationNote mode="bwrap" />)).toContain("Shell isolation: bwrap.");
    expect(renderToStaticMarkup(<ShellIsolationNote mode={undefined} />)).toBe("");
  });
});
