/**
 * e2e/projects.spec.ts — one word everywhere: "Project". The Projects page
 * (view id `builds`) lists Vault Brain projects and Builds projects as one
 * list; New project takes a folder the user has; the active project at the
 * top of the left menu filters the build list, files new chats under it and
 * marks its card in Vault Brain; a notes-only project offers Set up builds
 * only when its folder is a git folder.
 */
import fs from "node:fs";
import path from "node:path";
import { test, expect, appUrl, gotoApp, openView, openWorkView } from "./fixtures";
import { makeRepo } from "./builds-helpers";

type Server = { baseURL: string; token: string };

/** Register a build project by name (the id is given; verify always passes). */
async function register(request: import("@playwright/test").APIRequestContext, server: Server, repo: string, id: string, name: string): Promise<void> {
  const res = await request.post(`${server.baseURL}/api/builds/projects`, {
    headers: { "x-vault-token": server.token },
    data: { id, name, repoPath: repo, baseBranch: "main", verify: ["node", "-e", "process.exit(0)"], engine: "e2e-fake" },
  });
  if (res.status() !== 201) throw new Error(`project register failed: ${res.status()} ${await res.text()}`);
}

/** Queue a build without running it (only one build runs at a time); returns its id. */
async function queueBuild(request: import("@playwright/test").APIRequestContext, server: Server, title: string, projectId: string): Promise<string> {
  const res = await request.post(`${server.baseURL}/api/builds`, { headers: { "x-vault-token": server.token }, data: { projectId, title, engine: "e2e-fake" } });
  if (res.status() !== 201) throw new Error(`queue failed: ${res.status()} ${await res.text()}`);
  return ((await res.json()) as { build: { id: string } }).build.id;
}

/** A repo whose test command Studio can find by itself. */
function repoWithTests(root: string, name: string): string {
  const repo = makeRepo(root, name);
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name, private: true, scripts: { test: "node -e \"process.exit(0)\"" } }));
  return repo;
}

