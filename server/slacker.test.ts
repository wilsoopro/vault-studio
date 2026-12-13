/**
 * server/slacker.test.ts — edition 3 (package A): the Slacker routes on a
 * real app, driving an OFFLINE fake CLI (server/__fixtures__/fake-slacker.mjs,
 * copied into the temp root and chmod 755). Nothing reaches the network.
 *
 * Covers: the 503 reasons (not configured / not installed / off / env value
 * missing) with a fix; Settings (command check, env values in secrets.json
 * only, mask keeps, a dropped key deletes its value); the NDJSON run (start,
 * four stage events in order, redacted output, end) with argv flags and the
 * prompt on stdin; persistence + runs listing; 429 for a second run; abort;
 * recipe listing and name confinement; the analysis view; export
 * (agentic refused, programmatic exported) and add-to-mcp (DISABLED); the
 * fail-closed audit row; the doctor line.
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { npmShim } from "./providers/cli/testing.js";
import { startHarness, waitFor, type Harness } from "./wave4-testing.js";
import { readAudit } from "./approval/audit.js";
import { studioPaths } from "./config.js";
import { detectSlackerInstall, slackerEnvRef, startsWithProgramName, versionOf } from "./slacker.js";
import { checkSlacker } from "../scripts/doctor.mjs";
import type { SlackerCheckResult } from "../shared/slacker-setup.js";
import type { SlackerAnalysis, SlackerRecipeSummary, SlackerRunEvent, SlackerRunRecord, SlackerRunSummary, SlackerSettingsView, SlackerStatus } from "../shared/types.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "fake-slacker.mjs");

let h: Harness | undefined;
afterEach(async () => {
  if (h) {
    const st = await h.api<SlackerStatus>("GET", "/slacker/status").catch(() => undefined);
    if (st?.body.running) {
      await h.api("POST", "/slacker/run/abort", {});
      await waitFor(async () => ((await h!.api<SlackerStatus>("GET", "/slacker/status")).body.running ? undefined : true), 8000);
    }
  }
  await h?.close();
  h = undefined;
});

const IS_WIN = process.platform === "win32";

/** Where the fake CLI lives under a temp root: bin/slacker, or bin/slacker.cmd (npm shim) on Windows. */
const slackerBin = (root: string): string => path.join(root, "bin", IS_WIN ? "slacker.cmd" : "slacker");

/** Install the fake CLI at slackerBin(root): a chmod 755 script, or on Windows a stock npm shim + .mjs entry. */
function installFake(root: string): string {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const exe = slackerBin(root);
  if (IS_WIN) {
    const pkg = path.join(bin, "node_modules", "vs-fake-slacker");
    fs.mkdirSync(pkg, { recursive: true });
    fs.copyFileSync(FAKE, path.join(pkg, "fake-slacker.mjs"));
    fs.writeFileSync(exe, npmShim("node_modules\\vs-fake-slacker\\fake-slacker.mjs"));
  } else {
    fs.copyFileSync(FAKE, exe);
    fs.chmodSync(exe, 0o755);
  }
  return exe;
}

/** A harness with the fake CLI installed at slackerBin(root). */
async function boot(app: { slackerTimeoutMs?: number } = {}): Promise<{ h: Harness; exe: string; state: string }> {
  h = await startHarness("vs-slacker-", { app });
  const exe = installFake(h.fx.root);
  return { h, exe, state: path.join(h.fx.root, "state") };
}

async function configure(env: Record<string, string | null> = {}, extra: Record<string, unknown> = {}) {
  const { exe, state } = { exe: slackerBin(h!.fx.root), state: path.join(h!.fx.root, "state") };
  return h!.api<SlackerSettingsView & { error?: string }>("PUT", "/slacker/settings", { enabled: true, command: exe, home: state, model: "test-model", env, ...extra });
}

async function run(body: Record<string, unknown>): Promise<{ status: number; events: SlackerRunEvent[]; json?: Record<string, unknown> }> {
  const res = await fetch(`${h!.base}/api/slacker/run`, { method: "POST", headers: { "x-vault-token": h!.token, "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.headers.get("content-type")?.includes("ndjson")) return { status: res.status, events: [], json: JSON.parse(text) as Record<string, unknown> };
  return { status: res.status, events: text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as SlackerRunEvent) };
}

const textOf = (events: SlackerRunEvent[], stream: "stdout" | "stderr") => events.map((e) => (e.stream === stream ? e.text : "")).join("");

describe("detectSlackerInstall", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root) fs.rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("finds the program on PATH", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-slacker-detect-"));
    const exe = installFake(root);

    expect(detectSlackerInstall({ PATH: path.dirname(exe) })).toBe(exe);
  });

  it("does not guess an install folder under the home folder", () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-slacker-detect-"));
    const guessed = path.join(root, ".local");
    installFake(guessed);

    expect(detectSlackerInstall({ PATH: "", HOME: root, USERPROFILE: root })).toBeNull();
  });
});

