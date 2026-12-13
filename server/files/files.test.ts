/**
 * server/files/files.test.ts — the Files view routes and "Import knowledge"
 * (overhaul W2-D): confinement (../, absolute paths, symlinks out, protected
 * data-home files, .git), upload/mkdir/delete rules, the raw-body caps, and
 * that an imported word is found by Brain search and in Memory.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../wave4-testing.js";
import { importTag, nameProblem, relativePath, rootId, splitIntoNotes, tagFromName, UPLOAD_MAX_BYTES } from "./api.js";

let h: Harness;
let outside: string;
/** The workspace root's stable id (review m1). */
let R: string;
/** Review M1: a fixture user home inside the workspace root, with credential folders. */
let fakeHome: string;

async function raw(method: string, p: string, body: Buffer | string, type = "application/octet-stream", headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${h.base}/api${p}`, { method, headers: { "x-vault-token": h.token, "content-type": type, ...headers }, body });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** Directory link fixture: a junction on native Windows (no privilege needed), a real dir symlink elsewhere. */
function linkDir(target: string, at: string): void {
  fs.symlinkSync(target, at, process.platform === "win32" ? "junction" : "dir");
}

/** Links from inside the root to a folder and a file outside it. The file link is a REAL file symlink (needs the symlink privilege on Windows). */
function linkOutside(): void {
  linkDir(outside, path.join(h.fx.root, "out-dir"));
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(h.fx.root, "out-file.txt"));
}

beforeEach(async () => {
  h = await startHarness("vs-files-", { config: { brain: { roots: [] } }, app: (fx) => ({ userHome: path.join(fx.root, "fakehome") }) });
  R = rootId(h.fx.root);
  fakeHome = path.join(h.fx.root, "fakehome");
  fs.mkdirSync(path.join(fakeHome, ".ssh"), { recursive: true });
  fs.writeFileSync(path.join(fakeHome, ".ssh", "id_fixture"), "PRIVATE-KEY-FIXTURE\n");
  fs.writeFileSync(path.join(fakeHome, ".ssh", "authorized_keys"), "ssh-fixture\n");
  fs.mkdirSync(path.join(fakeHome, ".aws"));
  fs.writeFileSync(path.join(fakeHome, ".aws", "credentials"), "[default]\nfixture=1\n");
  fs.writeFileSync(path.join(fakeHome, "notes.md"), "plain\n");
  // A folder OUTSIDE the workspace root. The links into it are made only by tests that assert link behaviour.
  outside = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(h.fx.root), "vs-files-outside-")));
  fs.writeFileSync(path.join(outside, "secret.txt"), "not yours\n");
  fs.mkdirSync(path.join(h.fx.root, "docs"));
  fs.writeFileSync(path.join(h.fx.root, "docs", "a.md"), "# Hello\n\nworld\n");
  fs.writeFileSync(path.join(h.fx.root, "docs", "blob.bin"), Buffer.from([1, 2, 0, 3, 4]));
  fs.mkdirSync(path.join(h.fx.root, "node_modules"));
});

afterEach(async () => {
  await h.close();
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("files: pure helpers", () => {
  it("relativePath refuses .., absolute paths and NUL; normalises the rest", () => {
    expect(relativePath("a/./b//c")).toBe("a/b/c");
    expect(relativePath(undefined)).toBe("");
    expect(() => relativePath("../x")).toThrow(/\.\./);
    expect(() => relativePath("a/../../x")).toThrow(/\.\./);
    expect(() => relativePath("/etc")).toThrow(/absolute/);
    expect(() => relativePath("C:\\x")).toThrow(/absolute/);
    expect(() => relativePath("a\0b")).toThrow(/NUL/);
  });

  it("nameProblem refuses separators, .., control characters and blank names", () => {
    expect(nameProblem("ok file.md")).toBeNull();
    for (const bad of ["a/b", "a\\b", "..", "x..y", ".", "a\nb", "a\u0007", "", " lead", "trail "]) expect(nameProblem(bad), bad).not.toBeNull();
  });

  it("splitIntoNotes splits on headings, packs paragraphs and cuts long ones", () => {
    expect(splitIntoNotes("# A\none\n\n# B\ntwo\n")).toEqual(["# A\none", "# B\ntwo"]);
    const long = splitIntoNotes(`# T\n\n${"p".repeat(30)}\n\n${"q".repeat(30)}\n\n${"r".repeat(90)}`, 40);
    expect(long.every((n) => n.length <= 40)).toBe(true);
    expect(long.join("")).toContain("q".repeat(30));
    expect(splitIntoNotes("\n\n  \n")).toEqual([]);
    expect(tagFromName("My Notes (v2).md")).toBe("My-Notes-v2-.md");
    expect(tagFromName("...")).toBe("file");
  });
});

