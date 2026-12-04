import { test, expect, gotoApp, openOverlay } from "./fixtures";
import { makeRepo, registerProject } from "./builds-helpers";

/**
 * Automations end-to-end against the mock provider: a scheduled job runs on
 * demand and its run opens in the chat UI; a webhook triggered over HTTP records
 * a run. Everything runs on the fixture's own random port + temp data home.
 */
test.describe("Automations", () => {
  test("create a job, Run now, see the run, open its session", async ({ page, server }) => {
    await gotoApp(page, server);

    await openOverlay(page, "automations");
    await expect(page.getByTestId("automations-page")).toBeVisible();

    // Create a job (defaults: general agent, mock provider, the configured
    // default model, trust-reads).
    await page.getByTestId("job-new").click();
    await page.getByTestId("job-name").fill("Echo job");
    await page.getByTestId("job-prompt").fill("say hi");
    // The preview shows the next runs for the default every-N schedule.
    await expect(page.getByTestId("job-preview")).toContainText("Next 3 runs");
    await page.getByTestId("job-save").click();

    const row = page.getByTestId("job-row").filter({ hasText: "Echo job" });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-enabled", "false"); // created disabled

    // Run it now and watch the run reach "ok" in the history.
    await row.getByTestId("job-run-now").click();
    // Run now opens the run viewer; go back to the list to read the history.
    await page.getByTestId("run-viewer-back").click();
    await row.getByTestId("job-history").click();
    const okRun = row.locator('[data-testid="run-row"][data-status="ok"]');
    await expect(okRun).toBeVisible({ timeout: 10_000 });

    // Open the run's session; the transcript shows the mock echo.
    await okRun.getByTestId("run-open").click();
    await expect(page.getByTestId("automations-page")).toBeHidden();
    // 24 Oct 2026: "Open session" switches to Chat itself. The overlay was
    // reached through Work, so without that the session opened out of sight.
    await expect(page.getByTestId("chat-view")).toBeVisible();
    await expect(page.getByText(/echo: say hi/)).toBeVisible({ timeout: 10_000 });
  });

  test("create a webhook, trigger it over HTTP, see the run", async ({ page, server }) => {
    await gotoApp(page, server);

    await openOverlay(page, "automations");
    await page.getByTestId("webhook-new").click();
    await page.getByTestId("webhook-name").fill("Hook");
    await page.getByTestId("webhook-prompt").fill("Payload: {{body.msg}}");
    await page.getByTestId("webhook-save").click();

    const row = page.getByTestId("webhook-row").filter({ hasText: "Hook" });
    await expect(row).toBeVisible();
    // The secret is shown exactly once right after creation.
    const secret = (await row.getByTestId("webhook-secret").locator("code").first().textContent())?.trim() ?? "";
    expect(secret.length).toBeGreaterThan(10);
    const id = await row.getAttribute("data-webhook-id");
    expect(id).toBeTruthy();

    // Trigger the webhook over HTTP from the page (same origin), with the bearer.
    const status = await page.evaluate(
      async ({ hookId, bearer }) => {
        const res = await fetch(`/api/hooks/${hookId}`, {
          method: "POST",
          headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
          body: JSON.stringify({ msg: "from hook" }),
        });
        return res.status;
      },
      { hookId: id, bearer: secret },
    );
    expect(status).toBe(200);

    // The run appears in the webhook's history and reaches ok.
    await row.getByTestId("webhook-history").click();
    const okRun = row.locator('[data-testid="run-row"][data-status="ok"]');
    await expect(okRun).toBeVisible({ timeout: 10_000 });

    // Open the run's session; the body was templated into the prompt.
    await okRun.getByTestId("run-open").click();
    // "Open session" lands on Chat by itself (24 Oct 2026).
    await expect(page.getByTestId("chat-view")).toBeVisible();
    await expect(page.getByTestId("user-message").filter({ hasText: "Payload: from hook" })).toBeVisible({ timeout: 10_000 });
  });

  // Fix round F1 (M3): on a host with no OS sandbox (the e2e boot pins "none"),
  // a self-build job cannot be enabled until the plain warning is acknowledged.
  test("enabling an unsandboxed self-build job needs the 'I understand' tick", async ({ page, server, request }) => {
    await registerProject(request, server, makeRepo(server.root, "ack-repo"), "ack");
    const h = { "x-vault-token": server.token };
    const created = await request.post(`${server.baseURL}/api/automations/jobs`, {
      headers: h,
      data: { name: "Self-build ack", kind: "self-build", projectId: "ack", schedule: { kind: "every", minutes: 60 } },
    });
    expect(created.status()).toBe(200);

    await gotoApp(page, server);
    await openOverlay(page, "automations");
    const row = page.getByTestId("job-row").filter({ hasText: "Self-build ack" });
    await expect(row.getByTestId("job-unsandboxed-warning")).toContainText("no build sandbox");
    await expect(row.getByTestId("job-enable-toggle")).toBeDisabled();
    await row.getByTestId("job-unsandboxed-ack").check();
    // The enable box is controlled by the server's answer, so click and then
    // assert the row's state (check() expects the box to flip synchronously).
    await row.getByTestId("job-enable-toggle").click();
    await expect(row).toHaveAttribute("data-enabled", "true");
    await expect(row.getByTestId("job-unsandboxed-warning")).toBeHidden();
    // Leave it disabled again so the scheduler never fires it during the run.
    await row.getByTestId("job-enable-toggle").click();
    await expect(row).toHaveAttribute("data-enabled", "false");
  });
});
