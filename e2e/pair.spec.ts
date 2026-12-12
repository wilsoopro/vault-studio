/**
 * e2e/pair.spec.ts — "Log in my phone" (qr-pair), end to end.
 *
 * A signed-in browser makes a one-time code in Settings; a FRESH browser
 * context (no cookie — standing in for the phone) opens the pairing link and
 * lands signed in on /. Opening the same link again is refused with the vague
 * "expired" page. The Cmd-K entry opens the same panel with a code ready.
 * The friendlier /login (sign-in page + paste-your-token form) is driven too.
 *
 * The QR encodes the link; the test reads the link from the /api/pair
 * response rather than decoding the image (the image is unit-tested).
 */
import type { Page } from "@playwright/test";
import { test, expect, gotoApp, openSettings, openSettingsSection } from "./fixtures";

/** Click "Log in my phone" in Settings and return the pairing link the QR shows. */
async function makeCode(page: Page): Promise<string> {
  const resP = page.waitForResponse((r) => r.url().endsWith("/api/pair") && r.request().method() === "POST");
  await page.getByTestId("pair-start").click();
  const res = await resP;
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { url: string; code: string };
  await expect(page.getByTestId("pair-qr")).toBeVisible();
  return body.url;
}

test.describe("log in my phone (QR pairing)", () => {
  test("Settings -> code -> a fresh browser opens the link and lands signed in; reuse is refused", async ({ page, server, browser }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "phone");
    await expect(page.getByTestId("phone-pair-section")).toBeVisible();
    const url = await makeCode(page);

    // The QR panel: countdown from 2:00, New code, and the loopback warning
    // (the e2e server is on 127.0.0.1 with no VAULT_STUDIO_PUBLIC_URL).
    await expect(page.getByTestId("pair-countdown")).toHaveText(/^[12]:\d\d$/);
    await expect(page.getByTestId("pair-new")).toBeVisible();
    await expect(page.getByTestId("pair-loopback-warning")).toContainText("VAULT_STUDIO_PUBLIC_URL");
    // The code is not printed on the page, and the link never carries the login token.
    const code = new URL(url).searchParams.get("code")!;
    expect(await page.content()).not.toContain(code);
    expect(url).not.toContain(server.token);
    expect(url.startsWith(`${server.baseURL}/pair?code=`)).toBe(true);

    // "The phone": a brand-new context with no cookie.
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const p = await phone.newPage();
      await p.goto(url);
      // 303 -> / and the SPA boots signed in.
      await expect(p).toHaveURL(`${server.baseURL}/`);
      await expect(p.getByTestId("sidebar")).toBeAttached();
      await expect(p.getByTestId("auth-error")).toHaveCount(0);
      const cookies = await phone.cookies();
      expect(cookies.find((c) => c.name.startsWith("vault_token_"))?.httpOnly).toBe(true);

      // A second context reusing the same link is refused.
      const thief = await browser.newContext();
      try {
        const t = await thief.newPage();
        const res = await t.goto(url);
        expect(res?.status()).toBe(410);
        await expect(t.getByText("This code has expired - make a new one on your PC")).toBeVisible();
        expect((await thief.cookies()).find((c) => c.name.startsWith("vault_token_"))).toBeUndefined();
      } finally {
        await thief.close();
      }
    } finally {
      await phone.close();
    }

    // New code replaces the QR with a different link.
    const resP = page.waitForResponse((r) => r.url().endsWith("/api/pair"));
    await page.getByTestId("pair-new").click();
    const next = (await (await resP).json()) as { url: string };
    expect(next.url).not.toBe(url);
    await expect(page.getByTestId("pair-qr")).toBeVisible();
  });

  test("the Cmd-K palette entry opens Settings with a code ready", async ({ page, server }) => {
    await gotoApp(page, server);
    await page.keyboard.press("Control+k");
    await page.getByTestId("palette-input").fill("phone");
    const resP = page.waitForResponse((r) => r.url().endsWith("/api/pair"));
    await page.getByTestId("palette-cmd-phone-pair").click();
    expect((await resP).status()).toBe(200);
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("pair-qr")).toBeVisible();
    await expect(page.getByTestId("pair-countdown")).toBeVisible();
  });

  test("the QR stays dark-on-white in all seven themes", async ({ page, server }) => {
    await gotoApp(page, server);
    await openSettings(page);
    await openSettingsSection(page, "phone");
    await makeCode(page);
    for (const theme of ["dark", "light", "solarized-light", "nord", "high-contrast", "sepia", "ocean"]) {
      // The theme picker and the QR are two sections of Look & devices: one shows at a time.
      await openSettingsSection(page, "appearance");
      await page.getByTestId(`theme-option-${theme}`).click();
      await openSettingsSection(page, "phone");
      const qr = page.getByTestId("pair-qr");
      expect(await qr.locator("rect").getAttribute("fill")).toBe("#ffffff");
      expect(await qr.locator("path").getAttribute("fill")).toBe("#000000");
      // The CSS background behind the svg is white too.
      expect(await qr.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 255, 255)");
    }
  });
});

test.describe("friendlier /login", () => {
  test("a browser gets the sign-in page; pasting the token signs in and lands on /", async ({ browser, server }) => {
    const ctx = await browser.newContext();
    try {
      const p = await ctx.newPage();
      await p.goto(`${server.baseURL}/login`);
      await expect(p.getByRole("heading", { name: /sign in/i })).toBeVisible();
      // A wrong token re-shows the form with an error and sets no cookie.
      await p.getByLabel("Access token").fill("not-the-token");
      await p.getByRole("button", { name: "Sign in" }).click();
      await expect(p.getByRole("alert")).toContainText(/didn.t work/i);
      expect((await ctx.cookies()).find((c) => c.name.startsWith("vault_token_"))).toBeUndefined();
      // The right token signs in; the token never appears in the URL.
      await p.getByLabel("Access token").fill(server.token);
      await p.getByRole("button", { name: "Sign in" }).click();
      await expect(p).toHaveURL(`${server.baseURL}/`);
      await expect(p.getByTestId("sidebar")).toBeAttached();
      expect(p.url()).not.toContain(server.token);
    } finally {
      await ctx.close();
    }
  });

  test("an unauthenticated SPA offers the sign-in page", async ({ browser, server }) => {
    const ctx = await browser.newContext();
    try {
      const p = await ctx.newPage();
      await p.goto(`${server.baseURL}/`);
      await expect(p.getByTestId("auth-error")).toBeVisible();
      await p.getByTestId("auth-error-signin").click();
      await expect(p).toHaveURL(`${server.baseURL}/login`);
      await expect(p.getByLabel("Access token")).toBeVisible();
    } finally {
      await ctx.close();
    }
  });
});
