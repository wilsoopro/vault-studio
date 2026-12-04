import { test, expect, gotoApp } from "./fixtures";

test.describe("prompt optimiser", () => {
  test("optimise a draft, see the diff + reasons + score, and accept it", async ({ page, server }) => {
    await gotoApp(page, server);

    // The mock returns a well-formed optimisation when the draft carries the
    // OPTIMIZE_FIXTURE marker (deterministic end-to-end path).
    await page.getByTestId("composer-input").fill("write tests OPTIMIZE_FIXTURE");
    await page.getByTestId("optimize-button").click();

    const modal = page.getByTestId("optimize-modal");
    await expect(modal).toBeVisible();
    await expect(page.getByTestId("optimize-diff")).toBeVisible();
    await expect(page.getByTestId("optimize-reasons")).toContainText("acceptance check");
    await expect(page.getByTestId("clarity-score")).toContainText("clarity");

    await page.getByTestId("optimize-accept").click();
    await expect(modal).toBeHidden();
    // The composer now holds the optimised prompt.
    await expect(page.getByTestId("composer-input")).toHaveValue(/report pass\/fail/);
  });

  test("Ctrl+Shift+Enter also triggers the optimiser", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.getByTestId("composer-input").fill("improve this OPTIMIZE_FIXTURE");
    await page.getByTestId("composer-input").press("Control+Shift+Enter");
    await expect(page.getByTestId("optimize-modal")).toBeVisible();
  });
});
