/**
 * e2e/wave6.spec.ts — wave 6 in the browser, against the mock provider:
 *   #18 Health: one card per configured probe, each ok|warning|error, the
 *       summary pills, and Copy fix putting the fix text on the clipboard
 *       (the page never runs it);
 *   #19 Services: a fixture service on a free port goes from Offline to
 *       Online after Start (argv launcher), its Open link is 127.0.0.1, and
 *       Stop brings it down; a shell-string entry is shown as invalid;
 *   #20 CLI: `echo x` streams x with exit 0 and saves into the vault; a
 *       shell-looking line is passed as plain arguments; with shell strings
 *       allowed, a shell line shows an approval card first and runs only
 *       after "Run this once";
 *   #21 Settings → Home: the greeting preview, a client-side refusal of a
 *       bad timezone, and a round-trip of the name and the brief block;
 *   phone width: no sideways scroll on the three new views.
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test, expect, appUrl, openSettings, openSettingsSection, type ServerHandle } from "./fixtures";

function patchConfig(server: ServerHandle, patch: Record<string, unknown>): void {
  const file = path.join(server.home, "config.json");
  const cur = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  fs.writeFileSync(file, JSON.stringify({ ...cur, ...patch }));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      const port = typeof a === "object" && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

/** A fixture service FILE (argv-rule safe: `node <file>`) that listens on argv[2]. */
function writeServiceScript(dir: string): string {
  const file = path.join(dir, "fixture-service.mjs");
  fs.writeFileSync(
    file,
    [
      'import net from "node:net";',
      "const port = Number(process.argv[2]);",
      "const s = net.createServer((c) => c.end());",
      's.listen(port, "127.0.0.1", () => console.log(`fixture service listening on ${port}`));',
      'process.on("SIGTERM", () => s.close(() => process.exit(0)));',
    ].join("\n"),
  );
  return file;
}

