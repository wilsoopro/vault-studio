/**
 * server/tools/s5-read-deny.test.ts — S5 (gap 4): the agent's READ path
 * refuses what the Files view refuses (server/fs-deny.ts, shared), and the
 * shell tool runs with a scrubbed env.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Sandbox } from "./sandbox.js";
import { createDefaultRegistry } from "./builtins/index.js";
import { SHELL_EXTRA_MASK_DIRS, SHELL_EXTRA_MASK_FILES, shellEnv, shellMaskedFiles, shellPlan } from "./builtins/shell.js";
import type { ToolContext } from "./registry.js";
import { createFsDeny } from "../fs-deny.js";
import { createApp } from "../index.js";
import { studioPaths } from "../config.js";
import { ConfigSchema } from "../../shared/types.js";

/** Directory link: a junction on Windows (no privilege needed), a dir symlink elsewhere. Same confinement semantics via realpath. File symlinks stay fs.symlinkSync. */
function dirLink(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const reg = createDefaultRegistry();
let fakeHome: string;
let dataHome: string;

beforeEach(() => {
  fakeHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-s5-home-")));
  dataHome = path.join(fakeHome, "vault-data");
  fs.mkdirSync(path.join(fakeHome, ".aws"), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, ".aws", "credentials"), "[default]\naws_secret_access_key=SECRETVALUE\n");
  fs.writeFileSync(path.join(fakeHome, ".bashrc"), "export SECRETVALUE=1\n");
  fs.mkdirSync(dataHome);
  fs.writeFileSync(path.join(dataHome, "secrets.json"), '{"k":"SECRETVALUE"}');
  fs.mkdirSync(path.join(fakeHome, "project"));
  fs.writeFileSync(path.join(fakeHome, "project", "notes.md"), "hello\n");
});
afterEach(() => fs.rmSync(fakeHome, { recursive: true, force: true }));

/** A tool context whose only root is the (fake) user home. */
function ctxFor(roots: string[]): ToolContext {
  const sandbox = new Sandbox(roots, { deny: createFsDeny({ dataHome, userHome: fakeHome }) });
  return { sandbox, memoryDir: path.join(fakeHome, "mem"), todos: { items: [] } } as unknown as ToolContext;
}

const run = (ctx: ToolContext, tool: string, args: Record<string, unknown>) => reg.get(tool)!.run(args, ctx);

describe("S5: Sandbox.confine refuses credentials and home dot entries", () => {
  it("read_file of ~/.aws/credentials is refused even though the home is a root", async () => {
    const ctx = ctxFor([fakeHome]);
    await expect(run(ctx, "read_file", { path: path.join(fakeHome, ".aws", "credentials") })).rejects.toThrow(/credential or settings folder/);
    await expect(run(ctx, "read_file", { path: ".aws/credentials" })).rejects.toThrow(/credential/);
    await expect(run(ctx, "read_file", { path: path.join(fakeHome, ".bashrc") })).rejects.toThrow(/hidden file under the home folder/);
    await expect(run(ctx, "read_file", { path: path.join(dataHome, "secrets.json") })).rejects.toThrow(/credential/);
    // An ordinary file in the same root still reads.
    expect((await run(ctx, "read_file", { path: path.join(fakeHome, "project", "notes.md") })).result).toContain("hello");
  });

  it("a symlink in a workspace that points at ~/.aws is refused too", async () => {
    dirLink(path.join(fakeHome, ".aws"), path.join(fakeHome, "project", "aws-link"));
    const ctx = ctxFor([fakeHome]);
    await expect(run(ctx, "read_file", { path: path.join(fakeHome, "project", "aws-link", "credentials") })).rejects.toThrow(/credential/);
  });

  it("list_dir, glob and grep over the home never list or read them", async () => {
    const ctx = ctxFor([fakeHome]);
    const listed = String((await run(ctx, "list_dir", { path: fakeHome })).result);
    expect(listed).toContain("project/");
    expect(listed).not.toContain(".aws");
    expect(listed).not.toContain(".bashrc");
    expect(String((await run(ctx, "glob", { pattern: "**/*", path: fakeHome })).result)).not.toMatch(/credentials|\.bashrc|secrets\.json/);
    expect(String((await run(ctx, "grep", { pattern: "SECRETVALUE", path: fakeHome })).result)).toBe("");
  });

  it("a root configured INSIDE a home dot folder keeps working there", async () => {
    const proj = path.join(fakeHome, ".config", "proj");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, "a.txt"), "inside\n");
    const ctx = ctxFor([proj]);
    expect((await run(ctx, "read_file", { path: "a.txt" })).result).toContain("inside");
  });
});