describe("Slacker status and settings", () => {
  it("answers 503 with a plain reason and fix until it is configured, installed, on and its env is filled", async () => {
    await boot();
    let st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
    expect(st).toMatchObject({ configured: false, installed: false, ready: false, running: false });
    expect(st.reason).toBe("Site Decoder is not set up: it does not know where its program is.");
    const r = await run({ site: "https://example.test/", goal: "read it" });
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ fix: 'Answer "Where is the program?" in Settings > Tools & connections > Advanced > Site Decoder.' });

    // No AI saved is not a reason: the next thing wrong is the missing program.
    await h!.api("PUT", "/slacker/settings", { command: path.join(h!.fx.root, "bin", "nope") });
    st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
    expect(st).toMatchObject({ configured: true, hasCommand: true, hasModel: false, installed: false });
    expect(st.reason).toContain("cannot find its program");

    await h!.api("PUT", "/slacker/settings", { model: "m" });
    st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
    expect(st).toMatchObject({ configured: true, hasModel: true, installed: false });
    expect(st.reason).toContain("cannot find its program");
    expect(st.reason).toContain("was not found, or is not a program");
    expect(st.fix).toBe("Site Decoder needs a separate program. Choose its file in Settings.");
    // The reader's words only: none of the developer's.
    expect(`${st.reason} ${st.fix}`).not.toMatch(/\bCLI\b|command|executable|configured/);

    await configure({}, { enabled: false });
    st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
    expect(st).toMatchObject({ installed: true, enabled: false, ready: false });
    expect(st.reason).toContain("turned off");

    await configure({ SLACKER_ROLE: "" });
    st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
    expect(st.missingEnv).toEqual(["SLACKER_ROLE"]);
    expect(st.reason).toContain("SLACKER_ROLE");
    expect((await run({ site: "https://example.test/", goal: "g" })).status).toBe(503);

    await configure({ SLACKER_ROLE: "reader-role" });
    st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
    expect(st).toMatchObject({ ready: true, missingEnv: [] });
    expect(st.recipesDir).toBe("~/state/recipes");
  });

  it.skipIf(!IS_WIN)("Windows: a hand-written .cmd (not a stock npm shim) is refused at run with 503, never started through a shell", async () => {
    await boot();
    fs.writeFileSync(slackerBin(h!.fx.root), "@echo off\r\nnode %*\r\n");
    await configure({});
    const r = await run({ site: "https://example.test/", goal: "g" });
    expect(r.status).toBe(503);
    expect(String(r.json?.["error"])).toMatch(/npm command shim/);
  });

  it("rejects slash and normalized filesystem roots", async () => {
    h = await startHarness("vs-slacker-roots-");
    const root = path.parse(h.fx.root).root;
    for (const home of ["/", "/./", "/state/..", root, root.replace(/\\/g, "/"), `${root}state${path.sep}..`]) {
      const saved = await h.api<{ error: string }>("PUT", "/slacker/settings", { home });
      expect(saved.status, home).toBe(400);
      expect(saved.body.error, home).toMatch(/not the root/);
    }
    expect(h.ctx.config.slacker?.home).toBeUndefined();
    expect(fs.existsSync(studioPaths(h.home).configJson)).toBe(false);
  });

  it("rejects relative state folders", async () => {
    h = await startHarness("vs-slacker-relative-");
    for (const home of ["state", "./state", "../state", "."]) {
      const saved = await h.api<{ error: string }>("PUT", "/slacker/settings", { home });
      expect(saved.status, home).toBe(400);
      expect(saved.body.error, home).toMatch(/absolute folder/);
    }
    expect(h.ctx.config.slacker?.home).toBeUndefined();
    expect(fs.existsSync(studioPaths(h.home).configJson)).toBe(false);
  });

  it("accepts safe absolute and tilde state folders", async () => {
    h = await startHarness("vs-slacker-folder-");
    for (const home of [path.join(h.fx.root, "state"), `${h.fx.root}/other/../state`, "~/state"]) {
      const saved = await h.api<SlackerSettingsView>("PUT", "/slacker/settings", { home });
      expect(saved.status, home).toBe(200);
      expect(saved.body.home).toBe(home);
      expect(h.ctx.config.slacker?.home).toBe(home);
    }
  });

  it("refuses a shell as the command and keeps env values out of config.json", async () => {
    await boot();
    expect((await h!.api("PUT", "/slacker/settings", { command: "bash" })).status).toBe(400);
    expect((await h!.api("PUT", "/slacker/settings", { command: "slacker --flag" })).status).toBe(400);
    expect((await h!.api("PUT", "/slacker/settings", { home: "/" })).status).toBe(400);
    const saved = await configure({ API_VALUE: "value-in-secrets-9271", OTHER: "other-value-1" });
    expect(saved.status).toBe(200);
    expect(saved.body.env).toEqual([{ key: "API_VALUE", set: true }, { key: "OTHER", set: true }]);
    const paths = studioPaths(h!.home);
    expect(fs.readFileSync(paths.configJson, "utf8")).not.toContain("value-in-secrets-9271");
    expect(fs.readFileSync(paths.secretsJson, "utf8")).toContain("value-in-secrets-9271");
    expect(JSON.stringify((await h!.api("GET", "/slacker/settings")).body)).not.toContain("value-in-secrets");
    // The mask keeps a value; a key left out is removed with its value.
    await configure({ API_VALUE: "__VAULT_SECRET_SET__" });
    const secrets = JSON.parse(fs.readFileSync(paths.secretsJson, "utf8")) as { __secret_refs__: Record<string, string> };
    expect(secrets.__secret_refs__[slackerEnvRef("API_VALUE")]).toBe("value-in-secrets-9271");
    expect(secrets.__secret_refs__[slackerEnvRef("OTHER")]).toBeUndefined();
    // A provider save (POST /api/config) never resets the Slacker block.
    const cfg = (await h!.api<Record<string, unknown>>("GET", "/config")).body;
    expect((await h!.api("POST", "/config", { ...cfg, providers: { mock: { type: "mock" } } })).status).toBe(200);
    expect((await h!.api<SlackerSettingsView>("GET", "/slacker/settings")).body.command).toContain("slacker");
  });

  it("refuses an interpreter as the command on save (400) and at run (503), by name and by what a link resolves to", async () => {
    const { exe } = await boot();
    for (const command of ["python3", "python", "python3.11", "/usr/bin/node", "nodejs", "perl", "ruby", "php", "busybox", "env", "/bin/sh", "fish"]) {
      const r = await h!.api<{ error: string }>("PUT", "/slacker/settings", { command });
      expect(r.status, command).toBe(400);
      expect(r.body.error, command).toMatch(/shell|interpreter|cannot be used/);
    }
    // A config.json edited by hand still cannot run one.
    await configure();
    h!.ctx.config.slacker = { ...h!.ctx.config.slacker, command: "python3" };
    const run1 = await run({ prompt: "hi" });
    expect(run1.status).toBe(503);
    expect(String(run1.json?.["error"])).toContain('"python3" is a shell or script interpreter');
    // A link named "slacker" that points at an interpreter is refused at run.
    const link = path.join(h!.fx.root, "bin", "slacker-link");
    fs.symlinkSync(process.execPath, link);
    h!.ctx.config.slacker = { ...h!.ctx.config.slacker, command: link };
    const run2 = await run({ prompt: "hi" });
    expect(run2.status).toBe(503);
    expect(String(run2.json?.["error"])).toMatch(/resolves to "node"/);
    // The real program is still fine.
    expect((await h!.api("PUT", "/slacker/settings", { command: exe })).status).toBe(200);
  });

  it("refuses a model that starts with '-' (it follows -m in argv)", async () => {
    await boot();
    for (const model of ["--help", "-x", ".hidden", "/abs"]) expect((await h!.api("PUT", "/slacker/settings", { model })).status, model).toBe(400);
    expect((await h!.api("PUT", "/slacker/settings", { model: "us.vendor.model-v1:0" })).status).toBe(200);
  });
});

