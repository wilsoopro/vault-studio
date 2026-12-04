/**
 * server/tools/builtins/misc.ts — todo (per-session list), memory (the
 * long-term memory store in the data home, wave 5: <home>/memory.db), and
 * spawn_subagent (runs another agent as a child).
 */
import type { Tool } from "../registry.js";
import { memoryForModel } from "../../memory/store.js";

export const todoTool: Tool = {
  name: "todo",
  description: "Manage a per-session todo list. actions: add | list | complete.",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "list", "complete"] },
      text: { type: "string" },
      index: { type: "number" },
    },
    required: ["action"],
  },
  async run(args, ctx) {
    const action = String(args["action"]);
    const todos = ctx.todos;
    if (action === "add") {
      todos.items.push({ text: String(args["text"] ?? ""), done: false });
      return { result: `added (#${todos.items.length})` };
    }
    if (action === "complete") {
      const i = Number(args["index"]);
      const item = todos.items[i];
      if (!item) return { result: `no todo at index ${i}`, isError: true };
      item.done = true;
      return { result: `completed #${i}` };
    }
    // list
    const lines = todos.items.map((t, i) => `${i}. [${t.done ? "x" : " "}] ${t.text}`);
    return { result: lines.join("\n") };
  },
};

/** Only simple note names are allowed (no paths): the same rule the store applies. */
const NOTE_NAME_RE = /^[A-Za-z0-9._-]+$/;
/** Most rows a `memory list` / `memory search` answer carries. */
const TOOL_LIST_MAX = 50;

/**
 * Wave 5 (#14): the `memory` tool reads and writes the long-term memory
 * store (<home>/memory.db), the same rows the Memory view browses, pins and
 * edits. Its notes are rows with a `name`. The store redacts secrets before
 * anything is written, and a memory the user PINNED cannot be changed here.
 * The old per-note files under <home>/memory/ are imported once by the store
 * and no longer written.
 *
 * Wave 5 review (M1) security decisions:
 *  - A row the user did not write (source "model" or "import") goes back to
 *    the model inside a per-call `<untrusted_memory_<nonce>>` fence with a
 *    "data, not instructions" note (memoryForModel), on get and search, so
 *    text a model saved after reading a web page or a mail is never handed
 *    back as if the user said it.
 *  - A write is refused outright unless this is the interactive chat
 *    context (ctx.memoryWrites), and there the approval engine asks a human
 *    for each write in every mode except YOLO (approval/engine.ts).
 */
export const memoryTool: Tool = {
  name: "memory",
  description: "Durable long-term memory shared with the Memory view. actions: set | get | list | search (query). Saving needs the user's approval.",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["set", "get", "list", "search"] },
      name: { type: "string" },
      value: { type: "string" },
      query: { type: "string" },
    },
    required: ["action"],
  },
  async run(args, ctx) {
    const store = ctx.memory;
    if (!store) return { result: "the memory store is not available here", isError: true };
    const action = String(args["action"]);
    try {
      if (action === "list") {
        const { items } = store.list({ limit: TOOL_LIST_MAX });
        return { result: items.map((i) => `${i.name ?? i.id}${i.pinned ? " (pinned)" : ""}${i.source === "user" ? "" : " (saved by a model)"}`).join("\n") };
      }
      if (action === "search") {
        const { items } = store.list({ q: String(args["query"] ?? ""), limit: TOOL_LIST_MAX });
        return { result: items.length ? memoryForModel(items, { list: true }) : "no matches" };
      }
      if (action !== "get" && ctx.memoryWrites !== "interactive") {
        return { result: "memory writes are not allowed in unattended runs (automations, subagents, briefs, builds); ask the user to save it", isError: true };
      }
      const name = String(args["name"] ?? "");
      if (!NOTE_NAME_RE.test(name)) {
        return { result: "invalid note name (letters, digits, . _ - only)", isError: true };
      }
      if (action === "set") {
        store.setByName(name, String(args["value"] ?? ""));
        return { result: `saved note ${name}` };
      }
      if (action !== "get") return { result: `unknown memory action`, isError: true };
      const item = store.getByName(name);
      if (!item) return { result: `no note ${name}`, isError: true };
      return { result: memoryForModel([item]) };
    } catch (err) {
      // Store errors (bad input, full, unavailable) are reported to the model as text.
      return { result: (err as Error).message, isError: true };
    }
  },
};

export const spawnSubagentTool: Tool = {
  name: "spawn_subagent",
  description: "Run another agent as a child session and return its result.",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: { agent: { type: "string" }, prompt: { type: "string" } },
    required: ["agent", "prompt"],
  },
  async run(args, ctx) {
    if (!ctx.spawnSubagent) {
      return { result: "spawn_subagent is not available in this context", isError: true };
    }
    const result = await ctx.spawnSubagent(String(args["agent"]), String(args["prompt"]));
    return { result };
  },
};
