/**
 * web/src/lib/settings-words.test.ts — the Settings words that are built from
 * state or come from constants: the Save bar, "Show my models", the refused
 * folder line, the safety choices. They must be plain (no word from
 * SETTINGS_JARGON) and say something in every state.
 * server/settings-words.test.ts scans the Settings sources for the rest.
 */
import { describe, expect, it } from "vitest";
import { jargonIn } from "@shared/settings-words";
import { SAFETY_CHOICES, YOLO_ON_HELP } from "../components/SafetyLevel";
import { saveBarNote, SAVE_BUTTON_LABEL } from "../components/SettingsChrome";
import { PAIR_STEPS } from "../components/PhonePair";
import { FOLDER_REFUSED_HELP, FOLDERS_REACH_LINE, FOLDERS_SCOPE_LINE, folderRefusedLine, modelLookAfter, modelLookFailed, modelLookText } from "./settings-words";

describe("Settings words", () => {
  it("the words that come from constants use no jargon", () => {
    const texts = [
      ...SAFETY_CHOICES.flatMap((c) => [c.label, c.help]),
      YOLO_ON_HELP,
      SAVE_BUTTON_LABEL,
      ...(["clean", "dirty", "saving", "saved", "error"] as const).map((s) => saveBarNote(s)),
      modelLookText({ kind: "idle" }),
      modelLookText({ kind: "looking" }),
      modelLookText({ kind: "found", count: 0 }),
      modelLookText({ kind: "found", count: 3 }),
      modelLookText({ kind: "failed" }),
      FOLDERS_SCOPE_LINE,
      FOLDERS_REACH_LINE,
      FOLDER_REFUSED_HELP,
      ...PAIR_STEPS,
    ];

    expect(texts.flatMap((t) => jargonIn(t).map((j) => `"${j}" in: ${t}`))).toEqual([]);
  });

  it("the Save bar always says something, and the button keeps one name", () => {
    expect(SAVE_BUTTON_LABEL).toBe("Save changes");
    expect(saveBarNote("clean")).toBe("Nothing to save");
    expect(saveBarNote("saving")).toBe("Saving…");
    expect(saveBarNote("saved")).toBe("✓ Saved");
    expect(saveBarNote("dirty")).toBe("You have unsaved changes. Press Save changes.");
    expect(saveBarNote("error", "the name is taken")).toBe("Not saved: the name is taken");
  });

  it("Show my models says what to do, that it is working, and what came back", () => {
    expect(modelLookText({ kind: "idle" })).toBe("(press Show my models, then pick one)");
    expect(modelLookText({ kind: "looking" })).toBe("Looking for your models…");
    expect(modelLookText({ kind: "found", count: 1 })).toBe("✓ 1 model found. Pick one in the list.");
    expect(modelLookText({ kind: "found", count: 12 })).toBe("✓ 12 models found. Pick one in the list.");
    expect(modelLookText({ kind: "found", count: 0 })).toBe("No models found. Sign in below, then try again.");
  });

  it("a read that failed is told apart from an empty list", () => {
    expect(modelLookAfter("error", 0)).toEqual({ kind: "failed" });
    expect(modelLookAfter("signed-out", 0)).toEqual({ kind: "found", count: 0 });
    expect(modelLookAfter("live", 4)).toEqual({ kind: "found", count: 4 });
    expect(modelLookText({ kind: "failed" })).toBe("Your models could not be read. Press Show my models again.");
    expect(modelLookText({ kind: "failed" })).not.toMatch(/sign in/i);
    expect(modelLookFailed({ kind: "failed" })).toBe(true);
  });

  it("only an empty result is shown in red", () => {
    expect(modelLookFailed({ kind: "found", count: 0 })).toBe(true);
    expect(modelLookFailed({ kind: "found", count: 2 })).toBe(false);
    expect(modelLookFailed({ kind: "looking" })).toBe(false);
  });

  it("a refused folder gets one red line: the reason, what cannot be added, and the fix", () => {
    expect(folderRefusedLine("that is your home folder. ")).toBe(
      "Not added: that is your home folder. Your whole home folder, the whole disk and folders that hold keys (such as .ssh or .aws) cannot be added. Choose a folder inside your home folder instead.",
    );
  });

  it("the Folders lines claim only what the file tools enforce, in 12 words or fewer each", () => {
    expect(FOLDERS_SCOPE_LINE).toBe("Studio's own file tools work only inside these folders.");
    expect(FOLDERS_REACH_LINE).toBe("An approved command, or a signed-in AI tool, can reach further.");
    for (const line of [FOLDERS_SCOPE_LINE, FOLDERS_REACH_LINE]) {
      expect(line.split(/\s+/).length).toBeLessThanOrEqual(12);
      expect(jargonIn(line)).toEqual([]);
    }
    // The absolute claim the review refused must not come back.
    expect(FOLDERS_SCOPE_LINE).not.toMatch(/your ai can/i);
  });

  it("pairing a phone is three steps", () => {
    expect(PAIR_STEPS).toHaveLength(3);
  });
});
