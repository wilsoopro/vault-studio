/**
 * server/userscripts-pack.test.ts — package E: userscript pack export/import.
 *
 * GET /api/userscripts/pack exports the registry (and build) scripts, never
 * the bundled sensor or a look-alike. POST /api/userscripts/pack/import
 * validates every script (header, @name, @match, limits), writes through the
 * guarded hub swap, skips an id already present unless ?replace=1, and with
 * ?dryRun=1 writes nothing. These are the package E acceptance checks.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { startHarness, type Harness } from "./wave4-testing.js";
import type { UserscriptInfo, UserscriptPack, UserscriptPackImportResult } from "../shared/types.js";

const script = (name: string, host: string, body = "document.title += ' (helper)';"): string =>
  ["// ==UserScript==", `// @name         ${name}`, "// @version      1.0.0", `// @match        https://${host}/*`, "// @grant        none", "// ==/UserScript==", body, ""].join("\n");

const ONE = script("Example helper", "example.com");
const TWO = script("Docs helper", "docs.example.org");
const LOOKALIKE = script("Vault Capture", "example.net");

const pack = (scripts: unknown[]): Record<string, unknown> => ({ schema: "vault-studio/userscripts", version: 1, exportedAt: "2026-01-01T00:00:00.000Z", scripts });

const harnesses: Harness[] = [];
async function harness(homeFiles: Record<string, string> = {}): Promise<Harness> {
  const h = await startHarness("vs-uspack-", { homeFiles });
  harnesses.push(h);
  return h;
}
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
});

const list = async (h: Harness): Promise<UserscriptInfo[]> => (await h.api<{ scripts: UserscriptInfo[] }>("GET", "/userscripts")).body.scripts;
const importPack = (h: Harness, body: unknown, query = "") => h.api<UserscriptPackImportResult & { error?: string }>("POST", `/userscripts/pack/import${query}`, body);
const served = async (h: Harness, id: string): Promise<string> => (await fetch(`${h.base}/api/userscripts/${id}.user.js`, { headers: { "x-vault-token": h.token } })).text();

describe("userscript pack export", () => {
  it("exports registry scripts (auth-gated), never the bundled sensor or a look-alike", async () => {
    const a = await harness({
      "userscripts/one.user.js": ONE,
      "userscripts/fake.user.js": LOOKALIKE,
      "userscripts/registry.json": JSON.stringify([
        { id: "one", name: "One", description: "First helper", file: "one.user.js" },
        { id: "fake", name: "Fake", file: "fake.user.js" },
        { id: "gone", name: "Gone", file: "gone.user.js" },
      ]),
    });
    // A registry entry pointing inside a workspace root (absolute) is exported too.
    const outside = path.join(a.fx.root, "two.user.js");
    fs.writeFileSync(outside, TWO);
    const reg = JSON.parse(fs.readFileSync(path.join(a.home, "userscripts", "registry.json"), "utf8")) as unknown[];
    reg.push({ id: "two", name: "Two", file: outside });
    fs.writeFileSync(path.join(a.home, "userscripts", "registry.json"), JSON.stringify(reg));

    expect((await fetch(`${a.base}/api/userscripts/pack`)).status).toBe(401);
    const res = await fetch(`${a.base}/api/userscripts/pack`, { headers: { "x-vault-token": a.token } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="vault-studio-userscripts-\d{4}-\d{2}-\d{2}\.pack\.json"/);
    const p = (await res.json()) as UserscriptPack;
    expect(p).toMatchObject({ schema: "vault-studio/userscripts", version: 1 });
    expect(Number.isNaN(Date.parse(p.exportedAt))).toBe(false);
    expect(p.scripts.map((s) => s.id)).toEqual(["one", "two"]);
    expect(p.scripts[0]).toEqual({ id: "one", name: "One", description: "First helper", source: ONE });
    expect(JSON.stringify(p)).not.toMatch(/vault-capture|__VS_CAPTURE_SECRET__|"file"/);
    expect(a.logs.some((l) => /left out fake: it claims the bundled sensor/.test(l))).toBe(true);
    expect(a.logs.some((l) => /left out gone: the file is not a readable/.test(l))).toBe(true);
  });

  it("keeps the exported pack under the 8 MB import limit, leaving out what does not fit", async () => {
    const big = (n: number) => script(`Big ${n}`, "example.com", `const pad = "${"x".repeat(500 * 1024)}";`);
    const files: Record<string, string> = {};
    const reg: unknown[] = [];
    for (let n = 0; n < 18; n++) {
      files[`userscripts/big-${n}.user.js`] = big(n);
      reg.push({ id: `big-${n}`, name: `Big ${n}`, file: `big-${n}.user.js` });
    }
    files["userscripts/registry.json"] = JSON.stringify(reg);
    const a = await harness(files);
    const res = await fetch(`${a.base}/api/userscripts/pack`, { headers: { "x-vault-token": a.token } });
    const text = await res.text();
    expect(Buffer.byteLength(text)).toBeLessThan(8 * 1024 * 1024);
    const p = JSON.parse(text) as UserscriptPack;
    expect(p.scripts.length).toBeGreaterThan(10);
    expect(p.scripts.length).toBeLessThan(18);
    expect(a.logs.some((l) => /left out big-17: the pack would be larger than 8 MB/.test(l))).toBe(true);
    // And it imports.
    const b = await harness();
    expect((await importPack(b, p, "?dryRun=1")).body.imported).toHaveLength(p.scripts.length);
  });
});

describe("userscript pack import", () => {
  it("round-trips an export into a fresh home: dry run writes nothing, import lists and serves them", async () => {
    const a = await harness({
      "userscripts/one.user.js": ONE,
      "userscripts/two.user.js": TWO,
      "userscripts/registry.json": JSON.stringify([
        { id: "one", name: "One", description: "First helper", file: "one.user.js" },
        { id: "two", name: "Two", file: "two.user.js" },
      ]),
    });
    const exported = (await a.api<UserscriptPack>("GET", "/userscripts/pack")).body;

    const b = await harness();
    const dry = await importPack(b, exported, "?dryRun=1");
    expect(dry.status).toBe(200);
    expect(dry.body).toEqual({ dryRun: true, imported: ["one", "two"], replaced: [], skipped: [], warnings: [] });
    expect(fs.existsSync(path.join(b.home, "userscripts"))).toBe(false);
    expect((await list(b)).map((s) => s.id)).toEqual(["vault-capture"]);

    const real = await importPack(b, exported);
    expect(real.body).toMatchObject({ dryRun: false, imported: ["one", "two"], skipped: [] });
    const rows = (await list(b)).filter((s) => s.origin === "registry");
    expect(rows.map((s) => [s.id, s.name, s.description, s.exists])).toEqual([
      ["one", "One", "First helper", true],
      ["two", "Two", "", true],
    ]);
    expect(rows[0]!.matches).toEqual(["https://example.com/*"]);
    expect(await served(b, "one")).toBe(ONE);
    expect(JSON.parse(fs.readFileSync(path.join(b.home, "userscripts", "registry.json"), "utf8"))).toEqual([
      { id: "one", name: "One", description: "First helper", file: "one.user.js" },
      { id: "two", name: "Two", file: "two.user.js" },
    ]);
    // The swap leaves no staging folders behind.
    expect(fs.readdirSync(b.home).filter((f) => f.includes(".staging-") || f.includes(".old-"))).toEqual([]);
  });

  it("refuses a bad pack envelope and skips each bad script with the reason", async () => {
    const b = await harness();
    expect((await importPack(b, { schema: "something-else", version: 1, scripts: [] })).status).toBe(400);
    expect((await importPack(b, { ...pack([]), version: 2 })).status).toBe(400);
    expect((await importPack(b, { ...pack([]), scripts: "nope" })).status).toBe(400);
    expect((await importPack(b, [])).status).toBe(400);
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, source: ONE }));
    const big = await importPack(b, pack(tooMany));
    expect(big.status).toBe(400);
    expect(big.body.error).toMatch(/at most 50/);

    const r = await importPack(
      b,
      pack([
        { id: "no-header", name: "No header", source: "document.title = 'x';" },
        { id: "no-match", name: "No match", source: ONE.replace("// @match        https://example.com/*\n", "") },
        { id: "no-name", name: "No name", source: ONE.replace("// @name         Example helper\n", "") },
        { id: "vault-capture", name: "Sensor", source: ONE },
        { id: "look-alike", name: "Look-alike", source: LOOKALIKE },
        { id: "Bad_Id", name: "Bad id", source: ONE },
        { id: "huge", name: "Huge", source: ONE + "x".repeat(512 * 1024) },
        { id: "no-source", name: "No source" },
        "not an object",
        { id: "good", name: "Good", source: ONE },
        { id: "good", name: "Good again", source: ONE },
      ]),
    );
    expect(r.status).toBe(200);
    expect(r.body.imported).toEqual(["good"]);
    const why = Object.fromEntries(r.body.skipped.map((s) => [s.id, s.reason]));
    expect(why).toMatchObject({
      "no-header": expect.stringMatching(/==UserScript== header/),
      "no-match": expect.stringMatching(/@match or @include/),
      "no-name": expect.stringMatching(/@name/),
      "vault-capture": expect.stringMatching(/bundled sensor is never imported/),
      "look-alike": expect.stringMatching(/claims the bundled sensor/),
      Bad_Id: expect.stringMatching(/lower-case/),
      huge: expect.stringMatching(/512 KB/),
      "no-source": expect.stringMatching(/no source/),
      "#9": expect.stringMatching(/lower-case/),
      good: expect.stringMatching(/twice/),
    });
    expect(fs.readdirSync(path.join(b.home, "userscripts")).sort()).toEqual(["good.user.js", "registry.json"]);
  });

  it("skips an id collision, then overwrites it with ?replace=1", async () => {
    const b = await harness({
      "userscripts/one.user.js": ONE,
      "userscripts/stray.user.js": ONE,
      "userscripts/registry.json": JSON.stringify([{ id: "one", name: "One", file: "one.user.js" }, { note: "kept as written" }]),
    });
    const v2 = ONE.replace("1.0.0", "2.0.0");
    const incoming = pack([{ id: "one", name: "One v2", source: v2 }, { id: "stray", name: "Stray", source: v2 }]);

    const first = await importPack(b, incoming);
    expect(first.body.imported).toEqual([]);
    expect(first.body.skipped).toEqual([
      { id: "one", reason: expect.stringMatching(/already in your scripts; import with replace/) },
      { id: "stray", reason: expect.stringMatching(/stray\.user\.js already exists/) },
    ]);
    expect(await served(b, "one")).toBe(ONE);

    const again = await importPack(b, incoming, "?replace=1");
    expect(again.body).toMatchObject({ imported: ["one", "stray"], replaced: ["one", "stray"], skipped: [] });
    expect(await served(b, "one")).toBe(v2);
    expect((await list(b)).find((s) => s.id === "one")).toMatchObject({ name: "One v2", version: "2.0.0" });
    // Entries the hub does not read are kept as written; the replaced one is not duplicated.
    expect(JSON.parse(fs.readFileSync(path.join(b.home, "userscripts", "registry.json"), "utf8"))).toEqual([
      { note: "kept as written" },
      { id: "one", name: "One v2", file: "one.user.js" },
      { id: "stray", name: "Stray", file: "stray.user.js" },
    ]);
  });

  it("imports a script the hub will not serve yet, or one that uses eval, with a warning", async () => {
    const b = await harness();
    const remote = ONE.replace("// @grant        none", "// @require      https://cdn.example.net/lib.js\n// @grant        none");
    const r = await importPack(b, pack([
      { id: "remote", name: "Remote", source: remote },
      { id: "evals", name: "Evals", source: script("Evals", "example.com", "eval('1 + 1');") },
    ]));
    expect(r.body.imported).toEqual(["remote", "evals"]);
    expect(r.body.warnings).toEqual([
      expect.stringMatching(/^remote: imported, but it will not be served until fixed: @require/),
      expect.stringMatching(/^evals: runs code built from text/),
    ]);
    const rows = await list(b);
    expect(rows.find((s) => s.id === "remote")).toMatchObject({ exists: false, problem: expect.stringMatching(/@require/) });
    expect(rows.find((s) => s.id === "evals")).toMatchObject({ exists: true });
  });

  it("never writes through a dangling <id>.user.js link: it counts as taken, and replace swaps in a regular file (review m2)", async () => {
    const b = await harness({ "userscripts/registry.json": "[]" });
    const elsewhere = path.join(b.fx.root, "elsewhere.user.js");
    const link = path.join(b.home, "userscripts", "dang.user.js");
    fs.symlinkSync(elsewhere, link);
    expect(fs.existsSync(link)).toBe(false);
    const incoming = pack([{ id: "dang", name: "Dang", source: ONE }]);
    const first = await importPack(b, incoming);
    expect(first.body.skipped).toEqual([{ id: "dang", reason: expect.stringMatching(/dang\.user\.js already exists/) }]);
    const again = await importPack(b, incoming, "?replace=1");
    expect(again.body).toMatchObject({ imported: ["dang"], replaced: ["dang"] });
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(link).isFile()).toBe(true);
    expect(fs.readFileSync(link, "utf8")).toBe(ONE);
    expect(fs.existsSync(elsewhere)).toBe(false);
  });

  it("refuses to overwrite a registry.json that is not a JSON array", async () => {
    const b = await harness({ "userscripts/registry.json": "{ not json" });
    const r = await importPack(b, pack([{ id: "one", name: "One", source: ONE }]));
    expect(r.status).toBe(409);
    expect(fs.readFileSync(path.join(b.home, "userscripts", "registry.json"), "utf8")).toBe("{ not json");
  });
});
