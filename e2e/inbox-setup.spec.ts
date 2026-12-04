/**
 * e2e/inbox-setup.spec.ts — Inbox → Set up shows its two steps (the notes vault and the Daily
 * brief schedule) and nothing about connecting mail or Slack.
 */
import { test, expect, appUrl } from "./fixtures";

test("Inbox Set up shows the vault and schedule steps only", async ({ page, server }) => {
  await page.goto(appUrl(server, "intro=skip&view=inbox"));
  await page.getByTestId("inbox-tab-setup").click();
  const setup = page.getByTestId("isetup");
  await expect(setup).toBeVisible();
  await expect(page.locator('[data-testid^="isetup-step-"]')).toHaveCount(2);
  await expect(page.getByTestId("isetup-step-vault")).toBeVisible();
  await expect(page.getByTestId("isetup-step-schedule")).toBeVisible();
  await expect(setup).not.toContainText(/Outlook|Slack/);
});
