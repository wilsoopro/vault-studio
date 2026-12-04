/**
 * server/observations/capture.test.ts — observation capture INSIDE the agent
 * loop (server/chat-run.ts), not from a shell hook.
 *
 *  - the AT: an observation is persisted after a tool round (the observe hook
 *    fires once per tool_result and the row lands on disk);
 *  - the outcome is classified ok | err | denied from the round;
 *  - the AT: a secret in a tool argument never lands on disk through the full
 *    capture path;
 *  - a throwing observe hook never breaks the chat turn (capture is
 *    best-effort), and the transcript is still persisted.
 *
 * Probe secrets are assembled from parts so this source carries no forbidden
 * literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SseEvent } from "../../shared/types.js";
import { consumeChatRun } from "../chat-run.js";
import { SessionStore } from "../session/store.js";
import { ObservationStore, detectCorrectionSignal } from "./store.js";

const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let dir: string;
let sessions: SessionStore;
let obsFile: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-capture-"));
  sessions = new SessionStore(path.join(dir, "sessions"));
  sessions.create({ id: "s1" });
  obsFile = path.join(dir, "observations.jsonl");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A canned event stream: one assistant turn with one approved tool round. */
async function* okRound(args: Record<string, unknown> = { path: "a.txt" }): AsyncIterable<SseEvent> {
  yield { type: "text", delta: "working" };
  yield { type: "tool_call", id: "c1", name: "read_file", args };
  yield { type: "approval_resolved", id: "c1", decision: { id: "c1", decision: "approve", auto: true } };
  yield { type: "tool_result", id: "c1", result: "file contents", isError: false };
  yield { type: "done" };
}

async function* deniedRound(): AsyncIterable<SseEvent> {
  yield { type: "tool_call", id: "c2", name: "shell", args: { cmd: "rm -rf /" } };
  yield { type: "approval_resolved", id: "c2", decision: { id: "c2", decision: "deny", auto: true, reason: "denylist" } };
  yield { type: "tool_result", id: "c2", result: "blocked: denylist", isError: true };
  yield { type: "done" };
}

async function* errorRound(): AsyncIterable<SseEvent> {
  yield { type: "tool_call", id: "c3", name: "write_file", args: { path: "b.txt" } };
  yield { type: "approval_resolved", id: "c3", decision: { id: "c3", decision: "approve", auto: true } };
  yield { type: "tool_result", id: "c3", result: "tool error: disk full", isError: true };
  yield { type: "done" };
}

describe("observation capture in consumeChatRun", () => {
  it("AT: persists an observation after a tool round", async () => {
    const store = new ObservationStore(obsFile);
    const summary = await consumeChatRun({
      session: "s1",
      sessions,
      broadcast: () => undefined,
      events: okRound(),
      observe: (round) => store.record(round),
    });
    expect(summary.status).toBe("ok");

    // On disk, read back by a fresh store.
    const list = new ObservationStore(obsFile).list();
    expect(list).toHaveLength(1);
    expect(list[0]!.tool).toBe("read_file");
    expect(list[0]!.outcome).toBe("ok");
    expect(list[0]!.session).toBe("s1");
  });

  it("classifies a denied round as denied and an errored round as err", async () => {
    const store = new ObservationStore(obsFile);
    await consumeChatRun({ session: "s1", sessions, broadcast: () => undefined, events: deniedRound(), observe: (r) => store.record(r) });
    await consumeChatRun({ session: "s1", sessions, broadcast: () => undefined, events: errorRound(), observe: (r) => store.record(r) });
    const list = store.list();
    expect(list.find((o) => o.tool === "shell")!.outcome).toBe("denied");
    expect(list.find((o) => o.tool === "write_file")!.outcome).toBe("err");
  });

  it("AT: a secret in a tool arg never lands on disk through capture", async () => {
    const store = new ObservationStore(obsFile);
    await consumeChatRun({
      session: "s1",
      sessions,
      broadcast: () => undefined,
      events: okRound({ key: AWS_KEY, note: "deploy" }),
      observe: (round) => store.record({ ...round, correction: detectCorrectionSignal("no, don't") }),
    });
    const raw = fs.readFileSync(obsFile, "utf8");
    expect(raw).not.toContain(AWS_KEY);
    expect(store.list()[0]!.correction).toBe(true);
  });

  it("a throwing observe hook never breaks the chat turn", async () => {
    const summary = await consumeChatRun({
      session: "s1",
      sessions,
      broadcast: () => undefined,
      events: okRound(),
      observe: () => {
        throw new Error("capture blew up");
      },
    });
    // The run still completes cleanly and the transcript persisted.
    expect(summary.status).toBe("ok");
    const turns = sessions.load("s1").turns;
    expect(turns.some((t) => t.message.role === "tool")).toBe(true);
  });
});
