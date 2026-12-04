/**
 * server/calendar-hub/people.test.ts — the People layer (D11, D5).
 *
 *  - negative control: a row without consent yields no event, and its name
 *    is absent from the parse result, the API view and the store file;
 *    withdrawing consent removes the person on the next sync;
 *  - a year in the CSV is dropped and never reaches the store; stored
 *    people dates are { day, month } only;
 *  - 29 February shows on 28 February in 2027 and 2100, on 29 February in 2028;
 *  - a numeric date such as 14/03 is refused as ambiguous;
 *  - the roster is read inside vault.root only; a missing vault or file is a
 *    clear source error.
 *
 * Synthetic names only.
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createApp, type AppContext } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema } from "../../shared/types.js";
import type { HubSyncResponse, HubView } from "../../shared/calendar-hub.js";
import { expandPeople, parseDayMonth, parseRoster, ROSTER_MAX_ROWS, type RosterPerson } from "./people.js";

const HEADER = "Name,Birthday,Anniversary,Consent,Team";
/** A year that must never reach the store, matched outside any hex id or epoch number. */
const YEAR_RE = /(?<![0-9a-f])1987(?![0-9a-f])/;

function people(csv: string): RosterPerson[] {
  const r = parseRoster(csv);
  if ("error" in r) throw new Error(r.error);
  return r.people;
}

describe("parseRoster", () => {
  it("reads consented rows only; a row without consent is dropped before its name is read", () => {
    const csv = [
      HEADER,
      "Sam Example,--03-14,15 Jun,yes,Inbound",
      "Robin Sample,14 March,,Y,",
      "Alex Placeholder,Mar 14,,true,",
      "Jo Tester,,--09-01,1,",
      "Kim Nocon,--05-05,,no,",
      "Lee Blankform,14/03,,,",
      "Pat Maybeso,not a date,,maybe,",
    ].join("\r\n");
    const r = parseRoster(csv);
    if ("error" in r) throw new Error(r.error);
    expect(r.people.map((p) => p.name)).toEqual(["Sam Example", "Robin Sample", "Alex Placeholder", "Jo Tester"]);
    expect(r.people[0]).toEqual({ name: "Sam Example", birthday: { day: 14, month: 3 }, anniversary: { day: 15, month: 6 } });
    expect(r.people[3]).toEqual({ name: "Jo Tester", anniversary: { day: 1, month: 9 } });
    expect(r.skipped).toBe(3);
    // Negative control: nothing of an unconsented row survives, not even a warning about its bad date.
    const all = JSON.stringify(r);
    for (const n of ["Kim Nocon", "Lee Blankform", "Pat Maybeso"]) expect(all).not.toContain(n);
    expect(r.warnings).toEqual(["3 rows without consent were skipped"]);
  });

  it("drops a year with a warning (row numbers only) and keeps { day, month } only", () => {
    const csv = [HEADER, "Sam Example,1987-07-04,,yes", "Robin Sample,14 March 1987,\"March 2, 1987\",yes", "Alex Placeholder,4th of July,,yes"].join("\n");
    const r = parseRoster(csv);
    if ("error" in r) throw new Error(r.error);
    expect(r.people).toEqual([
      { name: "Sam Example", birthday: { day: 4, month: 7 } },
      { name: "Robin Sample", birthday: { day: 14, month: 3 }, anniversary: { day: 2, month: 3 } },
      { name: "Alex Placeholder", birthday: { day: 4, month: 7 } },
    ]);
    for (const p of r.people) for (const d of [p.birthday, p.anniversary]) if (d) expect(Object.keys(d).sort()).toEqual(["day", "month"]);
    expect(YEAR_RE.test(JSON.stringify(r))).toBe(false);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/^rows 2, 3: a year was dropped .*never stores the year/);
    expect(r.warnings[0]).not.toContain("Sam");
  });

  it("refuses an ambiguous numeric date and an impossible day, without echoing the cell", () => {
    const r = parseRoster([HEADER, "Sam Example,14/03,,yes", "Robin Sample,03/14/1987,--02-30,yes", "Alex Placeholder,--02-29,,yes"].join("\n"));
    if ("error" in r) throw new Error(r.error);
    expect(r.people).toEqual([{ name: "Alex Placeholder", birthday: { day: 29, month: 2 } }]);
    expect(r.warnings.join("\n")).toMatch(/row 2: the birthday is a numeric date that could be read two ways/);
    expect(r.warnings.join("\n")).toMatch(/row 3: the anniversary is not a real day/);
    expect(r.warnings.join("\n")).toMatch(/row 2: no birthday or anniversary/);
    expect(YEAR_RE.test(JSON.stringify(r))).toBe(false);
    expect(JSON.stringify(r)).not.toContain("14/03");
    expect(parseDayMonth("14/03")).toEqual({ problem: "ambiguous" });
    expect(parseDayMonth("14.03")).toEqual({ problem: "ambiguous" });
    expect(parseDayMonth("03-14")).toEqual({ problem: "ambiguous" });
    expect(parseDayMonth("--03-14")).toEqual({ value: { day: 14, month: 3 }, yearDropped: false });
    expect(parseDayMonth("Mar 14")).toEqual({ value: { day: 14, month: 3 }, yearDropped: false });
    expect(parseDayMonth("  ")).toBeUndefined();
    expect(parseDayMonth("Smarch 14")).toEqual({ problem: "unreadable" });
  });

  it("needs the header; reads quoted cells; single-lines and caps names; caps the rows", () => {
    expect(parseRoster("")).toEqual({ error: expect.stringMatching(/header name,birthday,anniversary,consent/) });
    expect(parseRoster("name,birthday\nSam Example,--03-14")).toEqual({ error: expect.stringMatching(/header/) });
    expect(people(`\uFEFF${HEADER}\n"Example, Sam",--03-14,,yes\n"Robin\nSample",--03-15,,yes`).map((p) => p.name)).toEqual(["Example, Sam", "Robin Sample"]);
    expect(people(`${HEADER}\n${"x".repeat(200)},--03-14,,yes`)[0]!.name).toHaveLength(80);
    const many = [HEADER, ...Array.from({ length: ROSTER_MAX_ROWS + 5 }, (_, i) => `Person ${i},--01-01,,yes`)].join("\n");
    const r = parseRoster(many);
    if ("error" in r) throw new Error(r.error);
    expect(r.people).toHaveLength(ROSTER_MAX_ROWS);
    expect(r.warnings[0]).toMatch(/more than 500 rows/);
  });
});

