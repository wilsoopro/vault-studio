/**
 * web/src/lib/capture.test.ts — the CI Engine helpers added for the recorder
 * feed fixes: a large capture export is split so every piece fits the
 * server's 8 MB body limit and imports like the whole file, and an install's
 * two timestamps read as words ("never connected" is not "working").
 */
import { describe, expect, it } from "vitest";
import { installState, splitCaptureImport, sumImportResults } from "./capture";

const row = (i: number) => ({ ts: 1_800_000_000_000 + i, tool_id: "queue-tool", page_type: "team7/backlog", action_type: "pageview", control_id: null, dwell_ms: null, session_id: "s_x", user_hash: "u_1" });

describe("splitCaptureImport", () => {
  it("keeps a small file as it is", () => {
    const doc = { schema_version: 1, kind: "ci_events", events: [row(1), row(2)] };
    expect(splitCaptureImport(doc)).toEqual([doc]);
  });

  it("cuts a large file into pieces under the limit, each with the same envelope, losing and repeating nothing", () => {
    const events = Array.from({ length: 5000 }, (_, i) => row(i));
    const doc = { schema_version: 1, kind: "ci_events", siteCode: "NORTH", events };
    const limit = 100_000;
    const pieces = splitCaptureImport(doc, limit) as { schema_version: number; kind: string; siteCode: string; events: unknown[] }[];
    expect(pieces.length).toBeGreaterThan(1);
    for (const p of pieces) {
      expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(limit);
      expect(p).toMatchObject({ schema_version: 1, kind: "ci_events", siteCode: "NORTH" });
    }
    expect(pieces.flatMap((p) => p.events)).toEqual(events);
  });

  it("leaves anything that is not an export to the server to judge", () => {
    expect(splitCaptureImport("nope")).toEqual(["nope"]);
    expect(splitCaptureImport({ events: "x" })).toEqual([{ events: "x" }]);
    expect(splitCaptureImport([1, 2])).toEqual([[1, 2]]);
  });

  it("adds up the results of the pieces", () => {
    expect(sumImportResults([{ accepted: 2, dropped: { duplicate: 1, stale: 0 } }, { accepted: 3, dropped: { duplicate: 4, invalid: 1 } }])).toEqual({ accepted: 5, dropped: { duplicate: 5, stale: 0, invalid: 1 } });
  });
});

describe("installState", () => {
  const now = 1_800_000_000_000;
  it("never connected, connected without events, working and gone quiet", () => {
    expect(installState({ lastUsedAt: null, lastEventAt: null }, now).tone).toBe("idle");
    expect(installState({ lastUsedAt: now - 1000, lastEventAt: null }, now)).toMatchObject({ tone: "warn", text: expect.stringMatching(/has not sent/) });
    expect(installState({ lastUsedAt: now, lastEventAt: now - 60_000 }, now)).toMatchObject({ tone: "ok", text: expect.stringMatching(/^last sent /) });
    expect(installState({ lastUsedAt: now, lastEventAt: now - 3 * 86_400_000 }, now)).toMatchObject({ tone: "warn", text: expect.stringMatching(/nothing since$/) });
  });
});
