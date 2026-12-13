#!/usr/bin/env node
/**
 * server/__fixtures__/fake-slacker.mjs — an OFFLINE stand-in for the Slacker
 * CLI, used by server/slacker.test.ts and e2e/slacker.spec.ts. It never
 * touches the network. Tests copy it into a temp dir, chmod it 755, and point
 * config.slacker.command at the copy.
 *
 *   run:    reads the prompt on stdin, prints the four stage headings (with
 *           a page list, an API call and a proof), saves a recipe into
 *           <cwd>/recipes/<name>.json and ends with an IMPACT section.
 *   export: `--save-python-mcp NAME...` writes <cwd>/<NAME>_mcp.py for each.
 *
 * Knobs (env, set through Settings > Slacker > Extra environment):
 *   FAKE_SLACKER_DELAY_MS   pause between stages (default 0)
 *   FAKE_SLACKER_TYPE       recipe type written (default "programmatic")
 *   FAKE_SLACKER_EXIT       exit code (default 0)
 *   FAKE_SLACKER_ECHO       a value printed back (to prove redaction)
 */
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const delay = Number(process.env.FAKE_SLACKER_DELAY_MS || 0);
const say = (line) => process.stdout.write(`${line}\n`);

async function readStdin() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function main() {
  // The setup's "Check it works" asks for the version line and nothing else.
  if (argv.includes("--version") || argv.includes("-v")) {
    say("slacker 1.2.3 (build 6a247218)");
    return 0;
  }
  const save = argv.indexOf("--save-python-mcp");
  if (save >= 0) {
    for (const name of argv.slice(save + 1)) {
      fs.writeFileSync(path.join(process.cwd(), `${name}_mcp.py`), `# standalone MCP server for ${name}\n`);
      process.stderr.write(`saved ${name}_mcp.py\n`);
    }
    return 0;
  }
  const prompt = await readStdin();
  const name = /named ([A-Za-z0-9_-]+)\)/.exec(prompt)?.[1] ?? "free_prompt_recipe";
  process.stderr.write(`fake-slacker args: ${JSON.stringify(argv)}\n`);
  if (process.env.FAKE_SLACKER_ECHO) say(`echo ${process.env.FAKE_SLACKER_ECHO}`);
  say("## ORIENT");
  say("- Capacity page /reports/capacity");
  say("- Daily table screen https://example.test/reports/today");
  await sleep(delay);
  say("## CAPTURE");
  say("Observed GET https://example.test/api/capacity?date=today");
  process.stderr.write("debug: capture finished\n");
  await sleep(delay);
  say("## PROVE");
  say("Replayed GET https://example.test/api/capacity?date=today standalone: 200 OK");
  await sleep(delay);
  say("## FREEZE");
  const dir = path.join(process.cwd(), "recipes");
  fs.mkdirSync(dir, { recursive: true });
  const recipe = {
    name,
    type: process.env.FAKE_SLACKER_TYPE || "programmatic",
    description: "Reads the capacity table for a date.",
    parameters: { date: "today" },
    steps: [
      { tool: "http_request", intent: "Open the capacity page https://example.test/reports/capacity", expect: "200", output: "html", on_error: "stop" },
      { tool: "http_request", intent: "POST https://example.test/api/capacity/query with the date", expect: "rows", output: "rows", on_error: "stop" },
    ],
    metadata: {},
    created_at: "2026-01-01T00:00:00Z",
    author: "fake",
  };
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(recipe, null, 2));
  say(`Saved recipe ${name}`);
  say("## IMPACT");
  say("The recipe reads the capacity table and writes nothing.");
  say("It needs a signed-in browser session; no password is stored.");
  return Number(process.env.FAKE_SLACKER_EXIT || 0);
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`fake-slacker failed: ${err?.message ?? err}\n`);
    process.exit(2);
  },
);
