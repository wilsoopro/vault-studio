/**
 * e2e/wave4.spec.ts — wave 4 in the browser:
 *  - #6 the Command Centre's operating picture sits ABOVE the build controls:
 *    the four summary tiles, the built-in domain cards plus the cc-extra
 *    plugin card, and saved commands (Run shows the output; a Windows-only
 *    entry is disabled; a confirm entry asks first; a denylisted one is
 *    refused);
 *  - #7 preset chips fill the composer (and only the composer), the Deck
 *    panel lists the session's artifact and run, and "Save to vault" writes
 *    the transcript into vault.root (a second save asks before replacing);
 *  - #8 the Pipeline view's stage numbers match the APIs, and "Suggest next
 *    build" (mock pick agent) moves the last queued item to the top without
 *    starting a build.
 *  - phone width: no sideways scroll on Command Centre or Pipeline.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, appUrl, voiceCommandsOn } from "./fixtures";
import { makeRepo, registerProject } from "./builds-helpers";
import { pickAgent, pickApproval } from "./pickers";

const here = path.dirname(fileURLToPath(import.meta.url));
const ccExtra = path.join(here, "fixtures", "plugins", "cc-extra", "plugin.mjs");

type Server = { baseURL: string; token: string; home: string; root: string; restart: () => Promise<unknown> };
const h = (s: Server) => ({ "x-vault-token": s.token });

async function addItem(request: APIRequestContext, s: Server, title: string, priority: number): Promise<string> {
  const r = await request.post(`${s.baseURL}/api/backlog`, { headers: h(s), data: { projectId: "demo", title, priority } });
  expect(r.status()).toBe(201);
  return ((await r.json()) as { item: { id: string } }).item.id;
}

test.describe("wave 4: Command Centre, Command Deck, Pipeline", () => {
  test("operating picture above the build controls, with the plugin card and saved commands", async ({ page, server, request }) => {
    fs.mkdirSync(path.join(server.home, "plugins", "cc-extra"), { recursive: true });
    fs.copyFileSync(ccExtra, path.join(server.home, "plugins", "cc-extra", "plugin.mjs"));
    fs.writeFileSync(
      path.join(server.home, "commands.json"),
      JSON.stringify([
        { id: "echo", label: "Say hi", argv: ["echo", "hi"] },
        { id: "careful", label: "Careful one", argv: ["echo", "confirmed"], confirm: true },
        { id: "ps", label: "Windows task", argv: ["powershell", "-File", "task.ps1"] },
        { id: "push", label: "Force push", argv: ["git", "push", "--force"] },
      ]),
    );
    await server.restart();
    // Voice commands on: every card the server counts is drawn, so the tiles match its summary.
    await voiceCommandsOn(page);
    await page.goto(appUrl(server, "intro=skip&view=command-centre"));
    const picture = page.getByTestId("cc-operating-picture");
    await expect(picture).toBeVisible();
    // Above the build controls (the kill switch card).
    const pictureBox = (await picture.boundingBox())!;
    const killBox = (await page.getByTestId("cc-kill-switch").boundingBox())!;
    expect(pictureBox.y).toBeLessThan(killBox.y);

    for (const id of ["today", "build-loop", "connectors", "automations", "sync", "cc-extra"]) await expect(page.getByTestId(`cc-domain-${id}`)).toBeVisible();
    await expect(page.getByTestId("cc-domain-cc-extra")).toHaveAttribute("data-tone", "warn");
    const snap = (await (await request.get(`${server.baseURL}/api/command-centre/snapshot`, { headers: h(server) })).json()) as { summary: { errors: number; attention: number; healthy: number; domains: number } };
    await expect(page.getByTestId("cc-tile-error")).toContainText(String(snap.summary.errors));
    await expect(page.getByTestId("cc-tile-warn")).toContainText(String(snap.summary.attention));
    await expect(page.getByTestId("cc-tile-idle")).toContainText(String(snap.summary.domains));

    await page.getByTestId("cc-command-run-echo").click();
    await expect(page.getByTestId("cc-command-result-echo")).toContainText("hi");
    await expect(page.getByTestId("cc-command-run-ps")).toBeDisabled();
    await expect(page.getByTestId("cc-command-ps")).toContainText("Other OS only");

    await page.getByTestId("cc-command-run-careful").click();
    await expect(page.getByTestId("cc-command-confirm")).toBeVisible();
    await page.getByTestId("cc-command-confirm-confirm").click();
    await expect(page.getByTestId("cc-command-result-careful")).toContainText("confirmed");

    await page.getByTestId("cc-command-run-push").click();
    await expect(page.getByTestId("cc-command-result-push")).toContainText(/refused: denylist/);
  });

  test("preset chips fill the composer; the Deck shows artifacts and runs and saves to the vault", async ({ page, server, request }) => {
    fs.writeFileSync(path.join(server.home, "presets.json"), JSON.stringify([{ id: "summarise", label: "Summarise", prompt: "Summarise this thread in three bullets." }]));
    const vault = path.join(fs.realpathSync(server.root), "vault");
    fs.mkdirSync(vault, { recursive: true });
    expect((await request.post(`${server.baseURL}/api/config/home`, { headers: h(server), data: { vault: { root: vault } } })).status()).toBe(200);
    await page.goto(appUrl(server));
    await page.getByTestId("sidebar").waitFor({ state: "visible" });

    await page.getByTestId("preset-summarise").click();
    await expect(page.getByTestId("composer-input")).toHaveValue("Summarise this thread in three bullets.");
    // A chip only fills the draft: nothing was sent.
    await expect(page.getByTestId("assistant-message")).toHaveCount(0);

    // Write a file through the agent. The default "general" agent has no
    // write_file in its tool allowlist (enforced at dispatch, server/sse.ts),
    // so pick the "coder" agent, which can write; trust mode auto-approves it.
    const target = path.join(fs.realpathSync(server.root), "out", "report.md");
    await pickAgent(page, "coder");
    await pickApproval(page, "trust");
    await page.getByTestId("composer-input").fill(`First question about the report\nCALL:write_file:${JSON.stringify({ path: target, content: "# Report\n" })}`);
    await page.getByTestId("send-button").click();
    await expect(page.getByTestId("assistant-message").last()).toContainText("returned");
    expect(fs.readFileSync(target, "utf8")).toBe("# Report\n");

    await page.getByTestId("deck-toggle").click();
    await expect(page.getByTestId("deck-panel")).toBeVisible();
    await expect(page.getByTestId("deck-artifacts")).toContainText("report.md");
    await expect(page.getByTestId("deck-run").first()).toContainText("First question");
    await page.getByTestId("deck-artifacts").getByText("report.md").click();
    await expect(page.getByTestId("deck-preview")).toContainText("# Report");

    await page.getByTestId("deck-export").click();
    await expect(page.getByTestId("deck-msg")).toContainText("Saved to the vault: Sessions/");
    const files = fs.readdirSync(path.join(vault, "Sessions"));
    expect(files).toHaveLength(1);
    expect(fs.readFileSync(path.join(vault, "Sessions", files[0]!), "utf8")).toContain("First question about the report");
    await page.getByTestId("deck-export").click();
    await expect(page.getByTestId("deck-export-overwrite")).toBeVisible();
    await page.getByTestId("deck-export-overwrite").click();
    await expect(page.getByTestId("deck-msg")).toContainText("Saved to the vault");
  });

  test("Pipeline: stage numbers match the APIs; Suggest next moves an item to the top and builds nothing", async ({ page, server, request }) => {
    const repo = makeRepo(server.root);
    await registerProject(request, server, repo);
    await addItem(request, server, "Top by priority", 90);
    const low = await addItem(request, server, "Picked by the agent", 10);
    const buildsBefore = await (await request.get(`${server.baseURL}/api/builds`, { headers: h(server) })).json();

    await page.goto(appUrl(server, "intro=skip&view=pipeline"));
    await expect(page.getByTestId("pipeline-view")).toBeVisible();
    await expect(page.getByTestId("pipeline-stage-value-candidates")).toHaveText("2");
    await expect(page.getByTestId("pipeline-stage-value-build")).toHaveText("0");
    await expect(page.getByTestId("pipeline-blocker-capture-off")).toBeVisible();
    await expect(page.getByTestId("pipeline-next-item").first()).toContainText("Top by priority");

    await page.getByTestId("pipeline-pick").click();
    await expect(page.getByTestId("pipeline-pick-result")).toContainText("Picked by the agent");
    await expect(page.getByTestId("pipeline-next-item").first()).toContainText("Picked by the agent");
    await expect(page.getByTestId("pipeline-next-item").first()).toHaveAttribute("data-picked", "true");
    await expect(page.getByTestId("pipeline-trace-pick")).toContainText("Picked by the agent");
    await expect(page.getByTestId("pipeline-stage-value-decide")).toHaveText("1");

    const items = ((await (await request.get(`${server.baseURL}/api/backlog?projectId=demo`, { headers: h(server) })).json()) as { items: { id: string }[] }).items;
    expect(items[0]!.id).toBe(low);
    expect(await (await request.get(`${server.baseURL}/api/builds`, { headers: h(server) })).json()).toEqual(buildsBefore);
    const trace = fs.readFileSync(path.join(server.home, "pipeline-trace.jsonl"), "utf8").trim().split("\n");
    expect(trace).toHaveLength(1);
    expect(JSON.parse(trace[0]!)).toMatchObject({ kind: "pick", chosen: low });
  });
});

test.describe("wave 4 at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("Command Centre and Pipeline have no sideways scroll", async ({ page, server }) => {
    for (const view of ["command-centre", "pipeline"] as const) {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await expect(page.getByTestId(`${view === "pipeline" ? "pipeline" : "command-centre"}-view`)).toBeVisible();
      if (view === "command-centre") await expect(page.getByTestId("cc-domain-sync")).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, view).toBeLessThanOrEqual(1);
    }
  });
});

// Deleted (Phase B): the old `.vs-topbar` view-tab row is gone — views live in
// the left NavRail now, so "no topbar button is clipped" no longer applies.
// Rail layout and no sideways overflow at desktop and phone width are covered
// by e2e/navigation.spec.ts ("destination navigation" and "narrow screens").