test.describe("wave 6", () => {
  test("#18 Health: a card per probe with ok|warning|error, and Copy fix copies the fix text", async ({ page, server, context }) => {
    patchConfig(server, { health: { probes: [{ kind: "provider" }, { kind: "mcp" }, { kind: "cli" }, { kind: "vault" }, { kind: "disk" }, { kind: "provider", id: "missing", label: "Old provider", provider: "gone" }] } });
    await server.restart();
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(appUrl(server, "intro=skip&view=health"));
    await expect(page.getByTestId("health-view")).toBeVisible();
    await expect(page.getByTestId("section-intro-health")).toBeVisible();
    // Fix3: the six configured probes, then the built-in Shell isolation row.
    await expect(page.getByTestId("health-probe")).toHaveCount(7);
    await expect(page.locator('[data-testid="health-probe"][data-id="shell-isolation"]')).toBeVisible();
    for (const status of await page.getByTestId("health-probe").evaluateAll((els) => els.map((e) => e.getAttribute("data-status")))) {
      expect(["ok", "warning", "error"]).toContain(status);
    }
    await expect(page.locator('[data-testid="health-probe"][data-id="provider"]')).toHaveAttribute("data-status", "ok");
    await expect(page.locator('[data-testid="health-probe"][data-id="vault"]')).toHaveAttribute("data-status", "warning");
    await expect(page.locator('[data-testid="health-probe"][data-id="missing"]')).toHaveAttribute("data-status", "error");
    await expect(page.getByTestId("health-count-error")).toContainText("1 error");
    // The disk probe has a copyable fix only when it is low; force one with a 100% warn line.
    patchConfig(server, { health: { probes: [{ kind: "disk", warnBelowPct: 100, errorBelowPct: 0 }] } });
    await server.restart();
    await page.goto(appUrl(server, "intro=skip&view=health"));
    // Fix3: plus the built-in Shell isolation row, whose fix is text only (no command to copy).
    await expect(page.getByTestId("health-probe")).toHaveCount(2);
    const fix = (await page.getByTestId("health-fix-command").textContent()) ?? "";
    expect(fix).toMatch(/^du -sh /);
    await page.getByTestId("health-copy-fix").click();
    await expect(page.getByTestId("health-copy-fix")).toHaveText("Copied");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(fix);
  });

  test("#19 Services: Start brings a fixture service Online on 127.0.0.1, Stop takes it down", async ({ page, server }) => {
    const port = await freePort();
    const script = writeServiceScript(server.root);
    fs.writeFileSync(
      path.join(server.home, "services.json"),
      JSON.stringify([
        { id: "fixture", label: "Fixture service", description: "listens on a free port", port, argv: ["node", script, String(port)] },
        { id: "bad", label: "Shell string", port: port + 1, command: "npm start" },
      ]),
    );
    await page.goto(appUrl(server, "intro=skip&view=services"));
    await expect(page.getByTestId("services-view")).toBeVisible();
    const tile = page.locator('[data-testid="service-tile"][data-id="fixture"]');
    await expect(tile).toHaveAttribute("data-state", "offline");
    // Edition 3: Open shows only while the port answers.
    await expect(tile.getByTestId("service-open")).toHaveCount(0);
    await expect(page.locator('[data-testid="service-tile"][data-id="bad"]')).toHaveAttribute("data-state", "invalid");
    await tile.getByTestId("service-start").click();
    await expect(tile).toHaveAttribute("data-state", "online", { timeout: 15_000 });
    await expect(tile.getByTestId("service-open")).toHaveAttribute("href", `http://127.0.0.1:${port}/`);
    await tile.getByTestId("service-log").click();
    await expect(tile.getByTestId("service-log-text")).toContainText("fixture service listening");
    await tile.getByTestId("service-stop").click();
    await page.getByTestId("services-refresh").click();
    await expect(tile).toHaveAttribute("data-state", "offline", { timeout: 15_000 });
  });

  test("#20 CLI: echo x streams x, exit 0, and saves into the vault; operators are plain arguments", async ({ page, server }) => {
    const vault = path.join(server.root, "vault");
    fs.mkdirSync(vault, { recursive: true });
    patchConfig(server, { vault: { root: vault } });
    await server.restart();
    await page.goto(appUrl(server, "intro=skip&view=cli"));
    await expect(page.getByTestId("cli-view")).toBeVisible();
    // No shell-string mode unless the user turned it on.
    await expect(page.getByTestId("cli-mode-shell")).toHaveCount(0);
    await page.getByTestId("cli-input").fill("echo x");
    await page.getByTestId("cli-run").click();
    await expect(page.getByTestId("cli-output")).toHaveText("x\n");
    await expect(page.getByTestId("cli-status")).toContainText("exit 0");
    await page.getByTestId("cli-save").click();
    await expect(page.getByTestId("cli-saved")).toContainText("Saved to CLI/");
    const saved = fs.readdirSync(path.join(vault, "CLI"));
    expect(saved).toHaveLength(1);
    expect(fs.readFileSync(path.join(vault, "CLI", saved[0]!), "utf8")).toContain("echo x");

    // `|` is not a pipe here: echo prints it.
    await page.getByTestId("cli-input").fill("echo a | wc -l");
    await expect(page.getByTestId("cli-warning")).toContainText("not a shell");
    await page.getByTestId("cli-run").click();
    await expect(page.getByTestId("cli-output")).toHaveText("a | wc -l\n");

    // A shell is refused even when typed as argv.
    await page.getByTestId("cli-input").fill("sh -c 'echo hi'");
    await page.getByTestId("cli-run").click();
    await expect(page.getByTestId("cli-error")).toContainText("Refused");
  });

  test("#20 CLI: an allowed shell string runs only after its own approval card", async ({ page, server }) => {
    patchConfig(server, { cliPanel: { allowShell: true } });
    await server.restart();
    const marker = path.join(server.root, "shell-ran.txt");
    await page.goto(appUrl(server, "intro=skip&view=cli"));
    await page.getByTestId("cli-mode-shell").click();
    await page.getByTestId("cli-input").fill(`echo one && touch ${marker}`);
    await page.getByTestId("cli-run").click();
    await expect(page.getByTestId("cli-approval")).toBeVisible();
    await expect(page.getByTestId("cli-approval-command")).toHaveText(`echo one && touch ${marker}`);
    expect(fs.existsSync(marker)).toBe(false);
    await page.getByTestId("cli-approve").click();
    await expect(page.getByTestId("cli-output")).toHaveText("one\n");
    await expect(page.getByTestId("cli-status")).toContainText("exit 0");
    expect(fs.existsSync(marker)).toBe(true);
  });

  test("#21 Settings → Home: greeting preview, a bad timezone is refused before saving, and the brief block round-trips", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openSettings(page);
    await openSettingsSection(page, "notes");
    await expect(page.getByTestId("home-settings")).toBeVisible();
    await page.getByTestId("home-display-name").fill("Test User");
    await expect(page.getByTestId("home-greeting-preview")).toContainText("Test User.");
    await page.getByTestId("home-timezone").fill("Mars/Olympus");
    // Home and notes is saved by the one sticky Save.
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("home-settings").getByRole("alert")).toContainText("IANA");
    await page.getByTestId("home-timezone").fill("Asia/Singapore");
    // The daily brief and command panel fields sit in the More fold of Home and notes.
    await expect(page.getByTestId("home-more-toggle")).toHaveText("More: daily brief, work hours, command panel, digests");
    await page.getByTestId("home-more-toggle").click();
    await expect(page.getByTestId("home-cli-settings").locator("legend")).toHaveText("Command panel");
    await page.getByTestId("brief-mail-server").fill("fake-mail");
    await page.getByTestId("brief-mail-tool").fill("list_messages");
    await page.getByTestId("brief-mail-args").fill('{"folder":"Inbox"}');
    await page.getByTestId("brief-mail-max").fill("12");
    await page.getByTestId("cli-timeout").fill("90");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("home-settings").getByRole("status")).toHaveText("✓ Saved.");
    const cfg = JSON.parse(fs.readFileSync(path.join(server.home, "config.json"), "utf8")) as { displayName: string; timezone: string; brief: { mail: { args: unknown; maxMessages: number } }; cliPanel: { timeoutSec: number } };
    expect(cfg.displayName).toBe("Test User");
    expect(cfg.timezone).toBe("Asia/Singapore");
    expect(cfg.brief.mail).toMatchObject({ args: { folder: "Inbox" }, maxMessages: 12 });
    expect(cfg.cliPanel.timeoutSec).toBe(90);
    // Survives a restart and a reload.
    await server.restart();
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await expect(page.getByTestId("home-greeting")).toContainText("Test User.");
  });

  test("Settings → Home: a refused field in the More fold reopens a fold the user closed by hand", async ({ page, server }) => {
    await page.goto(appUrl(server, "intro=skip&view=home"));
    await openSettings(page);
    await openSettingsSection(page, "notes");
    // Open the fold, make work end before it starts, then close the fold by hand.
    await page.getByTestId("home-more-toggle").click();
    await page.getByTestId("schedule-start").fill("18:00");
    await page.getByTestId("schedule-end").fill("09:00");
    await page.getByTestId("home-more-toggle").click();
    await expect(page.getByTestId("schedule-end")).toBeHidden();

    await page.getByTestId("settings-save").click();

    await expect(page.getByTestId("home-settings").getByRole("alert")).toContainText("Work hours");
    await expect(page.getByTestId("schedule-end")).toBeVisible();
    // A refusal about a field outside the fold leaves a closed fold closed.
    await page.getByTestId("schedule-end").fill("19:00");
    await page.getByTestId("home-more-toggle").click();
    await page.getByTestId("home-timezone").fill("Mars/Olympus");
    await page.getByTestId("settings-save").click();
    await expect(page.getByTestId("home-settings").getByRole("alert")).toContainText("IANA");
    await expect(page.getByTestId("schedule-end")).toBeHidden();
  });
});

test.describe("wave 6 at phone width", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("Health, Services and CLI have no sideways scroll", async ({ page, server }) => {
    fs.writeFileSync(path.join(server.home, "services.json"), JSON.stringify([{ id: "a-long-service-name", label: "A service with a rather long label to wrap", port: 1, argv: ["npm", "run", "dev", "--", "--port", "1"] }]));
    for (const view of ["health", "services", "cli"] as const) {
      await page.goto(appUrl(server, `intro=skip&view=${view}`));
      await expect(page.getByTestId(`${view}-view`)).toBeVisible();
      if (view === "health") await expect(page.getByTestId("health-probe").first()).toBeVisible();
      if (view === "services") await expect(page.getByTestId("service-tile")).toHaveCount(1);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, view).toBeLessThanOrEqual(1);
    }
  });
});
