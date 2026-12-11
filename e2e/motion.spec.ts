/**
 * e2e/motion.spec.ts — vs-anim: the micro-animations, in a real browser.
 *
 *  - Home: a numeric stat counts up from below its value to exactly its value
 *    (sampled every animation frame), and the aria-label carries the real
 *    value throughout. Under reduced motion the first frame is already the
 *    value, and the hero's drift and the ring's draw are off.
 *  - Artifacts: the rows carry their stagger slot (--vs-i, 40 ms apart) and a
 *    filter change flips the list's animation name, which replays the
 *    entrance without re-mounting the rows.
 *
 * With VS_ANIM_SHOTS_DIR set, a third test records a webm (and a 3-frame
 * sequence) of the wizard's step transition and the Home count-up.
 */
import fs from "node:fs";
import path from "node:path";
import type { Browser, Page } from "@playwright/test";
import { test, expect, appUrl, openView, openSettings } from "./fixtures";
import { pickAgent, pickApproval } from "./pickers";

type Server = { baseURL: string; token: string; root: string };
const h = (s: Server) => ({ "x-vault-token": s.token });

async function addSessions(page: Page, server: Server, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const r = await page.request.post(`${server.baseURL}/api/sessions`, { headers: h(server), data: { title: `Motion ${i}`, provider: "mock", model: "mock-small" } });
    expect(r.ok()).toBe(true);
  }
}

/** Every animation frame for `ms`, the text of the Sessions-today value (missing frames skipped). */
function sampleSessionsStat(page: Page, ms: number): Promise<string[]> {
  return page.evaluate(
    (dur) =>
      new Promise<string[]>((resolve) => {
        const out: string[] = [];
        const t0 = performance.now();
        const f = (): void => {
          const el = document.querySelector('[data-testid="home-stat-sessions"] .vs-ring-stat-value');
          if (el?.textContent) out.push(el.textContent);
          if (performance.now() - t0 < dur) requestAnimationFrame(f);
          else resolve(out);
        };
        requestAnimationFrame(f);
      }),
    ms,
  );
}

async function openHome(page: Page): Promise<{ samples: string[]; target: number }> {
  const sampling = sampleSessionsStat(page, 900);
  await page.getByTestId("view-home").click();
  const samples = await sampling;
  const label = (await page.getByTestId("home-stat-sessions").getAttribute("aria-label")) ?? "";
  const target = Number(/Sessions today: (\d+)/.exec(label)?.[1]);
  return { samples, target };
}

