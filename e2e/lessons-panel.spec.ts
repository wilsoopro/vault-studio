/**
 * e2e/lessons-panel.spec.ts — the Lessons panel UI fixes.
 *
 *  1. A lesson row shows BOTH numbers as labelled values: "confidence 0.85"
 *     (next to the kept bar) and "health 0.77", each with an explanatory
 *     tooltip, so the two can no longer be confused.
 *  3. After "Activate all" on imported lessons, the stale "… not applied until
 *     you activate them" import status line is replaced by a short confirmation.
 *
 * Driven against the mock-provider boot server (e2e/boot.ts); lessons are seeded
 * through the real token-gated API, exactly as the screenshot driver does.
 */
import { test, expect, gotoApp, openOverlay } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";

interface Srv {
  baseURL: string;
  token: string;
}

/** Create one lesson through the API; returns its id. */
async function createLesson(
  request: APIRequestContext,
  server: Srv,
  body: { trigger: string; action: string; confidence?: number },
): Promise<string> {
  const res = await request.post(`${server.baseURL}/api/lessons`, {
    headers: { "x-vault-token": server.token },
    data: { scope: "project", ...body },
  });
  if (res.status() !== 200) throw new Error(`seed lesson failed: ${res.status()} ${await res.text()}`);
  return ((await res.json()) as { lesson: { id: string } }).lesson.id;
}

async function openLessons(page: Page): Promise<void> {
  await openOverlay(page, "lessons");
  await page.getByTestId("lessons-page").waitFor();
  await page.getByTestId("tab-lessons").click();
}

const row = (page: Page, id: string) => page.locator(`[data-testid="lesson-row"][data-lesson-id="${id}"]`);

test.describe("lessons panel UI", () => {
  test("a lesson row labels both the confidence number and the health number", async ({ page, server, request }) => {
    const id = await createLesson(request, server, {
      trigger: "writing unit tests",
      action: "Always include at least one error-case assertion, not just the happy path.",
      confidence: 0.85,
    });

    await gotoApp(page, server);
    await openLessons(page);
    const r = row(page, id);
    await r.waitFor();

    // Confidence is now a labelled NUMBER (not only a bar + hover tooltip).
    const conf = r.getByTestId("lesson-confidence-value");
    await expect(conf).toContainText(/confidence\s+0\.85/);
    await expect(conf).toHaveAttribute("title", /sure/i);

    // The confidence bar is kept.
    await expect(r.getByTestId("lesson-confidence")).toBeVisible();

    // The health number is explicitly labelled "health <score>" (not a bare
    // heart figure that reads like a confidence), with its own tooltip.
    const health = r.getByTestId("lesson-health");
    await expect(health).toContainText(/health\s+0\.\d\d/);
    await expect(health).toHaveAttribute("title", /applied|worked/i);
  });

  test("Activate all replaces the import status line with a confirmation", async ({ page, server }) => {
    await gotoApp(page, server);
    await openLessons(page);

    const doc = {
      schema: "vault-studio/lessons",
      version: 1,
      exportedAt: Date.now(),
      lessons: [
        { trigger: "reviewing pull requests", action: "Check the test plan section before approving." },
        { trigger: "writing release notes", action: "Lead with user-visible changes; link the tracking issue." },
      ],
    };

    // Drive the two-step import through the UI so the transfer status line is set
    // (the bug is that it then survives Activate all).
    await page.getByTestId("lessons-import-file").setInputFiles({
      name: "import.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await page.getByTestId("lessons-import-preview").waitFor();
    await page.getByTestId("lessons-import-confirm").click();
    await page.getByTestId("pending-lessons").waitFor();

    // Pre-condition: the import status line is shown and says "not applied".
    const status = page.getByTestId("lessons-transfer-status");
    await expect(status).toContainText(/not applied until you activate/i);

    // Activate all (a window.confirm precedes it).
    page.once("dialog", (d) => void d.accept());
    await page.getByTestId("lessons-activate-all").click();
    await page.getByTestId("pending-lessons").waitFor({ state: "hidden" });

    // The stale "… not applied until you activate them" line is gone, replaced
    // by a short confirmation naming the count.
    await expect(status).not.toContainText(/not applied until you activate/i);
    await expect(status).toContainText(/Activated 2 lesson/i);
  });
});