describe("Slacker runs", () => {
  it("streams start, four stages in order, redacted output and end; the prompt goes on stdin and the run is kept", async () => {
    await boot();
    await configure({ FAKE_SLACKER_ECHO: "echoed-secret-5521" });
    const r = await run({ site: "example.test/reports", goal: "read the capacity table", recipeName: "demo_capacity", browser: false });
    expect(r.status).toBe(200);
    expect(r.events[0]).toMatchObject({ stream: "start", recipeName: "demo_capacity" });
    expect(r.events.filter((e) => e.stream === "stage").map((e) => (e as { stage: string }).stage)).toEqual(["orient", "capture", "prove", "freeze"]);
    const out = textOf(r.events, "stdout");
    expect(out).toContain("## IMPACT");
    expect(out).toContain("echo [redacted]");
    expect(out).not.toContain("echoed-secret-5521");
    const args = /fake-slacker args: (.*)/.exec(textOf(r.events, "stderr"))?.[1];
    expect(JSON.parse(args!)).toEqual(["-m", "test-model", "--no-slack", "--no-browser"]);
    const end = r.events.at(-1)!;
    expect(end).toMatchObject({ stream: "end", code: 0 });
    const id = (end as { id: string }).id;

    const file = path.join(h!.home, "slacker-runs", `${id}.json`);
    const rec = JSON.parse(fs.readFileSync(file, "utf8")) as SlackerRunRecord;
    expect(rec).toMatchObject({ id, site: "https://example.test/reports", goal: "read the capacity table", recipeName: "demo_capacity", exitCode: 0, stage: "freeze", recipeBefore: [], recipeAfter: ["demo_capacity"] });
    if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o077).toBe(0); // NTFS has no POSIX mode bits
    const runs = (await h!.api<{ runs: SlackerRunSummary[] }>("GET", "/slacker/runs")).body.runs;
    expect(runs.map((x) => x.id)).toEqual([id]);
    expect((await h!.api<SlackerStatus>("GET", "/slacker/status")).body.lastRun?.id).toBe(id);
    expect((await h!.api("GET", "/slacker/runs/not-an-id")).status).toBe(404);

    const audit = readAudit(studioPaths(h!.home).auditLog).filter((a) => a.tool === "slacker-run");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.mode).toBe("human");

    // The analysis: screens + APIs from the log and the recipe, the recipe summary, the Impact text.
    const a = (await h!.api<SlackerAnalysis>("GET", `/slacker/analysis/${id}`)).body;
    expect(a.uiMap.map((s) => s.path)).toContain("/reports/capacity");
    expect(a.apis).toContainEqual({ method: "GET", url: "https://example.test/api/capacity?date=today", source: "log" });
    expect(a.apis).toContainEqual({ method: "POST", url: "https://example.test/api/capacity/query", source: "recipe" });
    expect(a.recipe).toMatchObject({ name: "demo_capacity", type: "programmatic", exportable: true, steps: 2 });
    expect(a.impact).toContain("writes nothing");
  });

  it("with no AI saved the run passes no -m, so the program uses its own", async () => {
    await boot();
    await configure({}, { model: "" });
    expect((await h!.api<SlackerSettingsView>("GET", "/slacker/settings")).body.model).toBe("");

    const r = await run({ site: "example.test/reports", goal: "read the capacity table", browser: false });

    expect(r.status).toBe(200);
    const args = /fake-slacker args: (.*)/.exec(textOf(r.events, "stderr"))?.[1];
    expect(JSON.parse(args!)).toEqual(["--no-slack", "--no-browser"]);
    expect(r.events.at(-1)).toMatchObject({ stream: "end", code: 0 });
  });

  it("refuses a bad body (400), a second run (429), and aborts the running one", async () => {
    await boot();
    await configure({ FAKE_SLACKER_DELAY_MS: "800" });
    expect((await run({ site: "ftp://x", goal: "g" })).status).toBe(400);
    expect((await run({ site: "https://x.test/" })).status).toBe(400);
    expect((await run({ site: "https://x.test/", goal: "g", recipeName: "../up" })).status).toBe(400);
    expect((await run({ goal: "g", importCookies: true, browser: false, prompt: "hi" })).status).toBe(400);
    expect((await run({})).status).toBe(400);

    const first = run({ prompt: "free prompt please" });
    const running = await waitFor(async () => {
      const st = (await h!.api<SlackerStatus>("GET", "/slacker/status")).body;
      return st.running ? st : undefined;
    });
    const second = await run({ prompt: "again" });
    expect(second.status).toBe(429);
    // While it runs, the run is readable (the page re-attaches this way).
    const live = (await h!.api<{ run: SlackerRunRecord; running: boolean }>("GET", `/slacker/runs/${running.runningId}`)).body;
    expect(live.running).toBe(true);
    expect((await h!.api("POST", "/slacker/run/abort", {})).body).toMatchObject({ aborting: true });
    const done = await first;
    expect(done.events.at(-1)).toMatchObject({ stream: "end", aborted: true });
    expect((await h!.api("POST", "/slacker/run/abort", {})).status).toBe(409);
    const runs = (await h!.api<{ runs: SlackerRunSummary[] }>("GET", "/slacker/runs")).body.runs;
    expect(runs[0]).toMatchObject({ goal: "free prompt please", aborted: true });
  });

  it("refuses a recipe name that starts with '-' on run (400)", async () => {
    await boot();
    await configure();
    for (const recipeName of ["--help", "-x", "--no-browser"]) {
      const r = await run({ site: "https://x.test/", goal: "g", recipeName });
      expect(r.status, recipeName).toBe(400);
      expect(String(r.json?.["error"])).toContain("not start with -");
    }
  });

  it("refuses an export while a run holds the slot (429)", async () => {
    const { state } = await boot();
    await configure({ FAKE_SLACKER_DELAY_MS: "800" });
    fs.mkdirSync(path.join(state, "recipes"), { recursive: true });
    fs.writeFileSync(path.join(state, "recipes", "prog_one.json"), JSON.stringify({ name: "prog_one", type: "programmatic", steps: [] }));
    const first = run({ prompt: "slow one" });
    await waitFor(async () => ((await h!.api<SlackerStatus>("GET", "/slacker/status")).body.running ? true : undefined));
    const ex = await h!.api<{ error: string }>("POST", "/slacker/export", { names: ["prog_one"] });
    expect(ex.status).toBe(429);
    expect(ex.body.error).toContain("already in progress");
    await h!.api("POST", "/slacker/run/abort", {});
    await first;
    expect(fs.existsSync(path.join(state, "exports", "prog_one_mcp.py"))).toBe(false);
  });

  it("stops a run that passes its time cap and says so", async () => {
    await boot({ slackerTimeoutMs: 200 });
    await configure({ FAKE_SLACKER_DELAY_MS: "5000" });
    const started = Date.now();
    const r = await run({ prompt: "never finishes in time" });
    expect(Date.now() - started).toBeLessThan(5000);
    const err = r.events.find((e) => e.stream === "error");
    expect(err && "text" in err ? err.text : "").toContain("Stopped: the run took longer than");
    expect(textOf(r.events, "stderr")).toContain("[vault-studio] stopped after");
    const end = r.events.at(-1)!;
    expect(end).toMatchObject({ stream: "end" });
    expect((end as { code: number }).code).not.toBe(0);
    expect((await h!.api<SlackerStatus>("GET", "/slacker/status")).body.running).toBe(false);
  });
});