describe("files: browse and preview", () => {
  it("lists roots by id, and one folder level with dirs first, hiding .git, node_modules and links that leave the root", async () => {
    linkOutside();
    linkDir(path.join(h.fx.root, "docs"), path.join(h.fx.root, "docs-link"));
    fs.writeFileSync(path.join(h.fx.root, "aaa-top.txt"), "top\n");
    const roots = await h.api<{ roots: Record<string, unknown>[] }>("GET", "/files/roots");
    expect(roots.status).toBe(200);
    // Review m1 / n1: a stable sha256 id, needsRestart, and no absolute path.
    expect(roots.body.roots).toEqual([{ id: rootId(h.fx.root), name: path.basename(fs.realpathSync(h.fx.root)), ok: true, needsRestart: false }]);
    expect(R).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(roots.body)).not.toContain(path.dirname(fs.realpathSync(h.fx.root)));
    const top = await h.api<{ entries: { name: string; type: string }[]; hidden: number }>("GET", `/files/tree?root=${R}&path=`);
    expect(top.status).toBe(200);
    const names = top.body.entries.map((e) => e.name);
    expect(names).toContain("docs");
    expect(names).toContain("docs-link");
    expect(names).not.toContain("node_modules");
    expect(names).not.toContain("out-dir");
    expect(names).not.toContain("out-file.txt");
    expect(top.body.hidden).toBe(2);
    const firstFile = top.body.entries.findIndex((e) => e.type === "file");
    expect(firstFile).toBeGreaterThan(-1);
    expect(firstFile).toBeGreaterThan(top.body.entries.findLastIndex((e) => e.type === "dir"));
    const repo = await h.api<{ entries: { name: string }[] }>("GET", `/files/tree?root=${R}&path=repo`);
    expect(repo.body.entries.map((e) => e.name)).toEqual(["README.md"]);
  });

  it("previews text, flags binary, and cuts a long file at 512 KB", async () => {
    const a = await h.api<{ binary: boolean; text: string }>("GET", `/files/read?root=${R}&path=docs/a.md`);
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ binary: false, text: "# Hello\n\nworld\n", truncated: false });
    const b = await h.api("GET", `/files/read?root=${R}&path=docs/blob.bin`);
    expect(b.body).toMatchObject({ binary: true, size: 5 });
    fs.writeFileSync(path.join(h.fx.root, "docs", "big.txt"), "x".repeat(600 * 1024));
    const big = await h.api<{ text: string; truncated: boolean }>("GET", `/files/read?root=${R}&path=docs/big.txt`);
    expect(big.body.truncated).toBe(true);
    expect(big.body.text.length).toBe(512 * 1024);
  });

  it("follows a link that stays inside the root", async () => {
    linkDir(path.join(h.fx.root, "docs"), path.join(h.fx.root, "docs-link"));
    // An inside link is followed.
    expect((await h.api("GET", `/files/read?root=${R}&path=docs-link/a.md`)).status).toBe(200);
  });

  it("refuses ../, an absolute path, a symlink that leads out, an unknown root and protected data-home files", async () => {
    linkOutside();
    expect((await h.api("GET", `/files/tree?root=${R}&path=../`)).status).toBe(400);
    expect((await h.api("GET", `/files/read?root=${R}&path=docs/../../x`)).status).toBe(400);
    expect((await h.api("GET", `/files/read?root=${R}&path=${encodeURIComponent(path.join(outside, "secret.txt"))}`)).status).toBe(400);
    expect((await h.api("GET", `/files/tree?root=${R}&path=out-dir`)).status).toBe(403);
    const leak = await h.api("GET", `/files/read?root=${R}&path=out-file.txt`);
    expect(leak.status).toBe(403);
    expect(JSON.stringify(leak.body)).not.toContain("not yours");
    expect((await h.api("GET", `/files/read?root=${R}&path=out-dir/secret.txt`)).status).toBe(403);
    expect((await h.api("GET", "/files/tree?root=0123456789ab")).status).toBe(404);
    // Review m1: an index is no longer a root id.
    expect((await h.api("GET", "/files/tree?root=0")).status).toBe(400);
    expect((await h.api("GET", "/files/tree?root=..")).status).toBe(400);
    // The data home sits inside this workspace root: its token and config stay unreadable.
    expect((await h.api("GET", `/files/read?root=${R}&path=home/token`)).status).toBe(403);
    expect((await h.api("GET", `/files/read?root=${R}&path=home/config.json`)).status).toBe(403);
    expect((await h.api("GET", `/files/tree?root=${R}&path=repo/.git`)).status).toBe(403);
  });

  it("needs the UI token", async () => {
    const res = await fetch(`${h.base}/api/files/roots`);
    expect(res.status).toBe(401);
  });
});