describe("expandPeople", () => {
  const leap: RosterPerson[] = [{ name: "Sam Example", birthday: { day: 29, month: 2 } }];
  const dates = (from: string, to: string, p = leap, tz = "UTC") => expandPeople(p, { sourceId: "people-1", layer: "people", from: Date.parse(`${from}T00:00:00Z`), to: Date.parse(`${to}T00:00:00Z`), tz }).map((e) => e.date);

  it("29 February shows on 28 February in 2027 and 2100, and on 29 February in 2028", () => {
    expect(dates("2027-01-01", "2029-01-01")).toEqual(["2027-02-28", "2028-02-29"]);
    expect(dates("2100-01-01", "2101-01-01")).toEqual(["2100-02-28"]);
  });

  it("makes all-day birthday and anniversary events inside the window, with stable ids", () => {
    const p: RosterPerson[] = [
      { name: "Sam Example", birthday: { day: 14, month: 3 }, anniversary: { day: 2, month: 4 } },
      { name: "Sam Example", birthday: { day: 20, month: 3 } },
    ];
    const opts = { sourceId: "people-1", layer: "people" as const, from: Date.parse("2027-03-01T05:00:00Z"), to: Date.parse("2027-04-01T04:00:00Z"), tz: "America/New_York" };
    const evs = expandPeople(p, opts);
    expect(evs.map((e) => [e.kind, e.title, e.date, e.endDate])).toEqual([
      ["birthday", "Birthday: Sam Example", "2027-03-14", "2027-03-15"],
      ["birthday", "Birthday: Sam Example", "2027-03-20", "2027-03-21"],
    ]);
    // Local midnight on 14 March is still EST (the clocks change at 02:00 that day).
    expect(evs[0]).toMatchObject({ allDay: true, layer: "people", start: Date.parse("2027-03-14T05:00:00Z"), end: Date.parse("2027-03-15T04:00:00Z"), attendees: 0, organizer: "", body: "" });
    // Same name twice: distinct ids. Same input: the same ids.
    expect(new Set(evs.map((e) => e.id)).size).toBe(2);
    expect(expandPeople(p, opts).map((e) => e.id)).toEqual(evs.map((e) => e.id));
    expect(evs.every((e) => /^[a-f0-9]{16}$/.test(e.id))).toBe(true);
    const april = expandPeople(p, { ...opts, from: Date.parse("2027-04-01T04:00:00Z"), to: Date.parse("2027-05-01T04:00:00Z") });
    expect(april.map((e) => [e.title, e.date])).toEqual([["Anniversary: Sam Example", "2027-04-02"]]);
  });
});

/* ------------------------------ over HTTP ------------------------------ */

interface Running {
  base: string;
  token: string;
  home: string;
  root: string;
  server: Server;
  ctx: AppContext;
  logs: string[];
  responses: string[];
}
const running: Running[] = [];
afterEach(async () => {
  while (running.length) {
    const r = running.pop()!;
    await r.ctx.mcp.closeAll();
    await new Promise<void>((res) => r.server.close(() => res()));
    fs.rmSync(r.home, { recursive: true, force: true });
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

async function start(opts: { vault: boolean }): Promise<Running> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-people-home-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-hub-people-root-"));
  const vaultRoot = path.join(root, "Vault");
  fs.mkdirSync(path.join(vaultRoot, "People"), { recursive: true });
  const config = ConfigSchema.parse({
    workspaceRoots: [root],
    timezone: "UTC",
    ...(opts.vault ? { vault: { root: vaultRoot } } : {}),
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    defaultModel: "mock-small",
  });
  const logs: string[] = [];
  const clock = new Date("2027-02-20T12:00:00Z");
  const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null, log: (m: string) => logs.push(m), clock: () => clock });
  const server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((res) => server.once("listening", () => res()));
  const r: Running = { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: ctx.token, home, root, server, ctx, logs, responses: [] };
  running.push(r);
  return r;
}

