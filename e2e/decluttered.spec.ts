/**
 * e2e/decluttered.spec.ts — package F (FINAL-REVIEW §7): proof that Home and
 * the Command Centre no longer read as "boxes inside boxes".
 *
 * At 1280x800 on a fresh install it counts BORDERED CONTAINERS inside each
 * view: elements with a solid/dashed border >= 1px on all four sides and an
 * area > 2500 px² (form controls, buttons and chips are controls, not
 * containers, so they are left out). It also checks the Home section numbers
 * read 01, 02, … in DOM order.
 *
 * Env knobs (all optional):
 *   VS_MEASURE_ONLY=1   record the numbers without asserting the targets
 *                       (used for the BEFORE reading).
 *   VS_MEASURE_OUT=path write the readings as JSON to that file.
 *   VS_SHOTS_DIR=dir    also save the review screenshots there.
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect, appUrl, trackLoads } from "./fixtures";

const MEASURE_ONLY = process.env["VS_MEASURE_ONLY"] === "1";
const OUT = process.env["VS_MEASURE_OUT"];
const SHOTS = process.env["VS_SHOTS_DIR"];

/**
 * Targets from the task brief (Home <= 5, Command Centre <= 12). The Command
 * Centre budget was raised to 13 on 2026-10-24 (the owner): the page carries six
 * status cards, the kill switch and six section cards (New build, Builds,
 * Engines, Projects, Backlog, Automations), and the owner kept every card.
 * Raised to 14 on 2026-12-04 (the owner): the workflow recorder gets its own
 * status card so it can be found from the Command Centre.
 */
const HOME_MAX = 5;
const CC_MAX = 14;

interface Reading {
  count: number;
  anySide: number;
  items: string[];
}

/** Count bordered containers under the element with `testId`. */
async function borderedContainers(page: Page, testId: string): Promise<Reading> {
  return page.evaluate((id) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    if (!root) return { count: -1, anySide: -1, items: [] };
    const controls = "input,select,textarea,button.vs-btn,.vs-chip,.vs-inbox-chip,summary";
    const sides = ["Top", "Right", "Bottom", "Left"] as const;
    const items: string[] = [];
    let anySide = 0;
    for (const el of [root, ...root.querySelectorAll("*")]) {
      if (el.matches(controls)) continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height <= 2500) continue;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const on = sides.filter((s) => /solid|dashed/.test(cs.getPropertyValue(`border-${s.toLowerCase()}-style`)) && parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) >= 1);
      if (on.length > 0) anySide += 1;
      if (on.length < 4) continue;
      const tid = (el as HTMLElement).dataset["testid"];
      items.push(`${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join("")}${tid ? `[${tid}]` : ""}`);
    }
    return { count: items.length, anySide, items };
  }, testId);
}

async function open(page: Page, server: { baseURL: string; token: string }, view: string, testId: string, theme = "dark"): Promise<void> {
  await page.addInitScript((t) => window.localStorage.setItem("vault-studio.theme", t), theme);
  // Each card loads its own API: wait until those reads are done (SSE keeps
  // the network busy, so networkidle never fires).
  const loaded = trackLoads(page);
  await page.goto(appUrl(server, `intro=skip&view=${view}`));
  await page.getByTestId(testId).waitFor({ state: "visible" });
  await loaded();
}

test.describe("decluttered Home and Command Centre (package F)", () => {
  test("bordered containers, section order and screenshots at 1280x800", async ({ browser, server }) => {
    const readings: Record<string, unknown> = {};
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();

    await open(page, server, "home", "home-view");
    readings["home"] = await borderedContainers(page, "home-view");
    const heads = await page.locator("[data-testid=home-view] .vs-home-head .vs-eyebrow:first-child").allTextContents();
    readings["homeHeads"] = heads;

    const loaded = trackLoads(page);
    await page.goto(appUrl(server, "intro=skip&view=command-centre"));
    await page.getByTestId("command-centre-view").waitFor({ state: "visible" });
    await loaded();
    readings["commandCentre"] = await borderedContainers(page, "command-centre-view");
    await ctx.close();

    if (OUT) fs.writeFileSync(OUT, JSON.stringify(readings, null, 2));
    console.log(JSON.stringify(readings, null, 2));

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      for (const theme of ["light", "matrix"]) {
        const c = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const p = await c.newPage();
        for (const [view, tid] of [["home", "home-view"], ["command-centre", "command-centre-view"], ["chat", "sidebar"]] as const) {
          await open(p, server, view, tid, theme);
          await p.screenshot({ path: path.join(SHOTS, `${view}-${theme}-1280.png`) });
        }
        await c.close();
      }
      const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const pp = await phone.newPage();
      await open(pp, server, "home", "home-view", "light");
      await pp.screenshot({ path: path.join(SHOTS, "home-light-390.png"), fullPage: true });
      await phone.close();
    }

    if (MEASURE_ONLY) return;
    const home = readings["home"] as Reading;
    const cc = readings["commandCentre"] as Reading;
    expect(home.count, home.items.join("\n")).toBeLessThanOrEqual(HOME_MAX);
    expect(cc.count, cc.items.join("\n")).toBeLessThanOrEqual(CC_MAX);
    // Section numbers read 01, 02, … in DOM order (top to bottom).
    expect(heads).toEqual(heads.map((_, i) => String(i + 1).padStart(2, "0")));
  });
});
