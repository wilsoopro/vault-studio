/**
 * e2e/brain-folders.spec.ts — Vault Brain's "Add a folder" in the browser:
 * the empty state offers the button right there, a folder outside the allowed
 * folders is added in one step (no trip to Settings), a folder with no notes
 * gets the starter offer, a whole brain folder reports "Found N projects",
 * and Open Settings lands on the Brain folders with the picker button focused.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, appUrl, e2eTmpBase } from "./fixtures";

const made: string[] = [];
function tmpFolder(prefix: string): string {
  // Not a hidden folder under the home: such a folder can never be allowed.
  const d = fs.realpathSync(fs.mkdtempSync(path.join(e2eTmpBase(), prefix)));
  made.push(d);
  return d;
}
test.afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

test.describe("Vault Brain folders", () => {
  test("empty state -> add a folder by path -> starter -> a whole brain folder; no trip to Settings", async ({ page, server }) => {
    // Outside the server's allowed folders: the page must allow it itself.
    const emptyNotes = tmpFolder("vs-e2e-notes-");
    const brain = tmpFolder("vs-e2e-brain-");
    for (const name of ["alpha", "beta"]) {
      fs.mkdirSync(path.join(brain, name));
      fs.writeFileSync(path.join(brain, name, "STATE.md"), `**${name} is going well**\n`);
    }
    fs.mkdirSync(path.join(brain, "gamma", "journal"), { recursive: true });
    fs.writeFileSync(path.join(brain, "gamma", "journal", "2026-12-01.md"), "started\n");

    await page.goto(appUrl(server, "intro=skip&view=brain"));
    const empty = page.getByTestId("brain-empty");
    await expect(empty).toBeVisible();
    await expect(empty.getByTestId("brain-add-folder")).toHaveText("Add a folder");
    await expect(page.getByTestId("brain-drive-hint")).toHaveText("Using Google Drive? Add your G:\\My Drive folder.");
    // The button opens the folder picker on the page itself.
    await empty.getByTestId("brain-add-folder").click();
    await expect(page.getByTestId("folder-picker")).toBeVisible();
    await page.getByTestId("folder-picker-close").click();
    await expect(page.getByTestId("settings-view")).toHaveCount(0);

    // A folder with no notes: added, nothing found, the starter is offered.
    await page.getByTestId("brain-path-input").fill(emptyNotes);
    await page.getByTestId("brain-path-add").click();
    await expect(page.getByTestId("brain-add-result")).toContainText("Found no projects yet.");
    await expect(page.getByTestId("brain-empty")).toHaveCount(0);
    await page.getByTestId("brain-starter").click();
    await expect(page.getByTestId("brain-starter-result")).toHaveText("Starter made. Vault Brain now has 1 project.");
    expect(fs.readFileSync(path.join(emptyNotes, "STATE.md"), "utf8")).toContain("**Last updated:**");
    await expect(page.locator("[data-testid^=brain-project-]")).toHaveCount(1);

    // A whole brain folder: every sub-folder with notes is a project.
    await page.getByTestId("brain-path-input").fill(brain);
    await page.getByTestId("brain-path-add").click();
    await expect(page.getByTestId("brain-add-result")).toContainText("Found 3 projects.");
    await expect(page.locator("[data-testid^=brain-project-]")).toHaveCount(4);
    await expect(page.getByTestId("brain-built")).toContainText("Last built");
    await expect(page.getByTestId("brain-rebuild")).toHaveText("Refresh");

    // Both saves landed: the folders are allowed and are Brain folders.
    const cfg = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { workspaceRoots: string[]; brain: { roots: string[] } };
    expect(cfg.workspaceRoots).toEqual(expect.arrayContaining([emptyNotes, brain]));
    expect(cfg.brain.roots).toEqual([emptyNotes, brain]);

    // The same folder again is not added twice.
    await page.getByTestId("brain-path-input").fill(brain);
    await page.getByTestId("brain-path-add").click();
    await expect(page.getByTestId("brain-add-result")).toContainText("That folder is already in Vault Brain.");

    // A folder that does not exist: one red line, nothing saved.
    await page.getByTestId("brain-path-input").fill(path.join(brain, "no-such-folder-here", "x"));
    await page.getByTestId("brain-path-add").click();
    await expect(page.getByTestId("brain-add-error")).toContainText("Pick a different folder.");
  });

  test("Open Settings lands on the Vault Brain folders with the folder picker button focused", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=brain"));
    await page.getByTestId("brain-open-settings").click();
    const pick = page.getByTestId("brain-roots-pick");
    await expect(pick).toBeVisible();
    await expect(pick).toBeFocused();
    await expect(page.getByTestId("brain-settings")).toBeInViewport();
    await expect(page.getByTestId("brain-roots-drive-hint")).toHaveText("Using Google Drive? Add your G:\\My Drive folder.");
    // Enter on the focused button opens the picker.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("folder-picker")).toBeVisible();
  });
});