describe("Slacker recipes and export", () => {
  async function seedRecipes(state: string) {
    const dir = path.join(state, "recipes");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "agentic_one.json"), JSON.stringify({ name: "agentic_one", description: "needs a model", steps: [{ tool: "t", intent: "i" }] }));
    fs.writeFileSync(path.join(dir, "prog_one.json"), JSON.stringify({ name: "prog_one", type: "programmatic", steps: [] }));
  }

  it("lists recipes with their type and confines the name", async () => {
    const { state } = await boot();
    await configure();
    await seedRecipes(state);
    const list = (await h!.api<{ recipes: SlackerRecipeSummary[] }>("GET", "/slacker/recipes")).body.recipes;
    expect(list.map((r) => [r.name, r.exportable])).toEqual([["agentic_one", false], ["prog_one", true]]);
    expect((await h!.api("GET", "/slacker/recipes/prog_one")).body).toMatchObject({ summary: { name: "prog_one" }, recipe: { type: "programmatic" } });
    expect((await h!.api("GET", "/slacker/recipes/bad.name")).status).toBe(400);
    expect((await h!.api("GET", "/slacker/recipes/%2e%2e%2fconfig")).status).toBe(400);
    expect((await h!.api("GET", "/slacker/recipes/missing")).status).toBe(404);
  });

  it("refuses to export an agentic recipe, exports a programmatic one and adds it to MCP disabled", async () => {
    const { state } = await boot();
    await configure();
    await seedRecipes(state);
    const agentic = await h!.api<{ error: string; fix: string }>("POST", "/slacker/export", { names: ["agentic_one"] });
    expect(agentic.status).toBe(400);
    expect(agentic.body.error).toContain("agentic");
    expect((await h!.api("POST", "/slacker/export", { names: ["../x"] })).status).toBe(400);
    for (const flag of ["--help", "-x", "--no-browser"]) {
      const r = await h!.api<{ error: string }>("POST", "/slacker/export", { names: ["prog_one", flag] });
      expect(r.status, flag).toBe(400);
      expect(r.body.error).toContain("not starting with -");
    }
    const ok = await h!.api<{ created: { name: string }[]; mcpServers: Record<string, { args: string[] }> }>("POST", "/slacker/export", { names: ["prog_one"] });
    expect(ok.status).toBe(200);
    expect(ok.body.created.map((c) => c.name)).toEqual(["prog_one_mcp.py"]);
    expect(ok.body.mcpServers["slacker-prog_one_mcp"]!.args[0]).toBe("~/state/exports/prog_one_mcp.py");
    expect((await h!.api("POST", "/slacker/export/add-to-mcp", { file: "../../x.py" })).status).toBe(400);
    const added = await h!.api<{ server: { id: string; enabled: boolean } }>("POST", "/slacker/export/add-to-mcp", { file: "prog_one_mcp.py" });
    expect(added.status).toBe(201);
    expect(added.body.server).toMatchObject({ id: "slacker-prog-one-mcp", enabled: false });
    expect((await h!.api("POST", "/slacker/export/add-to-mcp", { file: "prog_one_mcp.py" })).status).toBe(409);
  });
});