describe("files: upload, new folder, delete", () => {
  it("uploads raw bytes atomically, refuses an overwrite unless asked, and refuses bad names", async () => {
    const up = await raw("POST", `/files/upload?root=${R}&path=docs&name=new.txt`, "first\n");
    expect(up.status).toBe(201);
    expect(up.body).toEqual({ path: "docs/new.txt", size: 6 });
    expect(fs.readFileSync(path.join(h.fx.root, "docs", "new.txt"), "utf8")).toBe("first\n");
    expect((await raw("POST", `/files/upload?root=${R}&path=docs&name=new.txt`, "second\n")).status).toBe(409);
    expect((await raw("POST", `/files/upload?root=${R}&path=docs&name=new.txt&overwrite=1`, "second\n")).status).toBe(201);
    expect(fs.readFileSync(path.join(h.fx.root, "docs", "new.txt"), "utf8")).toBe("second\n");
    // X-File-Name works when ?name= is absent (URI-encoded).
    expect((await raw("POST", `/files/upload?root=${R}&path=docs`, "hdr", "application/octet-stream", { "x-file-name": encodeURIComponent("from header.txt") })).status).toBe(201);
    expect(fs.existsSync(path.join(h.fx.root, "docs", "from header.txt"))).toBe(true);
    for (const bad of ["a/b.txt", "..", "a\\b", "x\u0001y"]) {
      expect((await raw("POST", `/files/upload?root=${R}&path=docs&name=${encodeURIComponent(bad)}`, "x")).status, bad).toBe(400);
    }
    // No temp files are left behind.
    expect(fs.readdirSync(path.join(h.fx.root, "docs")).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("refuses an upload through a link that leads out, into .git, over a data-home file, or as JSON", async () => {
    linkOutside();
    expect((await raw("POST", `/files/upload?root=${R}&path=out-dir&name=x.txt`, "x")).status).toBe(403);
    expect(fs.existsSync(path.join(outside, "x.txt"))).toBe(false);
    expect((await raw("POST", `/files/upload?root=${R}&path=../&name=x.txt`, "x")).status).toBe(400);
    expect((await raw("POST", `/files/upload?root=${R}&path=repo/.git&name=config`, "x")).status).toBe(403);
    expect((await raw("POST", `/files/upload?root=${R}&path=home&name=config.json&overwrite=1`, "{}")).status).toBe(403);
    expect((await raw("POST", `/files/upload?root=${R}&path=docs&name=j.json`, JSON.stringify({ a: 1 }), "application/json")).status).toBe(400);
  });

  it("refuses an upload over 25 MB with 413, and leaves the app-wide 8 MB JSON limit alone", async () => {
    const tooBig = await raw("POST", `/files/upload?root=${R}&path=docs&name=big.bin`, Buffer.alloc(UPLOAD_MAX_BYTES + 1));
    expect(tooBig.status).toBe(413);
    expect(fs.existsSync(path.join(h.fx.root, "docs", "big.bin"))).toBe(false);
    // A 9 MB JSON body elsewhere is still refused by the 8 MB parser.
    const json = await raw("POST", "/memory", JSON.stringify({ text: "x".repeat(9 * 1024 * 1024) }), "application/json");
    expect(json.status).toBe(413);
  });

  it("creates one folder (never through a link out), and deletes files only", async () => {
    linkOutside();
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "docs", name: "sub" })).status).toBe(201);
    expect(fs.statSync(path.join(h.fx.root, "docs", "sub")).isDirectory()).toBe(true);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "docs", name: "sub" })).status).toBe(409);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "out-dir", name: "evil" })).status).toBe(403);
    expect(fs.existsSync(path.join(outside, "evil"))).toBe(false);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "../", name: "evil" })).status).toBe(400);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "", name: "a/b" })).status).toBe(400);
    // Delete: a folder, a link and a missing file are refused; a file goes.
    expect((await h.api("DELETE", `/files?root=${R}&path=docs/sub`)).status).toBe(400);
    expect((await h.api("DELETE", `/files?root=${R}&path=out-file.txt`)).status).toBe(400);
    expect(fs.existsSync(path.join(outside, "secret.txt"))).toBe(true);
    expect((await h.api("DELETE", `/files?root=${R}&path=out-dir/secret.txt`)).status).toBe(403);
    expect(fs.existsSync(path.join(outside, "secret.txt"))).toBe(true);
    expect((await h.api("DELETE", `/files?root=${R}&path=docs/nope.md`)).status).toBe(404);
    expect((await h.api("DELETE", `/files?root=${R}&path=home/token`)).status).toBe(403);
    expect((await h.api("DELETE", `/files?root=${R}&path=docs/a.md`)).status).toBe(200);
    expect(fs.existsSync(path.join(h.fx.root, "docs", "a.md"))).toBe(false);
    expect(fs.existsSync(path.join(h.fx.root, "docs"))).toBe(true);
  });
});

