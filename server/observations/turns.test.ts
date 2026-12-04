/**
 * server/observations/turns.test.ts — VS-M5: which turn a user message starts,
 * and what the PREVIOUS assistant turn did (the turn a correction is about).
 *
 * The transcript is the durable source: the tool turns between two user
 * messages are that turn's tool rounds, and an assistant turn's
 * `lessonsApplied` are the lessons injected for it. Pure, no I/O.
 */
import { describe, it, expect } from "vitest";
import type { SessionTurn, SessionMessage } from "../../shared/types.js";
import { summarizeTurns } from "./turns.js";

let ts = 0;
const t = (message: SessionMessage): SessionTurn => ({ ts: ++ts, message });
const user = (content: string) => t({ role: "user", content });
const assistant = (content: string, extra: Partial<SessionMessage> = {}) => t({ role: "assistant", content, ...extra });
const tool = (toolName: string) => t({ role: "tool", content: "r", toolCallId: "c", toolName });

describe("summarizeTurns", () => {
  it("the first user message is turn 1 and has no previous turn", () => {
    expect(summarizeTurns([user("hi")])).toEqual({ turn: 1 });
  });

  it("an empty transcript is turn 0 with no previous turn", () => {
    expect(summarizeTurns([])).toEqual({ turn: 0 });
  });

  it("names the previous turn's tools and lessons, not the current turn's", () => {
    const turns = [
      user("CALL:shell:{}"),
      assistant("", { toolCalls: [{ id: "c", name: "shell", args: {} }], lessonsApplied: ["L1"] }),
      tool("shell"),
      assistant("done", { lessonsApplied: ["L1", "L2"] }),
      user("no, don't do that"),
    ];
    expect(summarizeTurns(turns)).toEqual({ turn: 2, previous: { turn: 1, tools: ["shell"], lessonIds: ["L1", "L2"] } });
  });

  it("a previous turn with no tool and no lessons is still summarised", () => {
    const turns = [user("hello"), assistant("echo: hello"), user("that's wrong")];
    expect(summarizeTurns(turns)).toEqual({ turn: 2, previous: { turn: 1, tools: [], lessonIds: [] } });
  });

  it("only looks at the turn immediately before, de-duplicating tools", () => {
    const turns = [
      user("one"),
      assistant(""),
      tool("web_fetch"),
      user("two"),
      assistant(""),
      tool("read_file"),
      tool("read_file"),
      tool("grep"),
      t({ role: "error", content: "boom" }),
      user("I said the other one"),
    ];
    expect(summarizeTurns(turns)).toEqual({ turn: 3, previous: { turn: 2, tools: ["read_file", "grep"], lessonIds: [] } });
  });

  it("falls back to the assistant's tool-call names for an older tool turn without toolName", () => {
    const turns = [
      user("go"),
      assistant("", { toolCalls: [{ id: "c", name: "shell", args: {} }] }),
      t({ role: "tool", content: "r", toolCallId: "c" }),
      user("stop doing that"),
    ];
    expect(summarizeTurns(turns).previous?.tools).toEqual(["shell"]);
  });
});