/** A stand-in program (posix): a node script at <root>/<dir>/slacker with the given body. */
function installScript(root: string, dir: string, body: string): string {
  const folder = path.join(root, dir);
  fs.mkdirSync(folder, { recursive: true });
  const exe = path.join(folder, "slacker");
  fs.writeFileSync(exe, `#!/usr/bin/env node\n${body}\n`);
  fs.chmodSync(exe, 0o755);
  return exe;
}

const check = () => h!.api<SlackerCheckResult & { error?: string }>("POST", "/slacker/check", {});
/** What the real program prints for `--version`. */
const VERSION_LINE = "slacker 1.2.3 (build 6a247218)";

describe("versionOf", () => {
  it.each([
    ["slacker 1.2.3 (build 6a247218)", "1.2.3"],
    ["slacker 10.0 (build abc1)\nmore text", "10.0"],
    ["slacker 1.2.3 (build 6a247218)\r\n", "1.2.3"],
  ])("reads the version from %j", (out, version) => {
    expect(versionOf(out)).toBe(version);
  });

  it.each([
    [""],
    ["usage: slacker [-h]"],
    ["Slacker 1.2.3 (build 6a247218)"],
    ["other 1.2.3 (build 6a247218)"],
    ["slacker 1.2.3"],
    ["slacker one (build 6a247218)"],
    [" slacker 1.2.3 (build 6a247218)"],
    ["note\nslacker 1.2.3 (build 6a247218)"],
  ])("refuses %j", (out) => {
    expect(versionOf(out)).toBeUndefined();
  });
});

