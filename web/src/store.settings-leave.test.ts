/**
 * web/src/store.settings-leave.test.ts — leaving Settings with unsaved edits:
 * the move is held until the user answers, the question is asked once even
 * when the move is two steps (close the dialog, then change the view), and
 * "Stay" changes nothing.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { SETTINGS_LEAVE_QUESTION, useStore } from "./store";

const s = () => useStore.getState();

beforeEach(() => {
  useStore.setState({ view: "chat", settingsOpen: true, settingsDirty: false, settingsLeave: undefined });
});

describe("leaving Settings with unsaved edits", () => {
  it("with nothing unsaved every move goes ahead and nothing is asked", () => {
    s().setSettings(false);
    expect(s().settingsOpen).toBe(false);
    expect(s().settingsLeave).toBeUndefined();
    s().setView("home");
    expect(s().view).toBe("home");
  });

  it("closing the dialog is held until the user answers; Stay keeps it open with the edits", () => {
    s().setSettingsDirty(true);
    s().setSettings(false);
    expect(s().settingsOpen).toBe(true);
    expect(s().settingsLeave).toBeDefined();
    s().answerSettingsLeave(false);
    expect(s().settingsLeave).toBeUndefined();
    expect(s().settingsOpen).toBe(true);
    expect(s().settingsDirty).toBe(true);
  });

  it("Leave closes it and drops the unsaved flag", () => {
    s().setSettingsDirty(true);
    s().setSettings(false);
    s().answerSettingsLeave(true);
    expect(s().settingsOpen).toBe(false);
    expect(s().settingsDirty).toBe(false);
    expect(s().settingsLeave).toBeUndefined();
  });

  it("a view change from the Settings page is held the same way", () => {
    useStore.setState({ view: "settings", settingsOpen: false });
    s().setSettingsDirty(true);
    s().setView("chat");
    expect(s().view).toBe("settings");
    s().answerSettingsLeave(true);
    expect(s().view).toBe("chat");
  });

  it("a two-step move (close the dialog, then open another view) asks ONCE", () => {
    s().setSettingsDirty(true);
    let asked = 0;
    const stop = useStore.subscribe((now, before) => {
      if (now.settingsLeave && now.settingsLeave !== before.settingsLeave) asked++;
    });
    s().leaveSettings(() => {
      s().setSettings(false);
      s().setView("userscripts");
    });
    // Nothing moved yet: the dialog is still open on the old view.
    expect([s().settingsOpen, s().view]).toEqual([true, "chat"]);
    s().answerSettingsLeave(true);
    stop();
    expect(asked).toBe(1);
    expect([s().settingsOpen, s().view]).toEqual([false, "userscripts"]);
  });

  it("the two-step move refused changes neither the dialog nor the view", () => {
    s().setSettingsDirty(true);
    s().leaveSettings(() => {
      s().setSettings(false);
      s().setView("userscripts");
    });
    s().answerSettingsLeave(false);
    expect([s().settingsOpen, s().view, s().settingsDirty]).toEqual([true, "chat", true]);
  });

  it("the wizard opening from a dirty Settings dialog is held too", () => {
    s().setSettingsDirty(true);
    s().openSetup();
    expect(s().setupOpen).toBe(false);
    s().answerSettingsLeave(true);
    expect(s().setupOpen).toBe(true);
    expect(s().settingsOpen).toBe(false);
    useStore.setState({ setupOpen: false });
  });

  it("once nothing is unsaved an open question is dropped", () => {
    s().setSettingsDirty(true);
    s().setSettings(false);
    s().setSettingsDirty(false);
    expect(s().settingsLeave).toBeUndefined();
  });

  it("the question is one plain sentence", () => {
    expect(SETTINGS_LEAVE_QUESTION).toBe("You have unsaved settings. Leave without saving?");
  });
});
