import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Sandbox } from "./sandbox.js";
import { createDefaultRegistry } from "./builtins/index.js";
import type { ToolContext } from "./registry.js";
import { MemoryStore } from "../memory/store.js";

let root: string;
let memoryDir: string;
let ctx: ToolContext;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-tools-"));
  memoryDir = fs.mkdtempSync(path.join(os.tmpdir(), "vs-mem-"));
  ctx = {
    sandbox: new Sandbox([root]),
    memoryDir,
    // Wave 5 (#14): the memory tool's backend is the memory.db store.
    memory: new MemoryStore(path.join(memoryDir, "memory.db"), { secrets: [] }),
    // Wave 5 review (M1): the interactive context may write memory.
    memoryWrites: "interactive",
    todos: { items: [] },
    // Deterministic fake fetch — no network.
    fetchImpl: (async () =>
      new Response("hello body", { status: 200 })) as unknown as typeof fetch,
  };
});
afterEach(() => {
  ctx.memory?.close();
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(memoryDir, { recursive: true, force: true });
});

const reg = createDefaultRegistry();

describe("builtin registry", () => {
  it("registers all expected tools with readOnly flags", () => {
    expect(reg.names().sort()).toEqual(
      [
        "edit_file",
        "glob",
        "grep",
        "list_dir",
        "memory",
        "read_file",
        "shell",
        "spawn_subagent",
        "todo",
        "web_fetch",
        "write_file",
      ].sort(),
    );
    expect(reg.get("read_file")!.readOnly).toBe(true);
    expect(reg.get("write_file")!.readOnly).toBe(false);
  });
});

describe("file tools (sandboxed)", () => {
  it("write_file then read_file round-trips and emits a diff", async () => {
    const w = await reg.get("write_file")!.run({ path: "a/b.txt", content: "line1\nline2" }, ctx);
    expect(w.diff).toBeDefined();
    expect(w.diff!.unified).toContain("+line1");
    const r = await reg.get("read_file")!.run({ path: "a/b.txt" }, ctx);
    expect(r.result).toBe("line1\nline2");
  });

  it("edit_file replaces an exact substring", async () => {
    await reg.get("write_file")!.run({ path: "c.txt", content: "foo bar foo" }, ctx);
    const e = await reg.get("edit_file")!.run(
      { path: "c.txt", old_str: "bar", new_str: "baz" },
      ctx,
    );
    expect(e.isError).toBeFalsy();
    const r = await reg.get("read_file")!.run({ path: "c.txt" }, ctx);
    expect(r.result).toBe("foo baz foo");
  });

  it("edit_file reports ambiguous matches without replace_all", async () => {
    await reg.get("write_file")!.run({ path: "d.txt", content: "x x x" }, ctx);
    const e = await reg.get("edit_file")!.run({ path: "d.txt", old_str: "x", new_str: "y" }, ctx);
    expect(e.isError).toBe(true);
    expect(e.result).toContain("ambiguous");
  });

  it("REJECTS a write outside the workspace root", async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "vs-evil-"));
    await expect(
      reg.get("write_file")!.run({ path: path.join(out, "pwn.txt"), content: "x" }, ctx),
    ).rejects.toThrow(/escapes workspace roots/);
    fs.rmSync(out, { recursive: true, force: true });
  });

  it("REJECTS a write through a symlinked parent to outside the root", async () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "vs-evil2-"));
    fs.symlinkSync(out, path.join(root, "ln"), process.platform === "win32" ? "junction" : "dir");
    await expect(
      reg.get("write_file")!.run({ path: "ln/pwn.txt", content: "x" }, ctx),
    ).rejects.toThrow(/escapes workspace roots/);
    fs.rmSync(out, { recursive: true, force: true });
  });

  it("list_dir and glob find created files", async () => {
    await reg.get("write_file")!.run({ path: "src/one.ts", content: "a" }, ctx);
    await reg.get("write_file")!.run({ path: "src/two.ts", content: "b" }, ctx);
    const g = await reg.get("glob")!.run({ pattern: "*.ts", path: "src" }, ctx);
    expect(g.result.split("\n").sort()).toEqual(["one.ts", "two.ts"]);
  });

  it("grep finds matching lines with line numbers", async () => {
    await reg.get("write_file")!.run({ path: "g.txt", content: "alpha\nbeta\nalpha2" }, ctx);
    const res = await reg.get("grep")!.run({ pattern: "alpha", path: "g.txt" }, ctx);
    expect(res.result).toContain(":1:alpha");
    expect(res.result).toContain(":3:alpha2");
  });
});