describe("startsWithProgramName", () => {
  it.each([["slacker 1.2.3 (build 6a247218)"], ["slacker: no sign-in\nmore"], ["slacker"]])("accepts %j", (out) => {
    expect(startsWithProgramName(out)).toBe(true);
  });

  it.each([[""], ["slackerx 1.0"], ["Slacker 1.2.3"], ["other-tool: token expired"], ["note\nslacker 1.2.3 (build 6a247218)"]])("refuses %j", (out) => {
    expect(startsWithProgramName(out)).toBe(false);
  });
});

describe("a changed program switches Site Decoder off (PUT /api/slacker/settings)", () => {
  const settings = async () => (await h!.api<SlackerSettingsView>("GET", "/slacker/settings")).body;

  it.skipIf(IS_WIN)("a save that changes the program while on is stored off, even when it asks for on", async () => {
    await boot();
    await configure({});
    const other = installScript(h!.fx.root, "other", `console.log("${VERSION_LINE}");`);

    const saved = await h!.api<SlackerSettingsView>("PUT", "/slacker/settings", { command: other, enabled: true });

    expect(saved.body).toMatchObject({ command: other, enabled: false });
    expect(await settings()).toMatchObject({ command: other, enabled: false });
    expect((await h!.api<SlackerStatus>("GET", "/slacker/status")).body.ready).toBe(false);
  });

  it("a save that leaves the program as it was keeps Site Decoder on", async () => {
    await boot();
    await configure({});

    await h!.api("PUT", "/slacker/settings", { model: "other-model" });
    await h!.api("PUT", "/slacker/settings", { command: slackerBin(h!.fx.root) });

    expect((await settings()).enabled).toBe(true);
  });

  it("clearing the program while on switches it off too", async () => {
    await boot();
    await configure({});

    await h!.api("PUT", "/slacker/settings", { command: "" });

    expect(await settings()).toMatchObject({ command: "", enabled: false });
  });
});