describe("files: credential folders (review M1)", () => {
  it("refuses ~/.ssh and ~/.aws inside a root on every route, and never lists them", async () => {
    linkDir(path.join(fakeHome, ".ssh"), path.join(h.fx.root, "keys-link"));
    const top = await h.api<{ entries: { name: string }[]; hidden: number }>("GET", `/files/tree?root=${R}&path=fakehome`);
    expect(top.status).toBe(200);
    expect(top.body.entries.map((e) => e.name)).toEqual(["notes.md"]);
    expect(top.body.hidden).toBe(0);
    // A link inside the root that points at ~/.ssh is not listed either.
    const rootList = await h.api<{ entries: { name: string }[] }>("GET", `/files/tree?root=${R}&path=`);
    expect(rootList.body.entries.map((e) => e.name)).not.toContain("keys-link");
    for (const p of ["fakehome/.ssh", "fakehome/.aws", "keys-link"]) expect((await h.api("GET", `/files/tree?root=${R}&path=${p}`)).status, p).toBe(403);
    for (const p of ["fakehome/.ssh/id_fixture", "fakehome/.aws/credentials", "keys-link/id_fixture", "fakehome/.ssh/nope"]) {
      const r = await h.api("GET", `/files/read?root=${R}&path=${p}`);
      expect(r.status, p).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain("FIXTURE");
    }
    expect((await raw("POST", `/files/upload?root=${R}&path=fakehome/.ssh&name=authorized_keys&overwrite=1`, "attacker\n")).status).toBe(403);
    expect((await raw("POST", `/files/upload?root=${R}&path=keys-link&name=authorized_keys&overwrite=1`, "attacker\n")).status).toBe(403);
    expect((await raw("POST", `/files/upload?root=${R}&path=fakehome/.aws&name=config`, "x")).status).toBe(403);
    expect(fs.readFileSync(path.join(fakeHome, ".ssh", "authorized_keys"), "utf8")).toBe("ssh-fixture\n");
    expect(fs.existsSync(path.join(fakeHome, ".aws", "config"))).toBe(false);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "fakehome/.ssh", name: "x" })).status).toBe(403);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "fakehome", name: ".aws" })).status).toBe(403);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "fakehome", name: ".gnupg" })).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".gnupg"))).toBe(false);
    expect((await h.api("DELETE", `/files?root=${R}&path=fakehome/.ssh/id_fixture`)).status).toBe(403);
    expect((await h.api("DELETE", `/files?root=${R}&path=fakehome/.aws/nope`)).status).toBe(403);
    expect((await h.api("DELETE", `/files?root=${R}&path=keys-link/id_fixture`)).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".ssh", "id_fixture"))).toBe(true);
    // An ordinary file in the same home is still usable.
    expect((await h.api("GET", `/files/read?root=${R}&path=fakehome/notes.md`)).status).toBe(200);
  });

  it("refuses a Brain import whose root is a credential folder", async () => {
    h.ctx.config.brain.roots = [path.join(fakeHome, ".aws")];
    expect((await raw("POST", "/files/import-knowledge?target=brain&name=a.md", "# x\n")).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".aws", "Imported"))).toBe(false);
  });

  it("re-review N1: refuses every hidden entry under the home on every route, and never lists one", async () => {
    fs.writeFileSync(path.join(fakeHome, ".bashrc"), "BASHRC-FIXTURE\n");
    fs.writeFileSync(path.join(fakeHome, ".gitconfig"), "[user]\nGITCONFIG-FIXTURE\n");
    fs.mkdirSync(path.join(fakeHome, ".config", "systemd", "user"), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".local"));
    fs.mkdirSync(path.join(fakeHome, "notes"));
    fs.writeFileSync(path.join(fakeHome, "notes", "a.md"), "# a\n");
    linkDir(path.join(fakeHome, ".config"), path.join(h.fx.root, "cfg-link"));
    const top = await h.api<{ entries: { name: string }[]; hidden: number }>("GET", `/files/tree?root=${R}&path=fakehome`);
    expect(top.status).toBe(200);
    expect(top.body.entries.map((e) => e.name)).toEqual(["notes", "notes.md"]);
    expect(top.body.hidden).toBe(0);
    const rootList = await h.api<{ entries: { name: string }[] }>("GET", `/files/tree?root=${R}&path=`);
    expect(rootList.body.entries.map((e) => e.name)).not.toContain("cfg-link");
    for (const p of ["fakehome/.config", "fakehome/.config/systemd", "fakehome/.local", "cfg-link"]) expect((await h.api("GET", `/files/tree?root=${R}&path=${p}`)).status, p).toBe(403);
    for (const p of ["fakehome/.bashrc", "fakehome/.gitconfig", "fakehome/.profile", "cfg-link/systemd"]) {
      const r = await h.api<{ error: string }>("GET", `/files/read?root=${R}&path=${p}`);
      expect(r.status, p).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain("FIXTURE");
    }
    expect((await h.api<{ error: string }>("GET", `/files/read?root=${R}&path=fakehome/.bashrc`)).body.error).toMatch(/hidden file under the home folder/);
    for (const name of [".bashrc", ".gitconfig"]) {
      expect((await raw("POST", `/files/upload?root=${R}&path=fakehome&name=${name}&overwrite=1`, "attacker\n")).status, name).toBe(403);
    }
    expect(fs.readFileSync(path.join(fakeHome, ".bashrc"), "utf8")).toBe("BASHRC-FIXTURE\n");
    expect(fs.readFileSync(path.join(fakeHome, ".gitconfig"), "utf8")).toBe("[user]\nGITCONFIG-FIXTURE\n");
    expect((await raw("POST", `/files/upload?root=${R}&path=fakehome/.config/systemd/user&name=x.service`, "[Service]\n")).status).toBe(403);
    expect((await raw("POST", `/files/upload?root=${R}&path=cfg-link/systemd/user&name=x.service`, "[Service]\n")).status).toBe(403);
    expect((await raw("POST", `/files/upload?root=${R}&path=fakehome&name=.zshrc`, "x\n")).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".config", "systemd", "user", "x.service"))).toBe(false);
    expect(fs.existsSync(path.join(fakeHome, ".zshrc"))).toBe(false);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "fakehome/.config", name: "autostart" })).status).toBe(403);
    expect((await h.api("POST", "/files/mkdir", { root: R, path: "fakehome", name: ".cache" })).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".cache"))).toBe(false);
    expect((await h.api("DELETE", `/files?root=${R}&path=fakehome/.bashrc`)).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".bashrc"))).toBe(true);
    h.ctx.config.brain.roots = [path.join(fakeHome, ".local")];
    expect((await raw("POST", "/files/import-knowledge?target=brain&name=a.md", "# x\n")).status).toBe(403);
    expect(fs.existsSync(path.join(fakeHome, ".local", "Imported"))).toBe(false);
    // An ordinary file and folder in the same home still work.
    expect((await h.api("GET", `/files/read?root=${R}&path=fakehome/notes/a.md`)).status).toBe(200);
    expect((await raw("POST", `/files/upload?root=${R}&path=fakehome/notes&name=a.md&overwrite=1`, "# b\n")).status).toBe(201);
    expect(fs.readFileSync(path.join(fakeHome, "notes", "a.md"), "utf8")).toBe("# b\n");
  });

  it("re-review N2: lists a root inside a protected folder as ok:false with a reason, and refuses it", async () => {
    fs.mkdirSync(path.join(fakeHome, ".local", "share"), { recursive: true });
    const dotRoot = path.join(fakeHome, ".local", "share");
    const credRoot = path.join(fakeHome, ".ssh");
    h.ctx.config.workspaceRoots = [h.fx.root, dotRoot, credRoot];
    const roots = await h.api<{ roots: Record<string, unknown>[] }>("GET", "/files/roots");
    expect(roots.status).toBe(200);
    expect(roots.body.roots).toEqual([
      { id: R, name: path.basename(fs.realpathSync(h.fx.root)), ok: true, needsRestart: false },
      { id: rootId(dotRoot), name: "share", ok: false, needsRestart: false, reason: "inside a protected folder" },
      { id: rootId(credRoot), name: ".ssh", ok: false, needsRestart: false, reason: "inside a protected folder" },
    ]);
    expect((await h.api("GET", `/files/tree?root=${rootId(dotRoot)}&path=`)).status).toBe(403);
    expect((await h.api("GET", `/files/tree?root=${rootId(credRoot)}&path=`)).status).toBe(403);
  });
});

