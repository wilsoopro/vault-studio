/**
 * e2e/command-centre.spec.ts — phase 3 item 6. The Command Centre's kill
 * switch pauses and resumes everything (with a confirm step, and a paused
 * server really refuses a new build), and the New build form queues + runs a
 * build on the offline fake engine that reaches `ready` live (the status
 * arrives over the shared stream; the page is never reloaded).
 */
import { test, expect, gotoApp, openWorkView } from "./fixtures";
import { makeRepo, registerProject } from "./builds-helpers";

test.describe("command centre", () => {
  test("kill switch toggles with a confirm, and a paused server refuses a new build", async ({ page, server, request }) => {
    await registerProject(request, server, makeRepo(server.root, "kill-repo"), "kill");
    await gotoApp(page, server);
    await openWorkView(page, "command-centre");
    const card = page.getByTestId("cc-kill-switch");
    await expect(card).toHaveAttribute("data-engaged", "false");

    // Cancel leaves it untouched.
    await page.getByTestId("cc-kill-toggle").click();
    await expect(page.getByTestId("cc-kill-confirm")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("cc-kill-confirm")).toBeHidden();
    await expect(card).toHaveAttribute("data-engaged", "false");

    await page.getByTestId("cc-kill-toggle").click();
    await page.getByTestId("cc-kill-confirm-confirm").click();
    await expect(card).toHaveAttribute("data-engaged", "true");
    await expect(page.getByTestId("cc-kill-state")).toHaveText("Everything is paused");
    const api = await request.get(`${server.baseURL}/api/kill-switch`, { headers: { "x-vault-token": server.token } });
    expect(await api.json()).toEqual({ engaged: true });

    // A new build is refused while paused, in plain words.
    await page.getByTestId("cc-new-build-engine").selectOption("e2e-fake");
    await page.getByTestId("cc-new-build-title").fill("should be refused");
    await page.getByTestId("cc-new-build-submit").click();
    await expect(page.getByTestId("cc-new-build-result")).toContainText("kill switch");

    // Resume.
    await page.getByTestId("cc-kill-toggle").click();
    await page.getByTestId("cc-kill-confirm-confirm").click();
    await expect(card).toHaveAttribute("data-engaged", "false");
  });

  test("new build on the fake engine reaches ready live", async ({ page, server, request }) => {
    await registerProject(request, server, makeRepo(server.root, "cc-repo"), "ccdemo");
    await gotoApp(page, server);
    await openWorkView(page, "command-centre");
    await expect(page.getByTestId("cc-project-ccdemo")).toBeVisible();

    await page.getByTestId("cc-new-build-project").selectOption("ccdemo");
    await page.getByTestId("cc-new-build-engine").selectOption("e2e-fake");
    await page.getByTestId("cc-new-build-title").fill("Add a hello file");
    await page.getByTestId("cc-new-build-submit").click();
    await expect(page.getByTestId("cc-new-build-result")).toContainText("started");

    const row = page.getByTestId("cc-build-row").filter({ hasText: "Add a hello file" });
    await expect(row.locator("[data-status]")).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
    await expect(page.getByTestId("cc-build-recent")).toContainText("Add a hello file");

    // Engines are listed without a readiness probe until asked.
    await page.getByTestId("cc-engines-check").click();
    await expect(page.getByTestId("cc-engine-ready-e2e-fake")).toHaveText("ready");
  });

  // Finding 2 (2026-10-24): the self-build job is created OFF; the card says so and offers the way to Automations.
  test("creating a self-build job says it is off and opens Automations", async ({ page, server, request }) => {
    await registerProject(request, server, makeRepo(server.root, "cc-repo2"), "ccsb");
    await gotoApp(page, server);
    await openWorkView(page, "command-centre");
    await expect(page.getByTestId("cc-project-ccsb")).toBeVisible();
    const create = page.getByTestId("cc-selfbuild-create");
    await expect(create).toHaveText("Create job (off)");
    await create.click();
    const status = page.getByTestId("cc-automations").getByRole("status");
    await expect(status).toContainText("switched OFF");
    await expect(status).toContainText("Turn it on in Automations");
    await page.getByTestId("cc-selfbuild-open-automations").click();
    await expect(page.getByTestId("automations-page")).toBeVisible();
    await expect(page.getByTestId("automations-page")).toContainText("Self-build: ");
  });
});