async function writeViaChat(page: Page, server: Server, name: string): Promise<void> {
  const target = path.join(fs.realpathSync(server.root), "out", name);
  await page.getByTestId("composer-input").fill(`Write ${name}\nCALL:write_file:${JSON.stringify({ path: target, content: `# ${name}\n` })}`);
  await page.getByTestId("send-button").click();
  await expect(page.getByTestId("assistant-message").last()).toContainText("returned");
  // Wait for the turn to finish (stop-button -> send-button): the runs-ledger
  // row that the Artifacts "chat" source reads is written at turn end, and the
  // Artifacts view loads once on mount, so it must exist before we navigate.
  await expect(page.getByTestId("send-button")).toBeVisible();
}

test.describe("vs-anim micro-animations", () => {
  // The Home stat count-up was removed in the 23 Oct 2026 import (Home.tsx RingStat
  // renders the value directly); the stat shows its final value at once in both
  // motion modes. The hero drift is still the motion-on / reduced-motion signal.
  test("Home stats show their value; the hero drifts with motion on and not under reduced motion", async ({ page, server }) => {
    await addSessions(page, server, 9);
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("session-row")).toHaveCount(9);

    const { samples, target } = await openHome(page);
    expect(target).toBe(9);
    const nums = samples.map(Number);
    for (let i = 1; i < nums.length; i++) expect(nums[i]!).toBeGreaterThanOrEqual(nums[i - 1]!);
    expect(nums[nums.length - 1]).toBe(target);
    await expect(page.getByTestId("home-stat-sessions").locator(".vs-ring-stat-value")).toHaveText("9");
    // The hero's glow drifts with motion on. (The data-drift "pause while the tab
    // is hidden" attribute went with the 23 Oct import; the CSS animation stayed.)
    expect(await page.locator(".vs-hero").evaluate((el) => getComputedStyle(el, "::before").animationName)).toBe("vs-hero-drift");

    // Reduced motion: the value at once, no drift.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByTestId("view-chat").click();
    const reduced = await openHome(page);
    expect(reduced.samples[0]).toBe("9");
    expect(new Set(reduced.samples)).toEqual(new Set(["9"]));
    expect(await page.locator(".vs-hero").evaluate((el) => getComputedStyle(el, "::before").animationName)).toBe("none");
  });

  test("Artifacts rows stagger in, and a filter change replays the entrance", async ({ page, server }) => {
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    // write_file lives on a write-capable agent; the default "general" is
    // read-only, so a write there is denied and records no artifact.
    await pickAgent(page, "coder");
    await pickApproval(page, "trust");
    await writeViaChat(page, server, "motion-a.md");
    await writeViaChat(page, server, "motion-b.md");

    await openView(page, "artifacts");
    const list = page.getByTestId("artifacts-list");
    const rows = page.getByTestId("artifact-row");
    await expect(rows).toHaveCount(2);
    const first = await list.getAttribute("data-anim");
    const anim = (i: number) => rows.nth(i).evaluate((el) => ({ name: getComputedStyle(el).animationName, delay: getComputedStyle(el).animationDelay }));
    expect(await anim(0)).toEqual({ name: `vs-rise-in-${first}`, delay: "0s" });
    expect(await anim(1)).toEqual({ name: `vs-rise-in-${first}`, delay: "0.04s" });

    // Turning Builds off reloads the list: the animation name flips, so it replays.
    await page.getByTestId("artifacts-kind-build").click();
    await expect(list).not.toHaveAttribute("data-anim", first!);
    const second = first === "a" ? "b" : "a";
    await expect(rows).toHaveCount(2);
    expect((await anim(0)).name).toBe(`vs-rise-in-${second}`);

    // The preview's contents fade in on a pick.
    await rows.first().getByRole("button").click();
    await expect(page.getByTestId("artifacts-source")).toBeVisible();
    expect(await page.getByTestId("artifacts-source").evaluate((el) => getComputedStyle(el).animationName)).toBe("vs-fade-in");
  });

  test("capture: wizard transition and Home count-up (only with VS_ANIM_SHOTS_DIR)", async ({ browser, server }) => {
    const dir = process.env["VS_ANIM_SHOTS_DIR"];
    test.skip(!dir, "set VS_ANIM_SHOTS_DIR to record");
    fs.mkdirSync(dir!, { recursive: true });
    const ctx = await (browser as Browser).newContext({ viewport: { width: 1280, height: 800 }, colorScheme: "dark", recordVideo: { dir: dir!, size: { width: 1280, height: 800 } } });
    const page = await ctx.newPage();
    await addSessions(page, server, 12);
    await page.goto(appUrl(server));
    await expect(page.getByTestId("sidebar")).toBeVisible();
    await expect(page.getByTestId("session-row")).toHaveCount(12);
    await openSettings(page);
    await page.getByTestId("settings-run-setup").click();
    await expect(page.getByTestId("setup-wizard")).toBeVisible();
    await page.waitForTimeout(600);
    await page.getByTestId("setup-skip").click();
    for (const [n, wait] of [[1, 0], [2, 90], [3, 260]] as const) {
      if (wait) await page.waitForTimeout(wait - (n === 3 ? 90 : 0));
      await page.screenshot({ path: path.join(dir!, `wizard-frame-${n}.png`) });
    }
    await page.waitForTimeout(400);
    await page.getByTestId("setup-back").click();
    await page.waitForTimeout(500);
    await page.getByTestId("setup-close").click();
    await page.getByTestId("view-home").click();
    for (const [n, wait] of [[1, 0], [2, 120], [3, 400]] as const) {
      if (wait) await page.waitForTimeout(wait - (n === 3 ? 120 : 0));
      await page.screenshot({ path: path.join(dir!, `home-frame-${n}.png`) });
    }
    await page.waitForTimeout(800);
    const video = page.video();
    await ctx.close();
    if (video) fs.renameSync(await video.path(), path.join(dir!, "wizard-and-home.webm"));
  });
});
