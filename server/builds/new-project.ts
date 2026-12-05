/**
 * server/builds/new-project.ts — "New project" in Builds: create a small,
 * ready-to-build git repository inside the first workspace root, so a user
 * does not need a terminal to start building.
 *
 * The folder is a slug of the name and must not exist yet. It gets a README,
 * a test that passes, and one commit on `main`. git runs with no shell. When
 * git has no usable identity (none set, a blank name, or a name git refuses),
 * the first commit is authored as "Vault Studio" for this repository only
 * (the user's global config is untouched).
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { projectSlug } from "./projects.js";

const run = promisify(execFile);

export class NewProjectError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** The starter's verify command: plain node, so it works on Windows without npm shims. */
export const STARTER_VERIFY = ["node", "test.js"];

const README = (name: string, firstBuild: string) => `# ${name}

Created by Vault Studio. Ask a build to add features here.

- \`index.js\` holds the code.
- \`test.js\` checks it. Studio runs \`node test.js\` after every build.

Try this as your first build: "${firstBuild}".
`;

const INDEX = `// Start here. A build can replace this with real code.
export function hello(name) {
  return \`Hello, \${name}!\`;
}
`;

const TEST = `import assert from "node:assert/strict";
import { hello } from "./index.js";

assert.equal(hello("Studio"), "Hello, Studio!");
console.log("all tests passed");
`;

/** Starter templates a new user can pick. Each ships a passing `node test.js` and a first build idea. */
export const STARTER_TEMPLATES = {
  blank: {
    label: "Blank starter",
    firstBuild: 'Change hello() to greet by time of day ("Good morning, Sam!")',
    files: { "index.js": INDEX_PLACEHOLDER(), "test.js": TEST_PLACEHOLDER() },
  },
  "shift-report": {
    label: "Shift report (CSV to summary)",
    firstBuild: "Add the top 3 busiest hours to the summary",
    files: {
      "index.js": `// Reads shift rows (date,hour,units) and summarises them.
export function summarise(csv) {
  const rows = csv.trim().split(/\\r?\\n/).slice(1).map((l) => l.split(","));
  const total = rows.reduce((n, r) => n + Number(r[2] ?? 0), 0);
  return { rows: rows.length, totalUnits: total, averagePerHour: rows.length ? Math.round(total / rows.length) : 0 };
}
`,
      "sample.csv": "date,hour,units\n2026-10-27,06,420\n2026-10-27,07,515\n2026-10-27,08,610\n",
      "test.js": `import assert from "node:assert/strict";
import fs from "node:fs";
import { summarise } from "./index.js";

const s = summarise(fs.readFileSync(new URL("./sample.csv", import.meta.url), "utf8"));
assert.deepEqual(s, { rows: 3, totalUnits: 1545, averagePerHour: 515 });
console.log("all tests passed");
`,
    },
  },
  "web-page": {
    label: "Simple web page",
    firstBuild: "Add a dark mode toggle to the page",
    files: {
      "index.html": `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>My page</title></head>
<body>
  <h1 id="title">Hello</h1>
  <p>Open this file in a browser. Ask a build to change it.</p>
</body>
</html>
`,
      "index.js": `// Small checks the test runs against index.html.
import fs from "node:fs";
export function pageTitle() {
  const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
  return /<h1[^>]*>([^<]*)<\\/h1>/.exec(html)?.[1] ?? "";
}
`,
      "test.js": `import assert from "node:assert/strict";
import { pageTitle } from "./index.js";

assert.ok(pageTitle().length > 0, "the page needs a heading");
console.log("all tests passed");
`,
    },
  },
} as const;
export type StarterTemplate = keyof typeof STARTER_TEMPLATES;

function INDEX_PLACEHOLDER(): string {
  return INDEX;
}
function TEST_PLACEHOLDER(): string {
  return TEST;
}

const PKG = (slug: string) => `${JSON.stringify({ name: slug, private: true, type: "module", scripts: { test: "node test.js" } }, null, 2)}\n`;

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, windowsHide: true, timeout: 30_000 });
  return stdout.trim();
}

/** Create the starter repository and return its absolute path. */
export async function createStarterRepo(root: string, name: string, template: StarterTemplate = "blank"): Promise<string> {
  const tpl = STARTER_TEMPLATES[template] ?? STARTER_TEMPLATES.blank;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 120) throw new NewProjectError(400, "Give the project a name (1-120 characters).");
  const slug = projectSlug(trimmed);
  const dir = path.join(path.resolve(root), slug);
  if (fs.existsSync(dir)) throw new NewProjectError(409, `A folder called "${slug}" already exists in the workspace. Pick another name, or use Add project with its path.`);
  try {
    await git(path.resolve(root), ["--version"]);
  } catch {
    throw new NewProjectError(409, "Git is not installed or not on PATH. Install Git for Windows, then try again.");
  }
  fs.mkdirSync(dir);
  try {
    const files: Record<string, string> = { "README.md": README(trimmed, tpl.firstBuild), ...tpl.files, "package.json": PKG(slug) };
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
    await git(dir, ["init", "-q", "-b", "main"]);
    // Usable means: an email is set AND git itself accepts the author and the
    // committer for a commit. An email alone is not enough: a blank name, or
    // one made only of punctuation, makes `git commit` refuse.
    let hasIdentity = true;
    try {
      hasIdentity = (await git(dir, ["config", "user.email"])).length > 0;
      if (hasIdentity) {
        await git(dir, ["var", "GIT_AUTHOR_IDENT"]);
        await git(dir, ["var", "GIT_COMMITTER_IDENT"]);
      }
    } catch {
      hasIdentity = false;
    }
    if (!hasIdentity) {
      await git(dir, ["config", "user.name", "Vault Studio"]);
      await git(dir, ["config", "user.email", "vault-studio@localhost"]);
    }
    await git(dir, ["add", ...Object.keys(files)]);
    await git(dir, ["commit", "-q", "-m", `Start ${trimmed}`]);
  } catch (err) {
    // Leave nothing half-made behind: the folder was created by this call.
    fs.rmSync(dir, { recursive: true, force: true });
    throw new NewProjectError(500, `Could not create the repository: ${(err as Error).message}`);
  }
  return dir;
}