describe("files: stable root ids (review m1)", () => {
  it("keeps a root's id when another root is added, and marks a root added since startup needsRestart (409 until then)", async () => {
    const other = fs.realpathSync(fs.mkdtempSync(path.join(path.dirname(h.fx.root), "vs-files-later-")));
    try {
      h.ctx.config.workspaceRoots = [other, h.fx.root];
      const roots = await h.api<{ roots: { id: string; ok: boolean; needsRestart: boolean }[] }>("GET", "/files/roots");
      expect(roots.body.roots).toEqual([
        { id: rootId(other), name: path.basename(other), ok: true, needsRestart: true },
        { id: R, name: path.basename(fs.realpathSync(h.fx.root)), ok: true, needsRestart: false },
      ]);
      // The original root's id still points at it, though it is now second.
      expect((await h.api("GET", `/files/read?root=${R}&path=docs/a.md`)).status).toBe(200);
      const later = await h.api<{ error: string }>("GET", `/files/tree?root=${rootId(other)}&path=`);
      expect(later.status).toBe(409);
      expect(later.body.error).toMatch(/restart/);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

describe("files: name bytes and kept mode (review n2, n3)", () => {
  it("caps a name at 200 UTF-8 bytes, not characters", () => {
    expect(nameProblem("a".repeat(200))).toBeNull();
    expect(nameProblem("é".repeat(100))).toBeNull();
    expect(nameProblem("é".repeat(101))).toMatch(/bytes/);
  });

  // win32: NTFS has no POSIX mode bits to keep.
  it.skipIf(process.platform === "win32")("keeps the replaced file's mode on overwrite=1", async () => {
    const f = path.join(h.fx.root, "docs", "run.sh");
    fs.writeFileSync(f, "#!/bin/sh\n");
    fs.chmodSync(f, 0o750);
    expect((await raw("POST", `/files/upload?root=${R}&path=docs&name=run.sh&overwrite=1`, "#!/bin/sh\necho 2\n")).status).toBe(201);
    expect(fs.statSync(f).mode & 0o777).toBe(0o750);
    fs.chmodSync(f, 0o600);
    expect((await raw("POST", `/files/upload?root=${R}&path=docs&name=run.sh&overwrite=1`, "x\n")).status).toBe(201);
    expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  });
});

describe("files: import knowledge", () => {
  it("into Memory: splits into fact notes tagged import + the file name, found by GET /memory", async () => {
    const doc = "# Plan\nthe quokkaword lives here\n\n# Later\nsecond part\n";
    const r = await raw("POST", "/files/import-knowledge?target=memory&name=plan.md", doc, "text/markdown");
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ target: "memory", notes: 2 });
    const m = await h.api<{ items: { text: string; kind: string; tags: string[]; source: string }[] }>("GET", "/memory?q=quokkaword");
    expect(m.status).toBe(200);
    expect(m.body.items).toHaveLength(1);
    expect(m.body.items[0]).toMatchObject({ kind: "fact", source: "import", tags: ["import", "plan.md", importTag(Buffer.from(doc))] });
    expect(m.body.items[0]!.text).toContain("quokkaword");
  });

  it("into Memory: the same file again is skipped; replace=1 swaps the earlier notes (review m4)", async () => {
    const doc = "# One\nthe wombatword here\n\n# Two\nmore\n";
    expect(importTag(Buffer.from(doc))).toMatch(/^import-[0-9a-f]{8}$/);
    expect((await raw("POST", "/files/import-knowledge?target=memory&name=w.md", doc, "text/markdown")).body).toEqual({ target: "memory", notes: 2 });
    const again = await raw("POST", "/files/import-knowledge?target=memory&name=w-copy.md", doc, "text/markdown");
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ target: "memory", notes: 0, skipped: true });
    const count = async (): Promise<number> => (await h.api<{ total: number }>("GET", "/memory?q=wombatword")).body.total;
    expect(await count()).toBe(1);
    const replaced = await raw("POST", "/files/import-knowledge?target=memory&name=w.md&replace=1", doc, "text/markdown");
    expect(replaced.status).toBe(201);
    expect(replaced.body).toEqual({ target: "memory", notes: 2 });
    expect(await count()).toBe(1);
    // A changed file is a new import (a different hash).
    expect((await raw("POST", "/files/import-knowledge?target=memory&name=w.md", `${doc}\nextra\n`, "text/markdown")).body).toMatchObject({ notes: 2 });
    expect(await count()).toBe(2);
  });

  it("refuses other file types, binary text, a missing target and a body over 256 KB", async () => {
    expect((await raw("POST", "/files/import-knowledge?target=memory&name=a.pdf", "x")).status).toBe(400);
    expect((await raw("POST", "/files/import-knowledge?target=memory&name=a.md", Buffer.from([65, 0, 66]))).status).toBe(400);
    expect((await raw("POST", "/files/import-knowledge?target=nope&name=a.md", "x")).status).toBe(400);
    expect((await raw("POST", "/files/import-knowledge?target=memory&name=a.md", "x".repeat(256 * 1024 + 1))).status).toBe(413);
    // No Brain root configured: 409 with a hint.
    expect((await raw("POST", "/files/import-knowledge?target=brain&name=a.md", "x")).status).toBe(409);
  });
});

describe("files: import knowledge into the Brain", () => {
  let hb: Harness;
  afterEach(async () => {
    await hb.close();
  });

  it("writes into <first brain root>/Imported/imports/, rescans, and Brain search finds the word", async () => {
    hb = await startHarness("vs-files-brain-");
    const brainRoot = path.join(hb.fx.root, "brain");
    fs.mkdirSync(brainRoot);
    hb.ctx.config.brain.roots = [brainRoot];
    const res = await fetch(`${hb.base}/api/files/import-knowledge?target=brain&name=field-notes.md`, {
      method: "POST",
      headers: { "x-vault-token": hb.token, "content-type": "text/markdown" },
      body: "# Field notes\nthe narwhalword is here\n",
    });
    const body = (await res.json()) as { path: string; rebuilt: { projects: number } };
    expect(res.status).toBe(201);
    expect(body.path).toBe("Imported/imports/field-notes.md");
    expect(body.rebuilt.projects).toBe(1);
    expect(fs.readFileSync(path.join(brainRoot, "Imported", "imports", "field-notes.md"), "utf8")).toContain("narwhalword");
    const s = await hb.api<{ hits: { file: string; project: string }[] }>("GET", "/brain/search?q=narwhalword");
    expect(s.status).toBe(200);
    expect(s.body.hits).toEqual([expect.objectContaining({ project: "Imported", file: "imports/field-notes.md" })]);
    // A second import of the same name is refused unless overwrite=1.
    const again = await fetch(`${hb.base}/api/files/import-knowledge?target=brain&name=field-notes.md`, { method: "POST", headers: { "x-vault-token": hb.token, "content-type": "text/plain" }, body: "x" });
    expect(again.status).toBe(409);
  });

  it("refuses a Brain root inside a protected data-home folder before creating anything there", async () => {
    hb = await startHarness("vs-files-brain-guard-");
    const skills = path.join(hb.home, "skills");
    fs.mkdirSync(skills, { recursive: true });
    hb.ctx.config.brain.roots = [skills];
    const res = await fetch(`${hb.base}/api/files/import-knowledge?target=brain&name=x.md`, { method: "POST", headers: { "x-vault-token": hb.token, "content-type": "text/plain" }, body: "x" });
    expect(res.status).toBe(403);
    expect(fs.readdirSync(skills)).toEqual([]);
  });
});

describe("files: raw bytes (S4)", () => {
  async function getRaw(q: string): Promise<Response> {
    return fetch(`${h.base}/api/files/raw?${q}`, { headers: { "x-vault-token": h.token } });
  }

  it("types by extension allowlist, sends nosniff and a sandbox CSP, and streams the bytes", async () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    fs.writeFileSync(path.join(h.fx.root, "docs", "pic.png"), png);
    fs.writeFileSync(path.join(h.fx.root, "docs", "pic.JPG"), png);
    const cases: [string, string][] = [
      ["docs/pic.png", "image/png"],
      ["docs/pic.JPG", "image/jpeg"],
      ["docs/a.md", "text/markdown; charset=utf-8"],
      ["docs/blob.bin", "application/octet-stream"],
    ];
    for (const [p, type] of cases) {
      const res = await getRaw(`root=${R}&path=${encodeURIComponent(p)}`);
      expect(res.status, p).toBe(200);
      expect(res.headers.get("content-type"), p).toBe(type);
      expect(res.headers.get("x-content-type-options"), p).toBe("nosniff");
      expect(res.headers.get("content-security-policy"), p).toMatch(/sandbox/);
    }
    const img = await getRaw(`root=${R}&path=docs/pic.png`);
    expect(Buffer.from(await img.arrayBuffer()).equals(png)).toBe(true);
    expect(img.headers.get("content-disposition")).toMatch(/^inline/);
    // An unknown type is always an attachment; download=1 makes any type one.
    expect((await getRaw(`root=${R}&path=docs/blob.bin`)).headers.get("content-disposition")).toMatch(/^attachment; filename="blob.bin"/);
    expect((await getRaw(`root=${R}&path=docs/a.md&download=1`)).headers.get("content-disposition")).toMatch(/^attachment/);
    // A name with spaces and brackets: the UTF-8 form is fully percent-encoded.
    fs.writeFileSync(path.join(h.fx.root, "docs", "odd (1).bin"), "");
    const odd = await getRaw(`root=${R}&path=${encodeURIComponent("docs/odd (1).bin")}`);
    expect(odd.status).toBe(200);
    expect(odd.headers.get("content-disposition")).toBe(`attachment; filename="odd (1).bin"; filename*=UTF-8''odd%20%281%29.bin`);
    expect(await odd.text()).toBe("");
  });

  // Windows does not allow a double quote in a file name.
  it.skipIf(process.platform === "win32")("a quote in the name cannot break the download header", async () => {
    fs.writeFileSync(path.join(h.fx.root, "docs", 'we"ird (1).bin'), "");
    const odd = await getRaw(`root=${R}&path=${encodeURIComponent('docs/we"ird (1).bin')}`);
    expect(odd.status).toBe(200);
    expect(odd.headers.get("content-disposition")).toBe(`attachment; filename="we_ird (1).bin"; filename*=UTF-8''we%22ird%20%281%29.bin`);
    expect(await odd.text()).toBe("");
  });

  it("never serves an SVG as an image (text/plain, so its script cannot run)", async () => {
    fs.writeFileSync(path.join(h.fx.root, "docs", "x.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const res = await getRaw(`root=${R}&path=docs/x.svg`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-type")).not.toMatch(/image/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("applies the read guard: .., links out, credential folders, home dotfiles, data-home files, .git, folders", async () => {
    linkOutside();
    expect((await getRaw(`root=${R}&path=../x`)).status).toBe(400);
    expect((await getRaw(`root=${R}&path=`)).status).toBe(400);
    expect((await getRaw(`root=${R}&path=docs&download=2`)).status).toBe(400);
    expect((await getRaw(`root=${R}&path=docs&root=${R}`)).status).toBe(400);
    expect((await getRaw(`root=${R}&path=out-file.txt`)).status).toBe(403);
    const key = await getRaw(`root=${R}&path=fakehome/.ssh/id_fixture`);
    expect(key.status).toBe(403);
    expect(await key.text()).not.toContain("PRIVATE-KEY-FIXTURE");
    expect((await getRaw(`root=${R}&path=fakehome/.aws/credentials`)).status).toBe(403);
    fs.writeFileSync(path.join(fakeHome, ".bashrc"), "export X=1\n");
    expect((await getRaw(`root=${R}&path=fakehome/.bashrc`)).status).toBe(403);
    expect((await getRaw(`root=${R}&path=repo/.git/HEAD`)).status).toBe(403);
    expect((await getRaw(`root=${R}&path=docs`)).status).toBe(400);
    expect((await getRaw(`root=${R}&path=docs/nope.png`)).status).toBe(404);
    expect((await getRaw(`root=ffffffffffff&path=docs/a.md`)).status).toBe(404);
    const err = await getRaw(`root=${R}&path=out-file.txt`);
    expect(((await err.json()) as { error?: string }).error).toEqual(expect.any(String));
  });

  it("refuses a file larger than 25 MB with 413", async () => {
    const big = path.join(h.fx.root, "docs", "big.bin");
    fs.writeFileSync(big, "");
    fs.truncateSync(big, 25 * 1024 * 1024 + 1);
    const res = await getRaw(`root=${R}&path=docs/big.bin`);
    expect(res.status).toBe(413);
  });
});
