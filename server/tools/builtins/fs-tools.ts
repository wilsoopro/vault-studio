/**
 * server/tools/builtins/fs-tools.ts — filesystem tools, all confined to the
 * sandbox. Every path argument goes through ctx.sandbox.confine() before any
 * fs call, so a symlink escape or a path outside the workspace roots is
 * rejected before it can touch disk.
 */
import fs from "node:fs";
import path from "node:path";
import type { Tool } from "../registry.js";
import { unifiedDiff } from "../diff.js";

/** Cap how much a single read/write returns to the model to bound context. */
const MAX_FILE_BYTES = 512 * 1024;

export const readFileTool: Tool = {
  name: "read_file",
  description: "Read a UTF-8 text file within a workspace root.",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
  async run(args, ctx) {
    const real = ctx.sandbox.confine(String(args["path"]));
    const stat = fs.statSync(real);
    if (stat.size > MAX_FILE_BYTES) {
      return { result: `file too large (${stat.size} bytes; cap ${MAX_FILE_BYTES})`, isError: true };
    }
    return { result: fs.readFileSync(real, "utf8") };
  },
};

export const writeFileTool: Tool = {
  name: "write_file",
  description: "Create or overwrite a text file within a workspace root.",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  async run(args, ctx) {
    // Review round 2: a write may not touch a protected data-home file.
    const real = ctx.sandbox.confineWrite(String(args["path"]));
    const content = String(args["content"] ?? "");
    const before = fs.existsSync(real) ? fs.readFileSync(real, "utf8") : "";
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, content, "utf8");
    const label = path.basename(real);
    return {
      result: `wrote ${content.length} bytes to ${label}`,
      diff: { path: real, unified: unifiedDiff(before, content, label) },
    };
  },
};

export const editFileTool: Tool = {
  name: "edit_file",
  description: "Replace an exact substring in a file (str_replace).",
  readOnly: false,
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string" },
      old_str: { type: "string" },
      new_str: { type: "string" },
      replace_all: { type: "boolean" },
    },
    required: ["path", "old_str", "new_str"],
  },
  async run(args, ctx) {
    // Review round 2: an edit may not touch a protected data-home file.
    const real = ctx.sandbox.confineWrite(String(args["path"]));
    const oldStr = String(args["old_str"] ?? "");
    const newStr = String(args["new_str"] ?? "");
    const replaceAll = Boolean(args["replace_all"]);
    const before = fs.readFileSync(real, "utf8");

    const occurrences = oldStr === "" ? 0 : before.split(oldStr).length - 1;
    if (occurrences === 0) {
      return { result: "old_str not found", isError: true };
    }
    if (occurrences > 1 && !replaceAll) {
      return {
        result: `old_str is ambiguous (${occurrences} matches); pass replace_all or add context`,
        isError: true,
      };
    }
    const after = replaceAll ? before.split(oldStr).join(newStr) : before.replace(oldStr, newStr);
    fs.writeFileSync(real, after, "utf8");
    const label = path.basename(real);
    return {
      result: `edited ${label} (${occurrences} replacement${occurrences === 1 ? "" : "s"})`,
      diff: { path: real, unified: unifiedDiff(before, after, label) },
    };
  },
};

export const listDirTool: Tool = {
  name: "list_dir",
  description: "List entries of a directory within a workspace root.",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: { path: { type: "string" } },
    required: ["path"],
  },
  async run(args, ctx) {
    const real = ctx.sandbox.confine(String(args["path"] ?? "."));
    // S5: credential folders and home dot entries are never listed (Sandbox.isDenied).
    const entries = fs.readdirSync(real, { withFileTypes: true }).filter((e) => !ctx.sandbox.isDenied(path.join(real, e.name)));
    const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
    return { result: lines.join("\n") };
  },
};

/** Translate a simple glob (`*`, `**`, `?`) to an anchored RegExp. */
function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++; // consume the slash after **
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if (".+^${}()|[]\\".includes(c)) {
      re += `\\${c}`;
    } else {
      re += c;
    }
  }
  return new RegExp(`^${re}$`);
}

/**
 * Recursively collect files under a real dir, returning paths relative to it.
 * S5: an entry `skip` refuses (Sandbox.isDenied: a credential folder or a home
 * dot entry) is neither descended into nor returned.
 */
function walkFiles(root: string, skip: (p: string) => boolean, cap = 5000): string[] {
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length > 0 && out.length < cap) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === ".git") continue;
        if (skip(full)) continue;
        stack.push(full);
      } else if (e.isFile()) {
        if (skip(full)) continue;
        out.push(path.relative(root, full));
      }
    }
  }
  return out;
}

export const globTool: Tool = {
  name: "glob",
  description: "Find files matching a glob pattern under a workspace root.",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: { pattern: { type: "string" }, path: { type: "string" } },
    required: ["pattern"],
  },
  async run(args, ctx) {
    const base = ctx.sandbox.confine(String(args["path"] ?? "."));
    const re = globToRegExp(String(args["pattern"] ?? "*"));
    const matches = walkFiles(base, (p) => ctx.sandbox.isDenied(p)).filter((rel) => re.test(rel) || re.test(path.basename(rel)));
    matches.sort();
    return { result: matches.join("\n") };
  },
};

export const grepTool: Tool = {
  name: "grep",
  description: "Search file contents for a regex under a workspace root.",
  readOnly: true,
  inputSchema: {
    type: "object",
    properties: { pattern: { type: "string" }, path: { type: "string" } },
    required: ["pattern"],
  },
  async run(args, ctx) {
    const base = ctx.sandbox.confine(String(args["path"] ?? "."));
    let re: RegExp;
    try {
      re = new RegExp(String(args["pattern"]));
    } catch (err) {
      return { result: `invalid regex: ${(err as Error).message}`, isError: true };
    }
    const stat = fs.statSync(base);
    const files = stat.isDirectory() ? walkFiles(base, (p) => ctx.sandbox.isDenied(p)).map((rel) => path.join(base, rel)) : [base];
    const hits: string[] = [];
    for (const file of files) {
      if (hits.length >= 1000) break;
      let content: string;
      try {
        content = fs.readFileSync(file, "utf8");
      } catch {
        continue; // skip binaries / unreadable
      }
      const rel = path.relative(base, file) || path.basename(file);
      const lines = content.split("\n");
      for (let n = 0; n < lines.length; n++) {
        if (re.test(lines[n]!)) hits.push(`${rel}:${n + 1}:${lines[n]}`);
      }
    }
    return { result: hits.join("\n") };
  },
};
