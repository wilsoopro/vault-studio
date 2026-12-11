/**
 * web/src/lib/approval-modes.test.ts — the approval menu says what the engine
 * does (server/approval/engine.ts), and what a CLI chat does instead.
 */
import { describe, expect, it } from "vitest";
import { ApprovalModeSchema } from "@shared/types";
import { APPROVAL_INFO, APPROVAL_MODES, cliChatPermissions, formatYoloLeft } from "./approval-modes";

describe("approval-modes", () => {
  it("covers every mode the server accepts, tightest first", () => {
    expect([...APPROVAL_MODES]).toEqual(ApprovalModeSchema.options);
    for (const m of APPROVAL_MODES) expect(APPROVAL_INFO[m].description.length).toBeGreaterThan(20);
  });

  it("each description matches the engine's rule", () => {
    expect(APPROVAL_INFO.ask.description).toBe("Every tool call waits for your OK.");
    expect(APPROVAL_INFO["trust-reads"].description).toMatch(/^Read-only tools run on their own\./);
    // trust: everything but shell auto-approves; a memory write asks in every mode but YOLO.
    expect(APPROVAL_INFO.trust.description).toMatch(/except shell commands/);
    expect(APPROVAL_INFO.trust.description).toMatch(/long-term memory still asks/);
    // YOLO is one app-wide timer, and the denylist still wins.
    expect(APPROVAL_INFO.yolo.description).toMatch(/^Every chat in Vault Studio/);
    expect(APPROVAL_INFO.yolo.description).toMatch(/denylist still blocks/);
  });

  it("a CLI chat says it only reads and does not use these modes", () => {
    expect(cliChatPermissions("Kiro CLI")).toEqual({
      chip: "Kiro CLI: reads only",
      note: "Kiro CLI chats do not use these modes. The CLI runs its own tools with its own permissions, and in chat it only reads.",
    });
  });

  it("counts YOLO's time down in minutes, then seconds", () => {
    expect([1800, 61, 60, 59, 0, -5].map(formatYoloLeft)).toEqual(["30 min", "2 min", "1 min", "59 s", "0 s", "0 s"]);
  });
});
