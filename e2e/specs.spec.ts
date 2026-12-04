/**
 * e2e/specs.spec.ts — the Specs view (Spec Builder, native) in the browser.
 * Opens Work > Specs through the shared openView helper and checks the empty
 * state and the New spec form. The specs and projects APIs are mocked with
 * page.route so this does not depend on the server routes or run the agent.
 */
import { test, expect, appUrl, openView } from "./fixtures";

const project = {
  id: "demo",
  name: "Demo repo",
  repoPath: "/repo/demo",
  baseBranch: "main",
  verify: ["npm", "test"],
  verifyTimeoutSec: 600,
  allowedPaths: ["."],
  envPassthrough: [],
};

test.describe("Specs view", () => {
  test("Work > Specs shows the empty state and the New spec form", async ({ page, server }) => {
    await page.route(/\/api\/specs(\?.*)?$/, (route) => route.fulfill({ json: { specs: [] } }));
    await page.route(/\/api\/builds\/projects$/, (route) => route.fulfill({ json: { projects: [project] } }));
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openView(page, "specs");
    await expect(page.getByTestId("view-specs")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("nav-dest-work")).toHaveAttribute("aria-current", "true");
    await expect(page.getByTestId("specs-view")).toBeVisible();
    await expect(page.getByTestId("specs-empty")).toBeVisible();

    const form = page.getByTestId("spec-new-form");
    await expect(form).toBeVisible();
    await expect(page.getByTestId("spec-project")).toHaveValue("demo");
    for (const t of ["feature", "bug", "quick"]) await expect(page.getByTestId(`spec-type-${t}`)).toBeVisible();
    await expect(page.getByTestId("spec-idea")).toHaveAttribute("placeholder", /^e\.g\. /);
    const create = page.getByTestId("spec-create");
    await expect(create).toBeDisabled();
    await page.getByTestId("spec-title").fill("CSV export");
    await page.getByTestId("spec-idea").fill("Export the pick list as CSV.");
    await expect(create).toBeEnabled();
  });
});