test.describe("projects", () => {
  test("the page is called Projects, and an empty list says what to do next", async ({ page, server }) => {
    await gotoApp(page, server);
    await openWorkView(page, "builds");
    await expect(page.getByTestId("view-builds")).toHaveText(/Projects/);
    await expect(page.getByTestId("builds-view").getByRole("heading", { level: 2 })).toHaveText("Projects");
    const empty = page.getByTestId("projects-empty");
    await expect(empty).toContainText("No projects yet. Start one, or use a folder you have.");
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "No project");
    await empty.getByTestId("projects-empty-new").click();
    await expect(page.getByTestId("ci-project-new-form")).toBeVisible();
    // Only the name is required; Advanced starts closed.
    await expect(page.getByTestId("ci-project-new-form-save")).toBeDisabled();
    await expect(page.getByTestId("ci-project-new-form-template")).toBeHidden();
  });

  test("New project from a folder I have: picked, registered, active, and a starter adds its notes", async ({ page, server }) => {
    const repo = repoWithTests(server.root, "shift-report");
    await gotoApp(page, server);
    await openWorkView(page, "builds");
    await page.getByTestId("ci-project-new").click();
    const form = page.getByTestId("ci-project-new-form");
    await form.getByTestId("ci-project-new-form-name").fill("Shift report");
    await form.getByTestId("ci-project-new-form-from").selectOption("folder");
    // A folder is needed before the form can be sent.
    await expect(form.getByTestId("ci-project-new-form-save")).toBeDisabled();
    await form.getByTestId("ci-project-new-form-pick").click();
    await expect(page.getByTestId("folder-picker")).toBeVisible();
    await page.getByTestId("folder-picker-dir-shift-report").click();
    await expect(page.getByTestId("folder-picker-crumbs")).toContainText("shift-report");
    await page.getByTestId("folder-picker-use").click();
    await expect(form.getByTestId("ci-project-new-form-folder-path")).toHaveText(repo);
    // Inside an allowed folder already: no access warning, the plain button.
    await expect(form.getByTestId("ci-project-new-form-access")).toHaveCount(0);
    await form.getByTestId("ci-project-new-form-save").click();

    await expect(page.getByTestId("ci-project-msg")).toContainText('Added "Shift report"');
    const row = page.getByTestId("project-row").filter({ hasText: "Shift report" });
    await expect(row).toHaveAttribute("data-current", "true");
    await expect(row.getByTestId("ci-project-edit-shift-report")).toBeVisible();
    // The new project is the active one: the left menu names it and its home shows.
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "Shift report");
    const home = page.getByTestId("project-home");
    await expect(home.getByTestId("project-home-folder")).toContainText(repo);
    await expect(home.getByTestId("project-builds-empty")).toContainText("No builds yet.");
    await expect(home.getByTestId("project-new-build")).toBeVisible();

    // No notes yet: the starter writes STATE.md and the folder joins Vault Brain.
    await expect(home.getByTestId("project-notes-empty")).toContainText("No notes yet.");
    await home.getByTestId("project-starter").click();
    await expect(home.getByTestId("project-starter-msg")).toContainText("Starter made.");
    expect(fs.existsSync(path.join(repo, "STATE.md"))).toBe(true);
    await expect(home.getByTestId("project-notes-empty")).toHaveCount(0);
    await home.getByTestId("project-open-brain").click();
    await expect(page.getByTestId("brain-view")).toBeVisible();
    await expect(page.getByTestId("brain-project-current")).toHaveCount(1);
    // Still ONE project: the notes and the builds are the same folder.
    await openView(page, "builds");
    await expect(page.getByTestId("project-row")).toHaveCount(1);
  });

  test("switching the active project changes the Projects filter, the left menu label and new chats", async ({ page, server, request }) => {
    await register(request, server, makeRepo(server.root, "alpha-repo"), "alpha", "Alpha");
    await register(request, server, makeRepo(server.root, "beta-repo"), "beta", "Beta");
    const a = await queueBuild(request, server, "Alpha task", "alpha");
    const b = await queueBuild(request, server, "Beta task", "beta");
    await gotoApp(page, server);
    await openWorkView(page, "builds");
    const items = page.getByTestId("ci-build-item");
    await expect(items).toHaveCount(2);
    await expect(page.getByTestId("project-home")).toHaveCount(0);

    // The switch at the top of the left menu.
    await page.getByTestId("nav-project-select").selectOption({ label: "Alpha" });
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "Alpha");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute("data-build-id", a);
    await expect(page.getByTestId("project-home").getByTestId("project-home-build")).toHaveAttribute("data-build-id", a);
    await expect(page.getByTestId("ci-filter-project").locator("option:checked")).toHaveText("Alpha");

    // Remembered in this browser across a reload.
    await page.reload();
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "Alpha");

    // A new chat is filed under the active project.
    await openView(page, "chat");
    await page.getByTestId("new-session").click();
    await expect.poll(async () => {
      const res = await request.get(`${server.baseURL}/api/sessions`, { headers: { "x-vault-token": server.token } });
      return ((await res.json()) as { sessions: { folder?: string }[] }).sessions.some((s) => s.folder === "Alpha");
    }).toBe(true);

    // The page's own project filter is the same switch.
    await openView(page, "builds");
    await page.getByTestId("ci-filter-project").selectOption({ label: "Beta" });
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "Beta");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute("data-build-id", b);

    // No project is a valid choice: every build shows again.
    await page.getByTestId("nav-project-select").selectOption({ label: "No project" });
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "No project");
    await expect(items).toHaveCount(2);
    await expect(page.getByTestId("project-home")).toHaveCount(0);
  });

  test("a notes-only project shows Set up builds only when its folder is a git folder", async ({ page, server, request }) => {
    const gitNotes = repoWithTests(server.root, "git-notes");
    fs.writeFileSync(path.join(gitNotes, "STATE.md"), "**Git notes are on track**\n");
    const plain = path.join(server.root, "plain-notes");
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, "STATE.md"), "**Plain notes**\n");
    const saved = await request.post(`${server.baseURL}/api/config/home`, { headers: { "x-vault-token": server.token }, data: { brain: { roots: [server.root] } } });
    expect(saved.status()).toBe(200);

    await gotoApp(page, server);
    await openWorkView(page, "builds");
    const gitRow = page.getByTestId("project-row").filter({ hasText: "git-notes" });
    const plainRow = page.getByTestId("project-row").filter({ hasText: "plain-notes" });
    await expect(gitRow.getByTestId("project-no-builds")).toHaveText("No builds yet");
    await expect(plainRow.getByTestId("project-no-builds")).toHaveText("No builds yet");
    // Not a git folder: the reason and the one fix, no button, and nothing ran git for the user.
    await expect(plainRow.getByTestId("project-needs-git")).toHaveText("Builds need a git folder. Run git init in the folder, then press Refresh.");
    await expect(plainRow.getByTestId("project-setup-builds")).toHaveCount(0);
    expect(fs.existsSync(path.join(plain, ".git"))).toBe(false);

    await gitRow.getByTestId("project-setup-builds").click();
    await expect(gitRow.getByTestId("project-row-msg")).toHaveText("Builds are set up for this project.");
    await expect(gitRow.getByTestId("project-no-builds")).toHaveCount(0);
    await expect(gitRow.getByTestId("ci-project-edit-git-notes")).toBeVisible();
    await expect(page.getByTestId("project-row")).toHaveCount(2);

    // Opening the project makes it active; Vault Brain marks its card.
    await gitRow.getByTestId("project-open").click();
    await expect(page.getByTestId("project-home").getByTestId("project-home-notes")).toContainText("Git notes are on track");
    await page.getByTestId("project-open-brain").click();
    await expect(page.locator('[data-testid^="brain-project-"][data-current="true"]')).toContainText("git-notes");
  });

  test("phone width: the Projects page does not scroll sideways", async ({ page, server, request }) => {
    await register(request, server, makeRepo(server.root, "phone-repo"), "phone", "Phone project with a fairly long name");
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(appUrl(server, "intro=skip&view=builds"));
    await expect(page.getByTestId("project-row")).toHaveCount(1);
    await page.getByTestId("project-open").click();
    await expect(page.getByTestId("project-home")).toBeVisible();
    await page.getByTestId("ci-project-new").click();
    await page.getByTestId("ci-project-new-form-from").selectOption("folder");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const inner = await page.getByTestId("builds-view").evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(inner).toBeLessThanOrEqual(0);
  });
});
