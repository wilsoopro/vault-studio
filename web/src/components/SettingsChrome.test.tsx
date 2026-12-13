/**
 * web/src/components/SettingsChrome.test.tsx — the Settings frame views:
 * tabs and section ticks in the left list, the Basics / Advanced panel, the
 * sticky Save states, and the Home "Setup X of 5" bar. Rendered with
 * react-dom/server so it runs in node (no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SettingsRailView, SettingsSaveBarView, SettingsSectionPanel, SettingsTabPanel, SetupProgressBarView } from "./SettingsChrome";
import { sectionsDone, setupProgress, type SetupFacts } from "../lib/settings-layout";

const NOTHING: SetupFacts = { aiChosen: false, signedIn: false, foldersAdded: false, appConnected: false, safetyChosen: false, vaultSet: false };
const SECTIONS = { tools: "ai", workspace: "folders", assistant: "safety", look: "appearance" } as const;
const noop = () => {};

describe("SettingsRailView", () => {
  it("lists the four tabs as real tabs, with one selected", () => {
    const html = renderToStaticMarkup(<SettingsRailView active="workspace" sections={SECTIONS} done={sectionsDone(NOTHING)} onTab={noop} onSection={noop} />);
    expect(html.match(/role="tab"/g)).toHaveLength(4);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-selected="true" aria-controls="vs-set-workspace"[^>]*data-testid="settings-index-workspace">Workspace</);
    expect(html).toContain("Tools &amp; connections");
  });

  it("marks the section the open tab is showing", () => {
    const html = renderToStaticMarkup(<SettingsRailView active="workspace" sections={{ ...SECTIONS, workspace: "notes" }} done={sectionsDone(NOTHING)} onTab={noop} onSection={noop} />);
    expect(html.match(/aria-current="true"/g)).toHaveLength(1);
    expect(html).toMatch(/data-testid="settings-section-notes" data-done="false" aria-current="true"/);
  });

  it("ticks a done section and says to do for the rest", () => {
    const done = sectionsDone({ ...NOTHING, foldersAdded: true });
    const html = renderToStaticMarkup(<SettingsRailView active="tools" sections={SECTIONS} done={done} onTab={noop} onSection={noop} />);
    expect(html).toMatch(/data-testid="settings-section-folders" data-done="true"><span class="vs-settings-tick" aria-hidden="true">✓<\/span><span>Folders<\/span><span class="vs-sr-only"> \(done\)</);
    expect(html).toMatch(/data-testid="settings-section-ai" data-done="false"[^>]*><span class="vs-settings-tick" aria-hidden="true"><\/span><span>Your AI<\/span><span class="vs-sr-only"> \(to do\)</);
  });

  it("shows no done or to do wording on a section with nothing to finish", () => {
    const html = renderToStaticMarkup(<SettingsRailView active="tools" sections={SECTIONS} done={sectionsDone(NOTHING)} onTab={noop} onSection={noop} />);
    expect(html).toMatch(/<span>Agents<\/span><\/button>/);
    expect(html).toMatch(/<span>Phone<\/span><\/button>/);
  });
});

describe("SettingsTabPanel", () => {
  const panel = (active: boolean, advancedOpen: boolean) =>
    renderToStaticMarkup(
      <SettingsTabPanel id="tools" title="Tools & connections" active={active} advancedOpen={advancedOpen} onAdvancedToggle={noop} basics={<p>basic</p>} advanced={<p>extra</p>} />,
    );

  it("shows Basics open and Advanced folded by default", () => {
    const html = panel(true, false);
    expect(html).toMatch(/role="tabpanel" aria-labelledby="vs-set-tab-tools"/);
    expect(html).not.toContain("hidden");
    expect(html).toMatch(/data-testid="settings-basics-tools" role="group" aria-label="Basics">/);
    expect(html).toMatch(/<details class="vs-settings-advanced" data-testid="settings-advanced-tools"><summary[^>]*>Advanced</);
  });

  it("opens the Advanced fold when asked, and keeps its content mounted either way", () => {
    expect(panel(true, true)).toMatch(/data-testid="settings-advanced-tools" open=""/);
    expect(panel(true, false)).toContain("<p>extra</p>");
  });

  it("hides a tab that is not selected but keeps it mounted", () => {
    const html = panel(false, false);
    expect(html).toMatch(/aria-label="Tools &amp; connections" hidden=""/);
    expect(html).toContain("<p>basic</p>");
  });
});

describe("SettingsSectionPanel", () => {
  it("shows the chosen section and hides the others without unmounting them", () => {
    expect(renderToStaticMarkup(<SettingsSectionPanel id="ai" current="ai"><p>x</p></SettingsSectionPanel>)).not.toContain("hidden");
    expect(renderToStaticMarkup(<SettingsSectionPanel id="apps" current="ai"><p>x</p></SettingsSectionPanel>)).toMatch(/hidden=""><p>x<\/p>/);
  });
});

describe("SettingsSaveBarView", () => {
  // The button keeps one name in every state; the note beside it carries the state.
  const DISABLED = /data-testid="settings-save" disabled=""[^>]*>Save changes</;
  const LIVE = /data-testid="settings-save" aria-busy="false">Save changes</;

  it("is disabled and says Nothing to save when nothing changed", () => {
    const html = renderToStaticMarkup(<SettingsSaveBarView state="clean" onSave={noop} />);
    expect(html).toMatch(DISABLED);
    expect(html).toMatch(/data-testid="settings-save-result"[^>]*>Nothing to save<\/span>/);
  });

  it("is live and says so when there are unsaved changes", () => {
    const html = renderToStaticMarkup(<SettingsSaveBarView state="dirty" onSave={noop} />);
    expect(html).toMatch(LIVE);
    expect(html).toContain("You have unsaved changes. Press Save changes.");
  });

  it("waits and says Saving while saving", () => {
    const html = renderToStaticMarkup(<SettingsSaveBarView state="saving" onSave={noop} />);
    expect(html).toMatch(/data-testid="settings-save" disabled="" aria-busy="true">Save changes</);
    expect(html).toMatch(/data-testid="settings-save-result"[^>]*>Saving…<\/span>/);
  });

  it("says Saved with a tick, and nothing more, after a save", () => {
    const html = renderToStaticMarkup(<SettingsSaveBarView state="saved" onSave={noop} />);
    expect(html).toMatch(/data-testid="settings-save-result"[^>]*>✓ Saved<\/span>/);
    expect(html).toMatch(DISABLED);
  });

  it("shows the reason in the danger tone and stays live after a failed save", () => {
    const html = renderToStaticMarkup(<SettingsSaveBarView state="error" error="the server said no" onSave={noop} />);
    expect(html).toMatch(/data-tone="danger">Not saved: the server said no</);
    expect(html).toMatch(LIVE);
  });
});

describe("SetupProgressBarView", () => {
  it("shows Setup 0 of 5 and the first step to do", () => {
    const html = renderToStaticMarkup(<SetupProgressBarView progress={setupProgress(NOTHING)} onOpen={noop} />);
    expect(html).toContain("Setup 0 of 5");
    expect(html).toContain("Next: choose your AI");
    expect(html).toMatch(/role="progressbar" aria-label="Setup progress" aria-valuemin="0" aria-valuemax="5" aria-valuenow="0"/);
  });

  it("counts the done steps and names the next one", () => {
    const html = renderToStaticMarkup(<SetupProgressBarView progress={setupProgress({ ...NOTHING, aiChosen: true, signedIn: true, safetyChosen: true })} onOpen={noop} />);
    expect(html).toContain("Setup 3 of 5");
    expect(html).toContain("Next: add your folders");
    expect(html.match(/class="vs-setup-bar-step"[^>]*data-done="true"/g)).toHaveLength(3);
  });

  // The lit segments are the done steps, each at its own place in step order,
  // and the number in "Setup X of 5" is the number lit.
  it("lights exactly the done steps, in step order, and counts them", () => {
    const html = renderToStaticMarkup(<SetupProgressBarView progress={setupProgress({ ...NOTHING, foldersAdded: true })} onOpen={noop} />);
    const segments = [...html.matchAll(/data-testid="home-setup-step-([a-z-]+)" data-done="(true|false)"/g)].map((m) => `${m[1]}:${m[2]}`);
    expect(segments).toEqual(["ai:false", "sign-in:false", "folders:true", "apps:false", "safety:false"]);
    expect(html).toContain("Setup 1 of 5");
    expect(html).toMatch(/aria-valuenow="1"/);
    expect(html).toContain("Next: choose your AI");
  });

  it("is gone at 5 of 5", () => {
    const all: SetupFacts = { aiChosen: true, signedIn: true, foldersAdded: true, appConnected: true, safetyChosen: true, vaultSet: false };
    expect(renderToStaticMarkup(<SetupProgressBarView progress={setupProgress(all)} onOpen={noop} />)).toBe("");
  });
});