describe("web_fetch", () => {
  it("fetches an https url via the injected fetch", async () => {
    const res = await reg.get("web_fetch")!.run({ url: "https://example.test/x" }, ctx);
    expect(res.result).toContain("hello body");
  });

  it("rejects a non-http(s) scheme", async () => {
    const res = await reg.get("web_fetch")!.run({ url: "file:///etc/passwd" }, ctx);
    expect(res.isError).toBe(true);
  });

  it("REFUSES the cloud metadata endpoint, loopback and RFC1918 hosts (SSRF)", async () => {
    for (const url of [
      "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
      "http://127.0.0.1/",
      "http://localhost:8080/admin",
      "http://10.0.0.5/",
      "http://192.168.1.1/",
      "http://[::1]/",
    ]) {
      const res = await reg.get("web_fetch")!.run({ url }, ctx);
      expect(res.isError, url).toBe(true);
      expect(res.result, url).toMatch(/refusing to fetch a private\/loopback\/link-local host/);
    }
  });

  it("REFUSES a redirect that points at a blocked host", async () => {
    let hops = 0;
    const redirectingFetch = (async (u: string) => {
      hops++;
      // First hop is a public host that 302s to the metadata endpoint.
      if (hops === 1) {
        return new Response("", {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }
      return new Response("SECRET", { status: 200 });
    }) as unknown as typeof fetch;
    const res = await reg
      .get("web_fetch")!
      .run({ url: "https://example.test/redir" }, { ...ctx, fetchImpl: redirectingFetch });
    expect(res.isError).toBe(true);
    expect(res.result).toMatch(/private\/loopback\/link-local/);
    expect(res.result).not.toContain("SECRET");
    // The second (metadata) request was never issued.
    expect(hops).toBe(1);
  });

  it("allows a private host only with the explicit allowPrivateFetch opt-in", async () => {
    const res = await reg
      .get("web_fetch")!
      .run({ url: "http://127.0.0.1/ok" }, { ...ctx, allowPrivateFetch: true });
    expect(res.isError).toBeFalsy();
    expect(res.result).toContain("hello body");
  });
});

describe("todo + memory", () => {
  it("todo add/list/complete", async () => {
    await reg.get("todo")!.run({ action: "add", text: "task one" }, ctx);
    await reg.get("todo")!.run({ action: "complete", index: 0 }, ctx);
    const list = await reg.get("todo")!.run({ action: "list" }, ctx);
    expect(list.result).toContain("[x] task one");
  });

  it("memory set/get within the data home", async () => {
    await reg.get("memory")!.run({ action: "set", name: "note1", value: "remember" }, ctx);
    const got = await reg.get("memory")!.run({ action: "get", name: "note1" }, ctx);
    // Wave 5 review (M1): a model-written note comes back fenced as data.
    expect(got.result).toMatch(/^<untrusted_memory_[a-f0-9]{16}>\nremember\n<\/untrusted_memory_[a-f0-9]{16}>\n/);
  });

  it("memory rejects a path-traversal note name", async () => {
    const r = await reg.get("memory")!.run({ action: "set", name: "../evil", value: "x" }, ctx);
    expect(r.isError).toBe(true);
  });
});
