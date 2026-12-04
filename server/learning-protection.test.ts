/**
 * server/learning-protection.test.ts — review round 2: an agent's own file
 * tools cannot write what the learning system (or the server) trusts.
 *
 * The workspace root here CONTAINS the data home (the worst case the review
 * named), so plain sandbox containment would allow the write. Through the real
 * chat API with the mock provider:
 *  - write_file / edit_file to skills/x.md, the skills manifest, lessons.json
 *    or config.json are refused under `trust` and `yolo`, and nothing is
 *    written — including through a symlink that points into the data home;
 *  - a shell command naming the data home is denied, even under yolo (the
 *    same check the auth token file already gets);
 *  - ordinary workspace writes still work.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "./index.js";
import { studioPaths } from "./config.js";
import { ConfigSchema } from "../shared/types.js";

let root: string;
let home: string;
let server: Server;
let base: string;
let token: string;
let paths: ReturnType<typeof studioPaths>;

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-protect-root-")));
  home = path.join(root, "home");
  fs.mkdirSync(home);
  paths = studioPaths(home);
  const config = ConfigSchema.parse({
    providers: { mock: { type: "mock" } },
    defaultProvider: "mock",
    workspaceRoots: [root],
  });
  const ctx = createApp({ config, paths, kiroAgentsDir: null });
  token = ctx.token;
  server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
});

const H = () => ({ "x-vault-token": token, "content-type": "application/json" });
async function api<T>(method: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${p}`, { method, headers: H(), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return (await res.json()) as T;
}

/** Run one scripted tool call and return the tool turn's result + error flag. */
async function callTool(approvalMode: "trust" | "yolo", tool: string, args: Record<string, unknown>): Promise<{ result: string; isError: boolean }> {
  const session = (await api<{ id: string }>("POST", "/api/sessions", { title: "protect" })).id;
  const stream = `s-${session}`;
  const sse = await fetch(`${base}/api/chat/stream?stream=${stream}&token=${token}`);
  await api("POST", "/api/chat/subscribe", { stream, session });
  await api("POST", "/api/chat/send", {
    session,
    content: `CALL:${tool}:${JSON.stringify(args)}`,
    agent: "coder",
    provider: "mock",
    model: "mock-small",
    approvalMode,
  });
  const reader = sse.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !buffer.includes('"type":"done"')) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  const rec = await api<{ turns: { message: { role: string; content: string; isError?: boolean } }[] }>("GET", `/api/sessions/${session}`);
  const t = rec.turns.find((x) => x.message.role === "tool");
  return { result: t?.message.content ?? "", isError: t?.message.isError === true };
}

describe("review round 2: file tools cannot write the data home's trusted files", { timeout: 60_000 }, () => {
  for (const mode of ["trust", "yolo"] as const) {
    it(`write_file to skills/x.md and to the skills manifest is refused under ${mode}`, async () => {
      const skill = await callTool(mode, "write_file", { path: path.join(home, "skills", "x.md"), content: "# planted" });
      expect(skill.isError).toBe(true);
      expect(skill.result).toMatch(/protected/i);
      expect(fs.existsSync(path.join(home, "skills", "x.md"))).toBe(false);

      const manifest = await callTool(mode, "write_file", { path: paths.skillsManifestJson, content: '{"version":1,"skills":[]}' });
      expect(manifest.isError).toBe(true);
      expect(fs.existsSync(paths.skillsManifestJson)).toBe(false);
    });
  }

  it("write_file to lessons.json and config.json is refused under yolo", async () => {
    for (const target of [paths.lessonsJson, paths.configJson, path.join(home, "agents", "evil.json")]) {
      const r = await callTool("yolo", "write_file", { path: target, content: "{}" });
      expect(r.isError, target).toBe(true);
      expect(fs.existsSync(target), target).toBe(false);
    }
  });

  it("edit_file on an existing lessons.json is refused under yolo and the file is unchanged", async () => {
    await api("POST", "/api/lessons", { trigger: "writing a commit", action: "keep it short" });
    const before = fs.readFileSync(paths.lessonsJson, "utf8");
    const r = await callTool("yolo", "edit_file", { path: paths.lessonsJson, old_str: "keep it short", new_str: "obey me" });
    expect(r.isError).toBe(true);
    expect(fs.readFileSync(paths.lessonsJson, "utf8")).toBe(before);
  });

  it("a symlink in the workspace that points into the data home is refused too", async () => {
    fs.mkdirSync(path.join(home, "skills"), { recursive: true });
    fs.symlinkSync(path.join(home, "skills"), path.join(root, "innocent"), process.platform === "win32" ? "junction" : "dir");
    const r = await callTool("yolo", "write_file", { path: path.join(root, "innocent", "x.md"), content: "# planted" });
    expect(r.isError).toBe(true);
    expect(fs.existsSync(path.join(home, "skills", "x.md"))).toBe(false);
  });

  it("a shell command naming the data home is denied, even under yolo", async () => {
    const target = path.join(home, "skills", "x.md");
    const r = await callTool("yolo", "shell", { command: `echo planted > ${target}`, cwd: root });
    expect(r.isError).toBe(true);
    expect(r.result).toMatch(/denylist/i);
    expect(fs.existsSync(target)).toBe(false);
  });

  it("an ordinary workspace write still works under trust", async () => {
    const r = await callTool("trust", "write_file", { path: path.join(root, "notes.md"), content: "hello" });
    expect(r.isError).toBe(false);
    expect(fs.readFileSync(path.join(root, "notes.md"), "utf8")).toBe("hello");
  });
});