describe("S5: the shell tool runs with a scrubbed env inside a root", () => {
  const planted = {
    AWS_ACCESS_KEY_ID: "planted-key-id",
    AWS_SECRET_ACCESS_KEY: "planted-secret",
    AWS_SESSION_TOKEN: "planted-session",
    AWS_REGION: "us-west-2",
    GITHUB_TOKEN: "ghp_planted",
    MY_API_KEY: "planted-key",
    VAULT_STUDIO_HOME: "/planted/home",
  };
  let saved: Record<string, string | undefined>;
  beforeEach(() => {
    saved = {};
    for (const [k, v] of Object.entries(planted)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it.skipIf(process.platform === "win32")("`env` output has no AWS_, GITHUB_, *_KEY or VAULT_STUDIO_ names; PATH and HOME stay", async () => {
    const ctx = ctxFor([fakeHome]);
    const out = String((await run(ctx, "shell", { command: "env", cwd: path.join(fakeHome, "project") })).result);
    expect(out).not.toMatch(/^AWS_/m);
    expect(out).not.toMatch(/^GITHUB_/m);
    expect(out).not.toContain("MY_API_KEY");
    expect(out).not.toContain("VAULT_STUDIO_HOME");
    expect(out).not.toContain("planted");
    expect(out).toMatch(/^PATH=/m);
    expect(out).toMatch(/^HOME=/m);
  });

  it("shellEnv keeps the allowlist and drops every AWS_* name (region included)", () => {
    const env = shellEnv({ PATH: "/bin", HOME: "/h", LANG: "C", TERM: "xterm", ...planted });
    expect(Object.keys(env).sort()).toEqual(["CI", "HOME", "LANG", "PATH", "TERM"]);
  });

  it("the cwd must be inside a root and never a credential folder", async () => {
    const ctx = ctxFor([path.join(fakeHome, "project")]);
    await expect(run(ctx, "shell", { command: "true", cwd: "/" })).rejects.toThrow(/escapes workspace roots/);
    const home = ctxFor([fakeHome]);
    await expect(run(home, "shell", { command: "cat credentials", cwd: path.join(fakeHome, ".aws") })).rejects.toThrow(/credential/);
  });
});

describe("Fix2 (W1 MAJOR 2): the shell never sees the real HOME's credentials", () => {
  let savedHome: string | undefined;
  let savedKey: string | undefined;
  beforeEach(() => {
    savedHome = process.env["HOME"];
    savedKey = process.env["AWS_ACCESS_KEY_ID"];
    // The server's HOME is the fixture home holding .aws/credentials.
    process.env["HOME"] = fakeHome;
    process.env["AWS_ACCESS_KEY_ID"] = "planted-key-id";
  });
  afterEach(() => {
    if (savedHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = savedHome;
    if (savedKey === undefined) delete process.env["AWS_ACCESS_KEY_ID"];
    else process.env["AWS_ACCESS_KEY_ID"] = savedKey;
  });

  it.skipIf(process.platform === "win32")("`cat $HOME/.aws/credentials` finds nothing: HOME is a per-run scratch folder, removed afterwards", async () => {
    const ctx = ctxFor([path.join(fakeHome, "project")]);
    const out = String((await run(ctx, "shell", { command: 'cat "$HOME/.aws/credentials"; cat ~/.aws/credentials; echo "home=$HOME"; env' })).result);
    expect(out).not.toContain("SECRETVALUE");
    expect(out).not.toMatch(/^AWS_/m);
    expect(out).toMatch(/^PATH=/m);
    const home = /home=(.*)/.exec(out)![1]!;
    expect(home).not.toBe(fakeHome);
    expect(home.startsWith(fs.realpathSync(os.tmpdir()))).toBe(true);
    expect(fs.existsSync(home)).toBe(false);
  });

  it("with bwrap, the command runs inside it with the credential folders and the data home masked, even under a root", () => {
    const ctx = { ...ctxFor([fakeHome]), shellIsolation: { dataHome, userHome: fakeHome, sandbox: () => ({ mode: "bwrap" as const, bwrap: "/usr/bin/bwrap" }) } };
    const plan = shellPlan("cat ~/.aws/credentials", fakeHome, ctx, { PATH: "/usr/bin:/bin", HOME: fakeHome, AWS_SECRET_ACCESS_KEY: "x" });
    try {
      expect(plan.mode).toBe("bwrap");
      expect(plan.file).toBe("/usr/bin/bwrap");
      expect(plan.env["HOME"]).toBe(plan.scratch);
      // The filesystem is read-only in bwrap: temp files go to the writable scratch folder.
      expect(plan.env["TMPDIR"]).toBe(path.join(plan.scratch, "tmp"));
      expect(plan.env["AWS_SECRET_ACCESS_KEY"]).toBeUndefined();
      const a = plan.args;
      const tmpfsAt = (p: string): number[] => a.flatMap((x, i) => (x === "--tmpfs" && a[i + 1] === p ? [i] : []));
      const bindAt = a.findIndex((x, i) => x === "--bind" && a[i + 1] === fakeHome);
      expect(bindAt).toBeGreaterThan(-1);
      // Masked, and masked AGAIN after the root that contains them is bound writable.
      for (const m of [path.join(fakeHome, ".aws"), dataHome]) expect(Math.max(...tmpfsAt(m))).toBeGreaterThan(bindAt);
      expect(a.slice(-4)).toEqual(["--", "/bin/sh", "-c", "cat ~/.aws/credentials"]);
      // A credential folder that does not exist is not mounted on (bwrap would fail).
      expect(tmpfsAt(path.join(fakeHome, ".ssh"))).toEqual([]);
    } finally {
      plan.dispose();
    }
    expect(fs.existsSync(plan.scratch)).toBe(false);
  });

  it("Fix3 (W2 NEW 1 / MAJOR 2): with bwrap the shell gets its own PID namespace and the other tools' credential dotfiles are hidden", () => {
    for (const d of [".docker", ".kube", path.join(".config", "gcloud"), ".azure"]) fs.mkdirSync(path.join(fakeHome, d), { recursive: true });
    for (const f of [".npmrc", ".netrc", ".git-credentials"]) fs.writeFileSync(path.join(fakeHome, f), "token=SECRETVALUE\n");
    const ctx = { ...ctxFor([fakeHome]), shellIsolation: { dataHome, userHome: fakeHome, sandbox: () => ({ mode: "bwrap" as const, bwrap: "/usr/bin/bwrap" }) } };
    const plan = shellPlan("cat /proc/1/environ", fakeHome, ctx, { PATH: "/usr/bin:/bin" });
    try {
      const a = plan.args;
      expect(a).toContain("--unshare-pid");
      expect(a).toContain("--die-with-parent");
      const bindAt = a.findIndex((x, i) => x === "--bind" && a[i + 1] === fakeHome);
      for (const d of SHELL_EXTRA_MASK_DIRS) {
        const at = a.flatMap((x, i) => (x === "--tmpfs" && a[i + 1] === path.join(fakeHome, d) ? [i] : []));
        expect(Math.max(...at), d).toBeGreaterThan(bindAt);
      }
      for (const f of SHELL_EXTRA_MASK_FILES) {
        const at = a.findIndex((x, i) => x === "--ro-bind" && a[i + 1] === "/dev/null" && a[i + 2] === path.join(fakeHome, f));
        expect(at, f).toBeGreaterThan(bindAt);
      }
    } finally {
      plan.dispose();
    }
    // A dotfile that is absent is not bound on (bwrap needs a target).
    fs.rmSync(path.join(fakeHome, ".netrc"));
    expect(shellMaskedFiles(fakeHome)).not.toContain(path.join(fakeHome, ".netrc"));
    expect(shellMaskedFiles(fakeHome)).toContain(path.join(fakeHome, ".npmrc"));
  });

  it.skipIf(process.platform === "win32")("Fix3 (W2 NEW 1): without bwrap the result is flagged unconfined; with bwrap it is not", async () => {
    const none = await run({ ...ctxFor([path.join(fakeHome, "project")]), shellIsolation: { dataHome, userHome: fakeHome, sandbox: () => ({ mode: "none" as const }) } }, "shell", { command: "echo hi" });
    expect(none.unconfined).toBe(true);
    expect(none.result).toContain("hi");
    // The default (no isolation context) is also no bwrap, so also unconfined.
    expect((await run(ctxFor([path.join(fakeHome, "project")]), "shell", { command: "true" })).unconfined).toBe(true);
    // A fake bwrap that just runs the command after `--`: the flag is absent.
    const fake = path.join(fakeHome, "fake-bwrap");
    fs.writeFileSync(fake, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n', { mode: 0o755 });
    const boxed = await run({ ...ctxFor([path.join(fakeHome, "project")]), shellIsolation: { dataHome, userHome: fakeHome, sandbox: () => ({ mode: "bwrap" as const, bwrap: fake }) } }, "shell", { command: "echo boxed" });
    expect(boxed.result).toContain("boxed");
    expect(boxed.unconfined).toBeUndefined();
  });
});

describe("S5: createApp wires the deny list into the agent sandbox", () => {
  it("a workspace root of the real home still refuses ~/.aws/credentials and the data home's token", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "vs-s5-app-"));
    try {
      const config = ConfigSchema.parse({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", workspaceRoots: [os.homedir(), home] });
      const ctx = createApp({ config, paths: studioPaths(home), kiroAgentsDir: null });
      expect(() => ctx.toolCtx.sandbox.confine(path.join(os.homedir(), ".aws", "credentials"))).toThrow(/credential/);
      expect(() => ctx.toolCtx.sandbox.confine(path.join(home, "token"))).toThrow(/credential/);
      expect(() => ctx.toolCtx.sandbox.confine(path.join(home, "devices.json"))).toThrow(/credential/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