describe("Check it works (POST /api/slacker/check)", () => {
  it("refuses without the token", async () => {
    await boot();
    const res = await fetch(`${h!.base}/api/slacker/check`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("passes with the program, an AI and every value set, and writes an audit row", async () => {
    await boot();
    await configure({});
    expect((await check()).body).toEqual({ ok: true, version: "1.2.3" });
    const row = readAudit(studioPaths(h!.home).auditLog).find((r) => r.tool === "slacker-check");
    expect(row?.args).toMatchObject({ argv: [slackerBin(h!.fx.root), "--version"] });
    // A check is not a run: nothing is kept and no recipe is written.
    expect((await h!.api<{ runs: SlackerRunSummary[] }>("GET", "/slacker/runs")).body.runs).toEqual([]);
    expect(fs.existsSync(path.join(h!.fx.root, "state", "recipes"))).toBe(false);
  });

  it("runs while Site Decoder is switched off, and leaves it off", async () => {
    await boot();
    await h!.api("PUT", "/slacker/settings", { enabled: false, command: slackerBin(h!.fx.root) });

    const res = await check();

    expect(res.body).toEqual({ ok: true, version: "1.2.3" });
    expect((await h!.api<SlackerSettingsView>("GET", "/slacker/settings")).body.enabled).toBe(false);
    expect(readAudit(studioPaths(h!.home).auditLog).filter((r) => r.tool === "slacker-check")).toHaveLength(1);
  });

  it("names the cause: nothing saved, a missing file, a file that is not a program", async () => {
    await boot();
    expect((await check()).body).toEqual({ ok: false, cause: "not-found" });
    await h!.api("PUT", "/slacker/settings", { command: path.join(h!.fx.root, "bin", "nope"), model: "m" });
    expect((await check()).body).toEqual({ ok: false, cause: "not-found" });
    const notes = path.join(h!.fx.root, "notes.txt");
    fs.writeFileSync(notes, "not a program\n");
    await h!.api("PUT", "/slacker/settings", { command: notes });
    expect((await check()).body).toEqual({ ok: false, cause: "wrong-file" });
    // No spawn was tried for any of these.
    expect(readAudit(studioPaths(h!.home).auditLog).filter((r) => r.tool === "slacker-check")).toEqual([]);
  });

  it("passes with no AI chosen, and names the cause for a setting with no value", async () => {
    await boot();
    await h!.api("PUT", "/slacker/settings", { enabled: true, command: slackerBin(h!.fx.root) });
    expect((await check()).body).toEqual({ ok: true, version: "1.2.3" });
    await configure({ SLACKER_ROLE: "" });
    expect((await check()).body).toEqual({ ok: false, cause: "no-sign-in" });
  });

  it.skipIf(IS_WIN)("a program that ends with an error is the wrong file, whatever words it prints", async () => {
    await boot();
    await h!.api("PUT", "/slacker/settings", { command: installScript(h!.fx.root, "bad", "process.exit(3);"), model: "m" });
    expect((await check()).body).toEqual({ ok: false, cause: "wrong-file" });
    // Sign-in words from a file that never named itself as the program do not count.
    await h!.api("PUT", "/slacker/settings", { command: installScript(h!.fx.root, "signin", 'console.error("Your credentials have expired"); process.exit(1);') });
    expect((await check()).body).toEqual({ ok: false, cause: "wrong-file" });
    await h!.api("PUT", "/slacker/settings", { command: installScript(h!.fx.root, "signin-out", 'console.log("other-tool: your token expired"); process.exit(1);') });
    expect((await check()).body).toEqual({ ok: false, cause: "wrong-file" });
  });

  it.skipIf(IS_WIN)("the program itself ending with a sign-in error is no sign-in", async () => {
    await boot();
    await h!.api("PUT", "/slacker/settings", { command: installScript(h!.fx.root, "own", `console.log("${VERSION_LINE}"); console.error("Your credentials have expired"); process.exit(1);`) });

    const res = await check();

    expect(res.body).toEqual({ ok: false, cause: "no-sign-in" });
  });

  it.skipIf(IS_WIN).each([
    ["prints a help page", 'console.log("usage: tool [-h]");'],
    ["is another program with a version", 'console.log("other-tool 1.2.3 (build 6a247218)");'],
    ["prints the line second", `console.log("hello\\n${VERSION_LINE}");`],
    ["prints the line on the error stream", `console.error("${VERSION_LINE}");`],
    ["prints nothing", ""],
  ])("a file that runs but %s is not the program", async (_what, body) => {
    await boot();
    await h!.api("PUT", "/slacker/settings", { command: installScript(h!.fx.root, "other", body), model: "m", enabled: true });

    const res = await check();

    expect(res.body).toEqual({ ok: false, cause: "wrong-file" });
  });

  it.skipIf(IS_WIN)("stops a program that does not answer in time, and a second check waits its turn", async () => {
    await boot({ slackerTimeoutMs: 300 });
    await h!.api("PUT", "/slacker/settings", { command: installScript(h!.fx.root, "slow", "setTimeout(() => {}, 60000);"), model: "m" });
    const started = Date.now();
    const first = check();
    await waitFor(async () => (readAudit(studioPaths(h!.home).auditLog).some((r) => r.tool === "slacker-check") ? true : undefined), 4000);
    expect((await check()).status).toBe(429);
    expect((await first).body).toEqual({ ok: false, cause: "will-not-start" });
    expect(Date.now() - started).toBeLessThan(8000);
  });

  it.skipIf(IS_WIN)("never uses a shell: a location full of shell words is one program, not a command line", async () => {
    await boot();
    const marker = path.join(h!.fx.root, "pwned");
    const exe = installScript(h!.fx.root, `a b; touch ${path.basename(marker)}; $(touch ${path.basename(marker)})`, `console.log("${VERSION_LINE}");`);
    expect((await h!.api("PUT", "/slacker/settings", { command: exe, model: "m", enabled: true })).status).toBe(200);
    expect((await check()).body).toEqual({ ok: true, version: "1.2.3" });
    expect(fs.existsSync(marker)).toBe(false);
    // The check runs in the data home, so a shell would have made the file there.
    expect(fs.existsSync(path.join(h!.home, path.basename(marker)))).toBe(false);
  });

  it.skipIf(IS_WIN)("reads a capped amount and sends none of what the program printed", async () => {
    await boot();
    await configure({ FAKE_SLACKER_ECHO: "s3cr3t-value-123" });
    // Prints about 3 MB, then fails only if it was handed the user's extra setting.
    const exe = installScript(h!.fx.root, "loud", `process.stdout.write("${VERSION_LINE}\\n" + "PRINTED-MARKER\\n".repeat(200000), () => process.exit(process.env.FAKE_SLACKER_ECHO ? 7 : 0));`);
    await h!.api("PUT", "/slacker/settings", { command: exe });
    const res = await check();
    // ok: the version run got none of the user's extra settings.
    expect(res.body).toEqual({ ok: true, version: "1.2.3" });
    expect(JSON.stringify(res.body)).not.toContain("PRINTED-MARKER");
    expect(h!.logs.join("\n")).not.toContain("PRINTED-MARKER");
  });
});

describe("plugin presets", () => {
  it("lists a data-home plugin's slackerPresets (prefixed with its id) and drops malformed ones", async () => {
    const plugin = [
      "export default {",
      '  title: "Preset demo",',
      "  slackerPresets() {",
      '    return [{ id: "mine", label: "Use my install", command: "~/bin/slacker", env: { ROLE: "" } }, { id: "Bad Id", label: "x" }];',
      "  },",
      "};",
      "",
    ].join("\n");
    h = await startHarness("vs-slacker-preset-", { homeFiles: { "plugins/preset-demo/plugin.mjs": plugin } });
    const view = (await h.api<SlackerSettingsView>("GET", "/slacker/settings")).body;
    expect(view.presets).toEqual([{ id: "preset-demo/mine", label: "Use my install", command: "~/bin/slacker", env: { ROLE: "" } }]);
  });
});

describe("doctor line", () => {
  it("reports Slacker as optional when unset, else installed / configured / recipe count", () => {
    expect(checkSlacker(undefined)).toMatchObject({ level: "PASS", detail: expect.stringContaining("not set up") });
    expect(checkSlacker({ enabled: true }, {}, "/nonexistent")).toMatchObject({ level: "WARN", detail: "Site Decoder: not installed, not configured (no program chosen), on, 0 recipe(s)" });
    // A model is optional, so a saved program alone counts as configured.
    expect(checkSlacker({ command: "/nonexistent/slacker", enabled: true }, {}, "/nonexistent")).toMatchObject({ level: "WARN", detail: "Site Decoder: not installed, configured, on, 0 recipe(s)" });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-doctor-slacker-"));
    try {
      fs.mkdirSync(path.join(dir, "recipes"));
      fs.writeFileSync(path.join(dir, "recipes", "a.json"), "{}");
      const exe = installFake(dir);
      expect(checkSlacker({ command: exe, model: "m", home: dir, enabled: true })).toEqual({ level: "PASS", label: "site-decoder", detail: "Site Decoder: installed, configured, on, 1 recipe(s)" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
