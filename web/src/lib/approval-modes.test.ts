/**
 * web/src/lib/approval-modes.test.ts — one set of safety words for every
 * screen (wizard, Settings, agent editor, chat composer), and what a CLI chat
 * says instead.
 */
import { describe, expect, it } from "vitest";
import { ApprovalModeSchema } from "@shared/types";
import { APPROVAL_MODES, PLAIN_MODES, SAFETY_HELP_MAX_WORDS, SAFETY_WORDS, TIMED_MODE, TIMED_MODE_WARNING, UNTIMED_MODE_LABEL, UNTIMED_MODE_NOTE, cliChatPermissions, formatYoloLeft, timedChipText } from "./approval-modes";

const words = (s: string): number => s.split(/\s+/).filter(Boolean).length;

describe("safety words", () => {
  it("covers every mode the server accepts, tightest first", () => {
    expect([...APPROVAL_MODES]).toEqual(ApprovalModeSchema.options);
    expect([...PLAIN_MODES, TIMED_MODE]).toEqual([...APPROVAL_MODES]);
  });

  it("names the three everyday levels and the timed fourth", () => {
    expect(APPROVAL_MODES.map((m) => SAFETY_WORDS[m].label)).toEqual(["Ask me", "Ask before changes", "Don't ask", "No limits (timed)"]);
  });

  it.each([...APPROVAL_MODES])("%s has one help line of 12 words or fewer", (mode) => {
    const help = SAFETY_WORDS[mode].help;
    expect(words(help)).toBeGreaterThan(0);
    expect(words(help)).toBeLessThanOrEqual(SAFETY_HELP_MAX_WORDS);
    expect(help).not.toContain("\n");
  });

  it("no label or help line shows a raw mode id or the old names", () => {
    for (const m of APPROVAL_MODES) {
      const text = `${SAFETY_WORDS[m].label} ${SAFETY_WORDS[m].help}`;
      expect(text).not.toMatch(/trust-reads|yolo|Trust reads|Ask first/i);
    }
  });

  it("each help line matches the engine's rule", () => {
    expect(SAFETY_WORDS.ask.help).toBe("Studio asks before every action.");
    expect(SAFETY_WORDS["trust-reads"].help).toMatch(/^Reading is free\./);
    // trust: shell (step 3), a send (2b) and a memory save (2c) still ask.
    // "Runs commands" is the shell tool in plain words (the reader does not know "shell").
    expect(SAFETY_WORDS.trust.help).toBe("Studio asks only before it runs commands, sends anything or saves memories.");
    expect(SAFETY_WORDS.trust.help).not.toMatch(/shell/i);
    // yolo: a send still asks (2b), so "never asks" would be false.
    expect(SAFETY_WORDS.yolo.help).toBe("Studio asks only before it sends anything. Risky.");
    expect(SAFETY_WORDS.yolo.help).not.toMatch(/never asks/);
  });

  it("the fourth mode with no timer is not called timed, and keeps its warning", () => {
    expect(UNTIMED_MODE_LABEL).toBe("No limits: stop asking, except before a send (risky)");
    expect(UNTIMED_MODE_LABEL).not.toMatch(/never asks/);
    expect(UNTIMED_MODE_LABEL).not.toMatch(/timed/i);
    expect(UNTIMED_MODE_NOTE).toBe("Studio asks only before it sends anything. Risky. No timer runs: pick another level to end it for this chat.");
  });

  it("the timed mode keeps its full warning: every chat, and the denylist still wins", () => {
    expect(TIMED_MODE_WARNING).toMatch(/^Every chat in Vault Studio/);
    expect(TIMED_MODE_WARNING).toMatch(/denylist still blocks/);
  });

  it("a CLI chat says it only reads and does not use these modes", () => {
    expect(cliChatPermissions("Kiro CLI")).toEqual({
      chip: "Kiro CLI: reads only",
      note: "Kiro CLI chats do not use these modes. The CLI runs its own tools with its own permissions, and in chat it only reads.",
    });
  });

  it("counts the timed mode down in minutes, then seconds", () => {
    expect([1800, 61, 60, 59, 0, -5].map(formatYoloLeft)).toEqual(["30 min", "2 min", "1 min", "59 s", "0 s", "0 s"]);
    expect(timedChipText(1800)).toBe("No limits 30 min");
    expect(timedChipText(45)).toBe("No limits 45 s");
  });
});
