/**
 * e2e/builds.spec.ts — phase 3 item 7. A build run on the offline fake
 * engine is opened in the Builds view (named "CI Engine" before wave 3): its plan, timeline, verify output,
 * reviewer verdict and the file diff are shown; an Accept against a DIRTY base
 * checkout is refused in plain words (the build stays ready); Reject goes
 * through a confirm and the status updates live; Re-run makes a new build.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, gotoApp, openWorkView } from "./fixtures";
import { makeRepo, registerProject, startBuild } from "./builds-helpers";

test.describe("builds", () => {
  test("open a build, read its diff, accept refused on a dirty base, reject it, re-run it", async ({ page, server, request }) => {
    const repo = makeRepo(server.root, "ci-repo");
    await registerProject(request, server, repo, "cidemo");
    await gotoApp(page, server);
    await openWorkView(page, "builds");

    // Started AFTER the view is open: it appears and reaches ready live.
    const id = await startBuild(request, server, "Add hello for CI", "cidemo");
    const item = page.locator(`[data-testid="ci-build-item"][data-build-id="${id}"]`);
    await expect(item.locator("[data-status]")).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
    await item.click();

    const detail = page.getByTestId("ci-detail");
    await expect(detail).toHaveAttribute("data-build-id", id);
    await expect(page.getByTestId("ci-detail-status")).toHaveAttribute("data-status", "ready");
    await expect(page.getByTestId("ci-plan")).toContainText("Append to README.md");
    await expect(page.getByTestId("ci-verify-summary")).toContainText("passed");
    await expect(page.getByTestId("ci-review-verdict")).toHaveText("approve");
    await expect(page.getByTestId("ci-timeline").locator('li[data-kind="tool"]').first()).toContainText("write_file");

    // The diff viewer shows both changed files with their added lines.
    const hello = page.locator('[data-testid="ci-diff-file"][data-path="hello.txt"]');
    await expect(hello).toContainText(`+hello from build ${id}`);
    await expect(page.locator('[data-testid="ci-diff-file"][data-path="README.md"]')).toContainText("+Edited by the e2e fake engine.");

    // A dirty base checkout: Accept is refused (409) and explained plainly.
    fs.writeFileSync(path.join(repo, "scratch.txt"), "local work in progress\n");
    await page.getByTestId("ci-action-accept").click();
    await page.getByTestId("ci-confirm-confirm").click();
    await expect(page.getByTestId("ci-action-result")).toContainText("uncommitted changes");
    await expect(page.getByTestId("ci-action-result")).toContainText("still ready");
    await expect(page.getByTestId("ci-detail-status")).toHaveAttribute("data-status", "ready");

    // Reject: cancel first (nothing happens), then confirm.
    await page.getByTestId("ci-action-reject").click();
    await page.getByTestId("ci-confirm-cancel").click();
    await expect(page.getByTestId("ci-detail-status")).toHaveAttribute("data-status", "ready");
    await page.getByTestId("ci-action-reject").click();
    await expect(page.getByTestId("ci-confirm")).toBeVisible();
    await page.getByTestId("ci-confirm-confirm").click();
    await expect(page.getByTestId("ci-detail-status")).toHaveAttribute("data-status", "rejected");
    await expect(item.locator("[data-status]")).toHaveAttribute("data-status", "rejected");

    // Filters: "Ready for review" hides it; "Finished" shows it.
    await page.getByTestId("ci-filter").selectOption("ready");
    await expect(item).toHaveCount(0);
    await page.getByTestId("ci-filter").selectOption("finished");
    await expect(item).toHaveCount(1);
    await page.getByTestId("ci-filter").selectOption("all");

    // Re-run opens the NEW build, which runs to ready live.
    fs.rmSync(path.join(repo, "scratch.txt"));
    await page.getByTestId("ci-action-rerun").click();
    await page.getByTestId("ci-confirm-confirm").click();
    await expect(detail).not.toHaveAttribute("data-build-id", id);
    await expect(page.getByTestId("ci-detail-status")).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
  });
});
