/**
 * server/calendar-hub/ics.test.ts — the hand-written ICS reader (D4) and the
 * guarded feed fetcher (D12), on synthetic fixtures in __fixtures__/.
 *
 *  - all-day events: DTEND exclusive, the local date kept in a western and
 *    an eastern zone;
 *  - timed TZID events across a DST change, fixed-offset VTIMEZONEs, an
 *    unknown zone falling back with a warning, floating time;
 *  - recurrence: weekly BYDAY with EXDATE, a RECURRENCE-ID override, COUNT,
 *    UNTIL, monthly last-Friday, yearly all-day, window bounds, an
 *    unsupported rule kept as its first occurrence;
 *  - cancelled events and a cancelled override removed;
 *  - malformed input refused: no VCALENDAR, HTML, unbalanced END, over-cap,
 *    nothing parseable;
 *  - calendar text sanitised: no attendee names or addresses, organiser CN
 *    only, tags and bidi controls removed;
 *  - URL checks and the fetcher: https only, webcal rewritten, refusals,
 *    loopback http only with the option, every redirect re-checked, a 304,
 *    the size cap, the time limit, and no error ever naming the address.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandIcs, ICS_MAX_CHARS, parseIcs, type IcsComponent } from "./ics.js";
import { checkIcsUrl, fetchIcs } from "./ics-fetch.js";
import { localDate } from "../zone.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__");
const fixture = (name: string): string => fs.readFileSync(path.join(dir, name), "utf8");
const T = (iso: string): number => Date.parse(iso);

function parsed(name: string, tz = "UTC"): { components: IcsComponent[]; warnings: string[] } {
  const r = parseIcs(fixture(name), { tz });
  if ("error" in r) throw new Error(r.error);
  return r;
}
function expand(name: string, from: string, to: string, tz = "UTC") {
  const p = parsed(name, tz);
  return expandIcs(p.components, { sourceId: "test-src", layer: "personal", from: T(from), to: T(to), tz });
}

describe("all-day events", () => {
  it("keeps DTEND exclusive and the local date in a western and an eastern zone", () => {
    for (const tz of ["America/New_York", "Asia/Tokyo"]) {
      const { events } = expand("allday.ics", "2027-03-01T00:00:00Z", "2027-04-01T00:00:00Z", tz);
      expect(events.map((e) => [e.title, e.date, e.endDate])).toEqual([
        ["Sample public holiday", "2027-03-15", "2027-03-16"],
        ["Team offsite, three days", "2027-03-20", "2027-03-23"],
        ["One day with no end", "2027-03-25", "2027-03-26"],
      ]);
      for (const e of events) {
        expect(e.allDay).toBe(true);
        expect(localDate(e.start, tz), tz).toBe(e.date);
        expect(localDate(e.end, tz), tz).toBe(e.endDate);
      }
    }
  });
  it("unescapes text (commas, newlines)", () => {
    const { events } = expand("allday.ics", "2027-03-01T00:00:00Z", "2027-04-01T00:00:00Z");
    expect(events[1]!.body).toBe("Line one\nLine two, with a comma");
  });
});

describe("timed events and zones", () => {
  it("a weekly TZID meeting stays at 09:00 New York across the DST change", () => {
    const { events } = expand("tzid.ics", "2027-03-01T00:00:00Z", "2027-03-31T00:00:00Z");
    const planning = events.filter((e) => e.title === "Morning planning");
    expect(planning.map((e) => new Date(e.start).toISOString())).toEqual(["2027-03-08T14:00:00.000Z", "2027-03-15T13:00:00.000Z", "2027-03-22T13:00:00.000Z"]);
    expect(planning.every((e) => e.end - e.start === 30 * 60_000)).toBe(true);
    // Each occurrence has its own stable id.
    expect(new Set(planning.map((e) => e.id)).size).toBe(3);
    expect(planning[0]!.id).toMatch(/^[a-f0-9]{16}$/);
  });
  it("keeps the organiser's CN only, counts attendees, keeps no names or addresses, and keeps a safe URL", () => {
    const p = parsed("tzid.ics");
    const c = p.components.find((x) => x.title === "Morning planning")!;
    expect(c.organizer).toBe("Robin Example");
    expect(c.attendees).toBe(2);
    expect(c.joinUrl).toBe("https://meet.example.com/planning");
    const all = JSON.stringify(p.components);
    for (const s of ["robin@example.com", "alex@example.com", "Alex Example", "Sam Example", "mailto:"]) expect(all).not.toContain(s);
  });
  it("reads DURATION, a fixed-offset VTIMEZONE and floating time; an unknown seasonal zone falls back with a warning", () => {
    const p = parsed("tzid.ics", "UTC");
    expect(p.warnings.some((w) => /unknown time zone/.test(w) && w.includes("Example Seasonal Time") && w.includes("UTC"))).toBe(true);
    const { events } = expandIcs(p.components, { sourceId: "s", layer: "work", from: T("2027-03-25T00:00:00Z"), to: T("2027-07-31T00:00:00Z"), tz: "UTC" });
    const at = (title: string) => events.find((e) => e.title === title)!;
    expect(new Date(at("Summer review").start).toISOString()).toBe("2027-07-01T08:00:00.000Z");
    expect(at("Summer review").end - at("Summer review").start).toBe(90 * 60_000);
    expect(new Date(at("Fixed offset call").start).toISOString()).toBe("2027-04-01T04:30:00.000Z");
    expect(new Date(at("Unknown zone call").start).toISOString()).toBe("2027-04-02T10:00:00.000Z");
    expect(new Date(at("Floating lunch").start).toISOString()).toBe("2027-04-03T12:00:00.000Z");
  });
  it("floating time is read in the configured zone", () => {
    const p = parsed("tzid.ics", "Europe/London");
    const { events } = expandIcs(p.components, { sourceId: "s", layer: "work", from: T("2027-04-03T00:00:00Z"), to: T("2027-04-04T00:00:00Z"), tz: "Europe/London" });
    expect(new Date(events.find((e) => e.title === "Floating lunch")!.start).toISOString()).toBe("2027-04-03T11:00:00.000Z");
  });
});

describe("recurrence", () => {
  const all = () => expand("recurring.ics", "2027-01-01T00:00:00Z", "2028-01-01T00:00:00Z");
  it("weekly BYDAY with EXDATE removed, the override replacing its occurrence, COUNT stopping it", () => {
    const sync = all().events.filter((e) => e.title.startsWith("Weekly sync"));
    expect(sync.map((e) => [new Date(e.start).toISOString(), e.title])).toEqual([
      ["2027-03-01T10:00:00.000Z", "Weekly sync"],
      ["2027-03-03T10:00:00.000Z", "Weekly sync"],
      ["2027-03-10T14:00:00.000Z", "Weekly sync (moved)"],
      ["2027-03-15T10:00:00.000Z", "Weekly sync"],
      ["2027-03-17T10:00:00.000Z", "Weekly sync"],
    ]);
    // The VALARM's SUMMARY is not the event's.
    expect(all().events.some((e) => e.title.includes("Alarm"))).toBe(false);
  });
  it("an override keeps the id of the occurrence it replaces (so a sync reports it as changed)", () => {
    const p = parsed("recurring.ics");
    const master = p.components.find((c) => c.uid === "weekly-sync@example.com" && !c.recurrenceId)!;
    const noOverride = expandIcs([master], { sourceId: "test-src", layer: "personal", from: T("2027-03-10T00:00:00Z"), to: T("2027-03-11T00:00:00Z"), tz: "UTC" }).events;
    const withOverride = expand("recurring.ics", "2027-03-10T00:00:00Z", "2027-03-11T00:00:00Z").events;
    expect(noOverride).toHaveLength(1);
    expect(withOverride).toHaveLength(1);
    expect(withOverride[0]!.id).toBe(noOverride[0]!.id);
    expect(withOverride[0]!.start).not.toBe(noOverride[0]!.start);
  });
  it("UNTIL stops a daily series (inclusive)", () => {
    const daily = all().events.filter((e) => e.title === "Daily check");
    expect(daily.map((e) => new Date(e.start).toISOString())).toEqual(["2027-04-01T08:00:00.000Z", "2027-04-02T08:00:00.000Z", "2027-04-03T08:00:00.000Z"]);
  });
  it("monthly BYDAY=-1FR picks the last Friday, on the New York wall clock", () => {
    const m = all().events.filter((e) => e.title === "Month-end review");
    expect(m.map((e) => new Date(e.start).toISOString())).toEqual(["2027-01-29T20:00:00.000Z", "2027-02-26T20:00:00.000Z", "2027-03-26T19:00:00.000Z"]);
  });
  it("a yearly all-day series started years ago shows this year's day only, inside the window", () => {
    const y = all().events.filter((e) => e.title === "Yearly sample day");
    expect(y.map((e) => e.date)).toEqual(["2027-06-14"]);
  });
  it("only occurrences inside the window are returned", () => {
    const { events } = expand("recurring.ics", "2027-03-02T00:00:00Z", "2027-03-16T00:00:00Z");
    expect(events.filter((e) => e.title.startsWith("Weekly sync")).map((e) => new Date(e.start).toISOString().slice(0, 10))).toEqual(["2027-03-03", "2027-03-10", "2027-03-15"]);
  });
  it("an unsupported rule part keeps the first occurrence only, with a warning", () => {
    const p = parsed("recurring.ics");
    expect(p.warnings.some((w) => /first occurrence only/.test(w))).toBe(true);
    const u = all().events.filter((e) => e.title === "Unsupported rule");
    expect(u.map((e) => new Date(e.start).toISOString())).toEqual(["2027-01-05T09:00:00.000Z"]);
  });
  it("caps a series at 1000 occurrences", () => {
    const text = ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "UID:many@example.com", "DTSTART:20270101T090000Z", "DTEND:20270101T091000Z", "RRULE:FREQ=DAILY", "SUMMARY:Every day", "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const p = parseIcs(text, { tz: "UTC" });
    if ("error" in p) throw new Error(p.error);
    const r = expandIcs(p.components, { sourceId: "s", layer: "work", from: T("2027-01-01T00:00:00Z"), to: T("2031-01-01T00:00:00Z"), tz: "UTC" });
    expect(r.events).toHaveLength(1000);
    expect(r.warnings.some((w) => /more than 1000/.test(w))).toBe(true);
  });
});

describe("cancelled events", () => {
  it("removes a cancelled event and a cancelled override; keeps the rest", () => {
    const { events } = expand("cancelled.ics", "2027-05-01T00:00:00Z", "2027-06-01T00:00:00Z");
    expect(events.map((e) => [e.title, new Date(e.start).toISOString()])).toEqual([
      ["Stand-up", "2027-05-11T09:00:00.000Z"],
      ["Still on", "2027-05-11T13:00:00.000Z"],
      ["Stand-up", "2027-05-13T09:00:00.000Z"],
    ]);
  });
  it("cleans free text and keeps a meeting link found in it only on a known meeting host", () => {
    const { events } = expand("cancelled.ics", "2027-05-01T00:00:00Z", "2027-06-01T00:00:00Z");
    const kept = events.find((e) => e.title === "Still on")!;
    expect(kept.body).not.toMatch(/<b>|<\/b>/);
    expect(kept.joinUrl).toBe("https://teams.microsoft.com/l/meetup-join/sample");
  });
});

describe("malformed input is refused", () => {
  it("no VCALENDAR, an HTML page, an unbalanced END, over the size cap, nothing readable", () => {
    expect(parseIcs(fixture("malformed-novcal.ics"), { tz: "UTC" })).toEqual({ error: expect.stringMatching(/VCALENDAR/) });
    expect(parseIcs(fixture("html.ics"), { tz: "UTC" })).toEqual({ error: expect.stringMatching(/web page/) });
    expect(parseIcs(fixture("malformed-unbalanced.ics"), { tz: "UTC" })).toEqual({ error: expect.stringMatching(/malformed/) });
    expect(parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:open\r\n", { tz: "UTC" })).toEqual({ error: expect.stringMatching(/malformed/) });
    expect(parseIcs(`BEGIN:VCALENDAR\n${"X".repeat(ICS_MAX_CHARS)}\nEND:VCALENDAR\n`, { tz: "UTC" })).toEqual({ error: expect.stringMatching(/larger than/) });
    expect(parseIcs("BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:no start\nEND:VEVENT\nEND:VCALENDAR\n", { tz: "UTC" })).toEqual({ error: expect.stringMatching(/nothing in the feed/) });
    expect(parseIcs("", { tz: "UTC" })).toEqual({ error: expect.stringMatching(/empty/) });
  });
  it("strips bidi and control characters from text", () => {
    const text = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:x@example.com\nDTSTART:20270101T090000Z\nSUMMARY:Pay \u202Eredaolnwod\u202C now\u0007\nLOCATION:Room\u200B 4\nEND:VEVENT\nEND:VCALENDAR\n";
    const p = parseIcs(text, { tz: "UTC" });
    if ("error" in p) throw new Error(p.error);
    expect(p.components[0]!.title).toBe("Pay redaolnwod now");
    expect(p.components[0]!.location).toBe("Room 4");
  });
});

describe("checkIcsUrl (D12)", () => {
  it("accepts https, rewrites webcal, and gives the host", () => {
    expect(checkIcsUrl("https://calendar.example.com/ical/abc/basic.ics")).toEqual({ url: "https://calendar.example.com/ical/abc/basic.ics", host: "calendar.example.com" });
    expect(checkIcsUrl("webcal://calendar.example.com/feed.ics")).toEqual({ url: "https://calendar.example.com/feed.ics", host: "calendar.example.com" });
    expect(checkIcsUrl("webcals://calendar.example.com/feed.ics")).toMatchObject({ host: "calendar.example.com" });
  });
  it("refuses http, IP literals, localhost, local names, credentials, junk and very long addresses, never echoing the address", () => {
    const token = "tok3n5ecret";
    for (const bad of [
      `http://calendar.example.com/${token}.ics`,
      `https://10.0.0.1/${token}.ics`,
      `https://[::1]/${token}.ics`,
      `https://localhost/${token}.ics`,
      `https://cal.localhost/${token}.ics`,
      `https://printer.local/${token}.ics`,
      `https://svc.internal/${token}.ics`,
      `https://user:pw@calendar.example.com/${token}.ics`,
      `https://intranet/${token}.ics`,
      `ftp://calendar.example.com/${token}.ics`,
      `https://calendar.example.com/${token} x.ics`,
      `https://calendar.example.com/${"a".repeat(2100)}${token}`,
      `http://127.0.0.1:8080/${token}.ics`,
    ]) {
      const r = checkIcsUrl(bad);
      expect("error" in r, bad.slice(0, 60)).toBe(true);
      expect(JSON.stringify(r)).not.toContain(token);
    }
  });
  it("allows plain http only to 127.0.0.1 and only with the option", () => {
    expect(checkIcsUrl("http://127.0.0.1:8080/feed.ics", { allowLoopbackHttp: true })).toEqual({ url: "http://127.0.0.1:8080/feed.ics", host: "127.0.0.1" });
    expect("error" in checkIcsUrl("http://localhost:8080/feed.ics", { allowLoopbackHttp: true })).toBe(true);
    expect("error" in checkIcsUrl("http://10.0.0.1/feed.ics", { allowLoopbackHttp: true })).toBe(true);
  });
});

describe("fetchIcs", () => {
  const ICS = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n";
  type Call = { url: string; init: RequestInit };
  function fake(handler: (url: string, n: number) => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Call[] } {
    const calls: Call[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      return handler(url, calls.length);
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it("fetches with manual redirects and returns the text, ETag and Last-Modified", async () => {
    const f = fake(() => new Response(ICS, { status: 200, headers: { etag: '"v1"', "last-modified": "Mon, 01 Mar 2027 10:00:00 GMT" } }));
    const r = await fetchIcs("https://calendar.example.com/a.ics", { fetchImpl: f.fetchImpl });
    expect(r).toEqual({ status: 200, text: ICS, etag: '"v1"', lastModified: "Mon, 01 Mar 2027 10:00:00 GMT" });
    expect(f.calls[0]!.init.redirect).toBe("manual");
  });
  it("sends a conditional GET and passes a 304 through", async () => {
    const f = fake(() => new Response(null, { status: 304 }));
    const r = await fetchIcs("https://calendar.example.com/a.ics", { fetchImpl: f.fetchImpl, etag: '"v1"', lastModified: "Mon, 01 Mar 2027 10:00:00 GMT" });
    expect(r).toEqual({ status: 304 });
    const h = f.calls[0]!.init.headers as Record<string, string>;
    expect(h["if-none-match"]).toBe('"v1"');
    expect(h["if-modified-since"]).toBe("Mon, 01 Mar 2027 10:00:00 GMT");
  });
  it("follows an allowed redirect and re-checks every target", async () => {
    const ok = fake((url) => (url.includes("first") ? new Response(null, { status: 302, headers: { location: "https://cdn.example.net/feed.ics" } }) : new Response(ICS, { status: 200 })));
    expect(await fetchIcs("https://calendar.example.com/first.ics", { fetchImpl: ok.fetchImpl })).toMatchObject({ status: 200 });
    expect(ok.calls.map((c) => c.url)).toEqual(["https://calendar.example.com/first.ics", "https://cdn.example.net/feed.ics"]);

    for (const target of ["http://calendar.example.com/x.ics", "https://10.0.0.2/x.ics", "https://localhost/x.ics", "http://127.0.0.1/x.ics"]) {
      const bad = fake(() => new Response(null, { status: 301, headers: { location: target } }));
      const r = await fetchIcs("https://calendar.example.com/first.ics", { fetchImpl: bad.fetchImpl });
      expect(r, target).toEqual({ error: expect.stringMatching(/refused/) });
      expect(bad.calls, target).toHaveLength(1);
    }
    const loop = fake((_u, n) => new Response(null, { status: 302, headers: { location: `https://calendar.example.com/hop${n}.ics` } }));
    expect(await fetchIcs("https://calendar.example.com/first.ics", { fetchImpl: loop.fetchImpl })).toEqual({ error: expect.stringMatching(/more than 3/) });
    expect(loop.calls).toHaveLength(4);
  });
  it("caps the body at 5 MiB (declared or streamed)", async () => {
    const declared = fake(() => new Response("x", { status: 200, headers: { "content-length": String(6 * 1024 * 1024) } }));
    expect(await fetchIcs("https://calendar.example.com/a.ics", { fetchImpl: declared.fetchImpl })).toEqual({ error: expect.stringMatching(/larger than 5 MiB/) });
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    const streamed = fake(
      () =>
        new Response(
          new ReadableStream({
            pull(c) {
              c.enqueue(chunk);
            },
          }),
          { status: 200 },
        ),
    );
    expect(await fetchIcs("https://calendar.example.com/a.ics", { fetchImpl: streamed.fetchImpl })).toEqual({ error: expect.stringMatching(/larger than 5 MiB/) });
  });
  it("times out, and no error names the address", async () => {
    const token = "s3cretpath";
    const slow = (async (_u: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))))) as typeof fetch;
    const r = await fetchIcs(`https://calendar.example.com/${token}.ics`, { fetchImpl: slow, timeoutMs: 50 });
    expect(r).toEqual({ error: expect.stringMatching(/did not answer/) });
    expect(JSON.stringify(r)).not.toContain(token);
    const failing = fake(() => {
      throw Object.assign(new TypeError(`fetch failed for https://calendar.example.com/${token}.ics`), { cause: { code: "ENOTFOUND" } });
    });
    const r2 = await fetchIcs(`https://calendar.example.com/${token}.ics`, { fetchImpl: failing.fetchImpl });
    expect(r2).toEqual({ error: "could not reach the calendar host calendar.example.com (ENOTFOUND)" });
    const denied = fake(() => new Response("no", { status: 404 }));
    const r3 = await fetchIcs(`https://calendar.example.com/${token}.ics`, { fetchImpl: denied.fetchImpl });
    expect(r3).toEqual({ error: expect.stringMatching(/HTTP 404/) });
    expect(JSON.stringify(r3)).not.toContain(token);
  });
});
