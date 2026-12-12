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
import { test, expect, appUrl, e2eTmpBase, gotoApp, openView, openWorkView } from "./fixtures";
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
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "All projects");
    // With no project the page is the empty state only: ONE New project button,
    // no builds filter, no "0 of 0 build(s)", no "Select a build" line.
    const view = page.getByTestId("builds-view");
    await expect(view.getByRole("button", { name: "New project", exact: true })).toHaveCount(1);
    await expect(page.getByTestId("ci-project-new")).toHaveCount(0);
    await expect(page.getByTestId("ci-filter")).toHaveCount(0);
    await expect(page.getByTestId("ci-search")).toHaveCount(0);
    await expect(page.getByTestId("projects-no-builds")).toHaveCount(0);
    await expect(view).not.toContainText("build(s)");
    await expect(view).not.toContainText("No builds match");
    await expect(view).not.toContainText("Select a build");
    // The intro above is one short line.
    await expect(page.getByTestId("section-intro-builds")).toContainText("A project is a folder with its notes, tasks and builds.");
    await empty.getByTestId("projects-empty-new").click();
    await expect(page.getByTestId("ci-project-new-form")).toBeVisible();
    // The form replaces the empty state, so there is still no second New project button.
    await expect(page.getByTestId("projects-empty")).toHaveCount(0);
    // Only the name is required; Advanced starts closed.
    await expect(page.getByTestId("ci-project-new-form-save")).toBeDisabled();
    await expect(page.getByTestId("ci-project-new-form-template")).toBeHidden();
  });

  test("New project from a folder I have: picked, registered, active, and a starter adds its notes", async ({ page, server }) => {
    const repo = repoWithTests(server.root, "shift-report");
    await gotoApp(page, server);
    await openWorkView(page, "builds");
    // No project yet: the empty state carries the one New project button.
    await page.getByTestId("projects-empty-new").click();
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

    // Chat follows the active project. A chat made with All projects first:
    await page.getByTestId("nav-project-select").selectOption({ label: "All projects" });
    await openView(page, "chat");
    await expect(page.getByTestId("chat-project-filter")).toHaveCount(0);
    await page.getByTestId("new-session").click();
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    // With Alpha active the list says what it shows, and holds only Alpha's chats (none yet).
    await page.getByTestId("nav-project-select").selectOption({ label: "Alpha" });
    await expect(page.getByTestId("chat-project-filter")).toContainText("Showing Alpha");
    await expect(page.getByTestId("session-row")).toHaveCount(0);
    await expect(page.getByTestId("chat-project-empty")).toBeVisible();
    // A new chat is filed under the active project's KEY (its folder), and the heading shows its name.
    await page.getByTestId("new-session").click();
    const alphaKey = path.join(fs.realpathSync(server.root), "alpha-repo");
    await expect.poll(async () => {
      const res = await request.get(`${server.baseURL}/api/sessions`, { headers: { "x-vault-token": server.token } });
      return ((await res.json()) as { sessions: { folder?: string }[] }).sessions.map((s) => s.folder ?? "").sort();
    }).toEqual(["", alphaKey]);
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    await expect(page.getByTestId("session-group")).toHaveText("Alpha");
    // One press shows every chat, one more goes back.
    await page.getByTestId("chat-project-filter-toggle").click();
    await expect(page.getByTestId("chat-project-filter")).toContainText("Showing all chats");
    await expect(page.getByTestId("session-row")).toHaveCount(2);
    await page.getByTestId("chat-project-filter-toggle").click();
    await expect(page.getByTestId("session-row")).toHaveCount(1);
    // Beta has no chats of its own; switching project goes back to the project's list.
    await page.getByTestId("nav-project-select").selectOption({ label: "Beta" });
    await expect(page.getByTestId("chat-project-filter")).toContainText("Showing Beta");
    await expect(page.getByTestId("session-row")).toHaveCount(0);
    await page.getByTestId("nav-project-select").selectOption({ label: "Alpha" });

    // A new build starts in the active project.
    await openView(page, "command-centre");
    await expect(page.getByTestId("cc-new-build-project").locator("option:checked")).toHaveText(/Alpha/);
    await page.getByTestId("nav-project-select").selectOption({ label: "Beta" });
    await expect(page.getByTestId("cc-new-build-project").locator("option:checked")).toHaveText(/Beta/);
    await page.getByTestId("nav-project-select").selectOption({ label: "Alpha" });

    // The page's own project filter is the same switch.
    await openView(page, "builds");
    await page.getByTestId("ci-filter-project").selectOption({ label: "Beta" });
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "Beta");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute("data-build-id", b);

    // All projects is a valid choice: every build shows again.
    await page.getByTestId("nav-project-select").selectOption({ label: "All projects" });
    await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "All projects");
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
    await expect(plainRow.getByTestId("project-needs-git")).toHaveText("Builds need a git folder. Ask your chat AI to make one.");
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

  test.describe("a folder outside the allowed folders", () => {
    const made: string[] = [];
    function outsideFolder(prefix: string): string {
      const d = fs.realpathSync(fs.mkdtempSync(path.join(e2eTmpBase(), prefix)));
      made.push(d);
      return d;
    }
    test.afterAll(() => {
      for (const d of made) fs.rmSync(d, { recursive: true, force: true });
    });

    type Lists = { workspaceRoots: string[]; brain?: { roots?: string[] } };
    const lists = (home: string): { allowed: string[]; brain: string[] } => {
      const c = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")) as Lists;
      return { allowed: c.workspaceRoots, brain: c.brain?.roots ?? [] };
    };

    /**
     * The picker in this server only walks the home and the allowed folders,
     * so it cannot reach a temp folder outside them. Its LISTING is answered
     * here (the folder, and whether it holds .git, read from the real disk);
     * every other call (inside?, allow, Vault Brain, register) is the real server.
     */
    async function pickOutside(page: import("@playwright/test").Page, folder: string, name: string): Promise<import("@playwright/test").Locator> {
      await page.route("**/api/fs/dirs*", (route) =>
        route.fulfill({ json: { path: folder, parent: null, insideRoot: false, gitTop: fs.existsSync(path.join(folder, ".git")), entries: [], hidden: 0, truncated: false } }),
      );
      await page.getByTestId("projects-empty-new").click();
      const form = page.getByTestId("ci-project-new-form");
      await form.getByTestId("ci-project-new-form-name").fill(name);
      await form.getByTestId("ci-project-new-form-from").selectOption("folder");
      await form.getByTestId("ci-project-new-form-pick").click();
      await page.getByTestId("folder-picker-use").click();
      await expect(form.getByTestId("ci-project-new-form-folder-path")).toHaveText(folder);
      return form;
    }

    test("not a git folder: New project never allows it; Add to Vault Brain only is a separate, stated choice", async ({ page, server }) => {
      const plain = outsideFolder("vs-e2e-plain-");
      fs.writeFileSync(path.join(plain, "STATE.md"), "**Plain notes**\n");
      await gotoApp(page, server);
      await openWorkView(page, "builds");
      const before = lists(server.home);
      const form = await pickOutside(page, plain, "Plain");

      // The reason and its one fix; no "Allow and create", and Create is off.
      await expect(form.getByTestId("ci-project-new-form-needs-git")).toHaveText("Builds need a git folder. Ask your chat AI to make one.");
      await expect(form.getByTestId("ci-project-new-form-save")).toBeDisabled();
      await expect(form.getByTestId("ci-project-new-form-save")).toHaveText("Create project");
      await expect(form.getByTestId("ci-project-new-form-access")).toHaveCount(0);
      // Nothing was widened by picking it.
      expect(lists(server.home)).toEqual(before);
      expect(before.allowed).not.toContain(plain);

      // The separate choice says its grant before the button.
      await expect(form.getByTestId("ci-project-new-form-brain-only-access")).toHaveText("Studio will get read and write access to this folder.");
      await form.getByTestId("ci-project-new-form-brain-only-add").click();
      await expect(page.getByTestId("ci-project-msg")).toHaveText("Added to Vault Brain. Found 1 project.");
      const after = lists(server.home);
      expect(after.allowed).toContain(plain);
      expect(after.brain).toContain(plain);
      // It shows as a notes project with no build set-up, and nothing ran git for the user.
      const row = page.getByTestId("project-row").filter({ hasText: path.basename(plain) });
      await expect(row.getByTestId("project-no-builds")).toBeVisible();
      await expect(row.getByTestId("project-setup-builds")).toHaveCount(0);
      expect(fs.existsSync(path.join(plain, ".git"))).toBe(false);
    });

    test("a git folder that then cannot be registered: the allowed folders and Vault Brain are put back", async ({ page, server }) => {
      // A git folder with no test command Studio can find: registering is refused after the folder was allowed.
      const repo = makeRepo(outsideFolder("vs-e2e-norun-"), "no-tests");
      await gotoApp(page, server);
      await openWorkView(page, "builds");
      const before = lists(server.home);
      const form = await pickOutside(page, repo, "No tests");

      await expect(form.getByTestId("ci-project-new-form-access")).toHaveText("Studio gets read and write access. The folder also joins Vault Brain.");
      const save = form.getByTestId("ci-project-new-form-save");
      await expect(save).toHaveText("Allow and create project");
      await save.click();
      await expect(form.getByTestId("ci-project-new-form-error")).toContainText("Could not set up builds:");
      // Both lists are exactly what they were, and no project was made.
      expect(lists(server.home)).toEqual(before);
      await expect(page.getByTestId("project-row")).toHaveCount(0);
      // The folder is not allowed, so a second press asks again.
      await expect(save).toHaveText("Allow and create project");
    });

    test("a git folder Studio can build in: allowed, registered and active", async ({ page, server }) => {
      const repo = repoWithTests(outsideFolder("vs-e2e-ok-"), "outside-ok");
      await gotoApp(page, server);
      await openWorkView(page, "builds");
      const form = await pickOutside(page, repo, "Outside");
      await form.getByTestId("ci-project-new-form-save").click();
      await expect(page.getByTestId("ci-project-msg")).toContainText('Added "Outside"');
      await expect(page.getByTestId("nav-project")).toHaveAttribute("data-project", "Outside");
      const after = lists(server.home);
      expect(after.allowed).toContain(repo);
      expect(after.brain).toContain(repo);
    });
  });

  test("a failed read of the project list is one line with Refresh, not 'No projects yet'", async ({ page, server, request }) => {
    await register(request, server, makeRepo(server.root, "kept-repo"), "kept", "Kept");
    // The first read fails.
    await page.route("**/api/projects", (route) => route.fulfill({ status: 500, json: { error: "down" } }));
    await gotoApp(page, server);
    await openWorkView(page, "builds");
    const failed = page.getByTestId("projects-error");
    await expect(failed).toContainText("Could not load projects.");
    await expect(page.getByTestId("projects-empty")).toHaveCount(0);
    await expect(page.getByTestId("nav-project-error")).toContainText("Could not load projects.");
    // Refresh reads again.
    await page.unroute("**/api/projects");
    await failed.getByTestId("projects-error-refresh").click();
    await expect(page.getByTestId("project-row")).toHaveCount(1);
    await expect(failed).toHaveCount(0);
    await expect(page.getByTestId("nav-project-error")).toHaveCount(0);

    // Notes that could not be read: said in one line, and the build project still shows.
    await page.route("**/api/projects", async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...((await res.json()) as object), brainError: true } });
    });
    await page.getByTestId("projects-refresh").click();
    await expect(page.getByTestId("projects-notes-error")).toContainText("Notes could not be read. Press Refresh.");
    await expect(page.getByTestId("project-row")).toHaveCount(1);
  });

  test("projects but no builds: one line on how to start a task, and no builds filter", async ({ page, server, request }) => {
    await register(request, server, makeRepo(server.root, "no-builds-repo"), "nobuilds", "No builds yet project");
    await page.goto(appUrl(server, "intro=skip&view=builds"));
    await expect(page.getByTestId("project-row")).toHaveCount(1);
    await expect(page.getByTestId("projects-no-builds")).toHaveText("To start a task, open a project and press Start a build.");
    await expect(page.getByTestId("ci-filter")).toHaveCount(0);
    await expect(page.getByTestId("builds-view")).not.toContainText("No builds match");
    // With a project the card head carries Refresh and New project again.
    await expect(page.getByTestId("ci-project-new")).toBeVisible();
    await expect(page.getByTestId("projects-refresh")).toBeVisible();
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