async function call(r: Running, method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await fetch(`${r.base}${p}`, {
    method,
    headers: { "x-vault-token": r.token, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  r.responses.push(text);
  return { status: res.status, json: text ? JSON.parse(text) : undefined };
}

describe("People source over HTTP", () => {
  it("consent off: no event and the name never reaches the store; a year never reaches the store; 29 Feb on 28 Feb in 2027", async () => {
    const r = await start({ vault: true });
    const rosterFile = path.join(r.root, "Vault", "People", "roster.csv");
    const write = (rows: string[]): void => fs.writeFileSync(rosterFile, [HEADER, ...rows].join("\n") + "\n");
    write(["Sam Example,1987-03-14,--04-02,yes,", "Robin Sample,--02-29,,yes,", "Kim Nocon,--03-01,,no,", "Lee Blankform,--03-02,,,"]);

    const added = await call(r, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "Team birthdays", layer: "people" });
    expect(added.status).toBe(201);
    const id = added.json.source.id as string;
    expect(added.json.source).toMatchObject({ kind: "roster", layer: "people", file: "People/roster.csv" });

    const s = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s.results[0]).toMatchObject({ ok: true, added: 3, removed: 0, total: 3 });
    const v = (await call(r, "GET", "/api/calendar-hub?from=2027-02-20&days=62")).json as HubView;
    expect(v.events.map((e) => [e.title, e.kind, e.date, e.layer])).toEqual([
      ["Birthday: Robin Sample", "birthday", "2027-02-28", "people"],
      ["Birthday: Sam Example", "birthday", "2027-03-14", "people"],
      ["Anniversary: Sam Example", "anniversary", "2027-04-02", "people"],
    ]);
    expect(v.layerCounts.people).toBe(3);
    expect(v.sources[0]!.warnings.join("\n")).toMatch(/row 2: a year was dropped/);
    expect(v.sources[0]!.warnings.join("\n")).toMatch(/2 rows without consent were skipped/);

    const storeFile = path.join(r.home, "calendar-hub", "sources", `${id}.json`);
    const stored = fs.readFileSync(storeFile, "utf8");
    for (const n of ["Kim Nocon", "Lee Blankform"]) {
      expect(stored, "store file").not.toContain(n);
      for (const body of r.responses) expect(body, "API response").not.toContain(n);
      for (const l of r.logs) expect(l, "log line").not.toContain(n);
    }
    expect(YEAR_RE.test(stored)).toBe(false);
    for (const body of r.responses) expect(YEAR_RE.test(body)).toBe(false);
    expect(fs.readFileSync(path.join(r.home, "config.json"), "utf8")).not.toContain("Sam Example");

    // Consent withdrawn: the person leaves the store on the next sync.
    write(["Sam Example,--03-14,--04-02,no,", "Robin Sample,--02-29,,yes,"]);
    const s2 = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s2.results[0]).toMatchObject({ ok: true, added: 0, changed: 0, removed: 2, total: 1 });
    expect(fs.readFileSync(storeFile, "utf8")).not.toContain("Sam Example");
  });

  it("reads inside the vault only, and reports a missing file, a bad header or a missing vault as a source error", async () => {
    const r = await start({ vault: true });
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "Out", layer: "people", file: "../outside.csv" })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "Abs", layer: "people", file: path.join(r.root, "x.csv") })).status).toBe(400);
    expect((await call(r, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "Url", layer: "people", url: "https://calendar.example.com/a.ics" })).status).toBe(400);

    const id = (await call(r, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "Missing", layer: "people", file: "People/missing.csv" })).json.source.id as string;
    let s = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s.results[0]).toMatchObject({ ok: false, error: "no roster file at People/missing.csv in the vault" });
    fs.writeFileSync(path.join(r.root, "Vault", "People", "missing.csv"), "who,when\nSam Example,--03-14\n");
    s = (await call(r, "POST", "/api/calendar-hub/sync", { sourceId: id })).json as HubSyncResponse;
    expect(s.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/header name,birthday,anniversary,consent/) });

    const r2 = await start({ vault: false });
    const id2 = (await call(r2, "POST", "/api/calendar-hub/sources", { kind: "roster", label: "People", layer: "people" })).json.source.id as string;
    const s3 = (await call(r2, "POST", "/api/calendar-hub/sync", { sourceId: id2 })).json as HubSyncResponse;
    expect(s3.results[0]).toMatchObject({ ok: false, error: expect.stringMatching(/no vault is set/) });
  });
});
