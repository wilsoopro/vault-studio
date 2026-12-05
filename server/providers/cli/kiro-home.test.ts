/**
 * server/providers/cli/kiro-home.test.ts — which profile format a kiro-cli
 * release reads, and the Windows sign-in link inside a run's private HOME:
 * made only where nothing sits already, pointing at the real store, removed
 * without ever touching what it points at.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeFakeBins, FAKE_ENV_PASSTHROUGH, type FakeBins } from "./testing.js";
import { kiroFormatForVersion, kiroProfileFormat, prepareKiroWindowsHome, resetKiroFormatCache, unlinkKiroStoreLink } from "./kiro-home.js";
import { kiroAgentProfile } from "./kiro-agent.js";
import { CLI_ADAPTERS } from "./adapters.js";

let fake: FakeBins;
beforeAll(() => {
  fake = makeFakeBins("vs-kirohome-bin-");
});
afterAll(() => fake.cleanup());

describe("kiro profile format by version", () => {
  it("reads 2.x as legacy, 3.x and later as rules, and nothing from a line with no version", () => {
    expect(kiroFormatForVersion("kiro-cli 2.28.0")).toBe("legacy");
    expect(kiroFormatForVersion("kiro-cli 3.8.2")).toBe("rules");
    expect(kiroFormatForVersion("kiro-cli 3.0")).toBe("rules");
    expect(kiroFormatForVersion("kiro-cli-chat 12.1.0 (build 7)")).toBe("rules");
    // Kiro's own number wins over another number printed before it.
    expect(kiroFormatForVersion("wrapper 2.0; kiro-cli 3.8.2")).toBe("rules");
    expect(kiroFormatForVersion("launcher 4.1\nkiro-cli 2.28.0")).toBe("legacy");
    expect(kiroFormatForVersion("")).toBeUndefined();
    expect(kiroFormatForVersion("kiro-cli")).toBeUndefined();
  });

  it("asks the program once and remembers the answer; a program that cannot be asked counts as legacy", async () => {
    resetKiroFormatCache();
    const opts = (env: NodeJS.ProcessEnv) => ({ baseEnv: env, envPassthrough: FAKE_ENV_PASSTHROUGH });
    expect(await kiroProfileFormat(fake.bin("kiro"), opts(fake.env()))).toBe("legacy");
    // Remembered: the same program is not asked again, even though it would now answer 3.x.
    expect(await kiroProfileFormat(fake.bin("kiro"), opts({ ...fake.env(), FAKE_CLI_VERSION: "kiro-cli 3.8.2" }))).toBe("legacy");
    // ...until the program file itself changes (an upgrade in place): then it is asked again.
    const before = fs.statSync(fake.bin("kiro"));
    fs.utimesSync(fake.bin("kiro"), before.atime, new Date(before.mtimeMs + 5000));
    expect(await kiroProfileFormat(fake.bin("kiro"), opts({ ...fake.env(), FAKE_CLI_VERSION: "kiro-cli 3.8.2" }))).toBe("rules");
    resetKiroFormatCache();
    expect(await kiroProfileFormat(fake.bin("kiro"), opts({ ...fake.env(), FAKE_CLI_VERSION: "kiro-cli 3.8.2" }))).toBe("rules");
    resetKiroFormatCache();
    expect(await kiroProfileFormat(path.join(fake.dir, "no-such-kiro"), opts(fake.env()))).toBe("legacy");
    resetKiroFormatCache();
  }, 60_000);

  it("the command line trusts tools by name only for the legacy profile", () => {
    const a = CLI_ADAPTERS.kiro;
    expect(a.argv({ prompt: "p", mode: "chat", agentName: "vs-chat-1", rulesProfile: true })).toEqual(["chat", "--no-interactive", "--output-format", "stream-json", "--agent", "vs-chat-1", "--trust-tools=", "--", "p"]);
    expect(a.argv({ prompt: "p", mode: "build", agentName: "vs-build-1", rulesProfile: true })).toContain("--trust-tools=");
    expect(a.argv({ prompt: "p", mode: "chat", agentName: "vs-chat-1" })).toContain("--trust-tools=fs_read");
    expect(a.argv({ prompt: "p", mode: "build", agentName: "vs-build-1" })).toContain("--trust-tools=fs_read,fs_write");
  });

  it("the rules profile allows only the given folders, denies the given paths for every tool it has, and has no rule at all for an empty list", () => {
    const chat = kiroAgentProfile("vs-chat-1", { mode: "chat", read: [], denied: [] }, "rules") as { tools: string[]; permissions: { rules: unknown[] }; toolsSettings?: unknown };
    expect(chat.tools).toEqual(["read"]);
    expect(chat.permissions.rules).toEqual([]);
    expect(chat.toolsSettings).toBeUndefined();
    const build = kiroAgentProfile("vs-build-1", { mode: "build", read: ["/w"], write: ["/w/src"], denied: ["/w/.git"] }, "rules") as { tools: string[]; permissions: { rules: { capability: string; match: string[]; effect: string }[] } };
    expect(build.tools).toEqual(["read", "write"]);
    expect(build.permissions.rules).toEqual([
      { capability: "fs_read", match: ["/w", "/w/**"], effect: "allow" },
      { capability: "fs_read", match: ["/w/.git", "/w/.git/**"], effect: "deny" },
      { capability: "fs_write", match: ["/w/src/**"], effect: "allow" },
      { capability: "fs_write", match: ["/w/.git", "/w/.git/**"], effect: "deny" },
    ]);
    // The legacy document is unchanged by default.
    expect(kiroAgentProfile("vs-chat-1", { mode: "chat", read: ["/w"], denied: [] })).toMatchObject({ tools: ["fs_read"], toolsSettings: { fs_read: { allowedPaths: ["/w", "/w/**"] } } });
  });
});

describe("the Windows sign-in link in a private HOME", () => {
  let root: string;
  let home: string;
  let local: string;
  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "vs-kirohome-")));
    home = path.join(root, "home");
    local = path.join(root, "local");
    fs.mkdirSync(home);
    fs.mkdirSync(path.join(local, "Kiro-Cli"), { recursive: true });
    fs.writeFileSync(path.join(local, "Kiro-Cli", "login.db"), "keep");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const isLink = (p: string): boolean => {
    try {
      return fs.lstatSync(p).isSymbolicLink();
    } catch {
      return false;
    }
  };

  it("does nothing off Windows", () => {
    const r = prepareKiroWindowsHome(home, { LOCALAPPDATA: local }, "linux");
    expect(r.links).toEqual([]);
    expect(r.targets).toEqual([]);
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it("creates the profile folders, links the store, names link and target, and removes only the link", () => {
    const r = prepareKiroWindowsHome(home, { LOCALAPPDATA: local }, "win32");
    const link = path.join(home, "AppData", "Local", "Kiro-Cli");
    const store = fs.realpathSync.native(path.join(local, "Kiro-Cli"));
    expect(fs.statSync(path.join(home, "AppData", "Roaming")).isDirectory()).toBe(true);
    expect(isLink(path.join(home, "AppData", "Local"))).toBe(false);
    expect(r.links).toEqual([link]);
    expect(r.targets).toContain(store);
    expect(isLink(link)).toBe(true);
    expect(fs.readFileSync(path.join(link, "login.db"), "utf8")).toBe("keep");
    r.dispose();
    r.dispose();
    expect(fs.existsSync(link)).toBe(false);
    expect(fs.readFileSync(path.join(store, "login.db"), "utf8")).toBe("keep");
  });

  it("a private HOME deleted with the link still in it leaves the store alone", () => {
    const r = prepareKiroWindowsHome(home, { LOCALAPPDATA: local }, "win32");
    expect(isLink(r.links[0]!)).toBe(true);
    fs.rmSync(home, { recursive: true, force: true });
    expect(fs.readFileSync(path.join(local, "Kiro-Cli", "login.db"), "utf8")).toBe("keep");
  });

  it("makes no link when there is no store or no LOCALAPPDATA, but still the profile folders", () => {
    for (const env of [{}, { LOCALAPPDATA: path.join(root, "missing") }, { LOCALAPPDATA: "relative" }]) {
      const h = fs.mkdtempSync(path.join(root, "h-"));
      const r = prepareKiroWindowsHome(h, env, "win32");
      expect(r.links).toEqual([]);
      expect(fs.readdirSync(path.join(h, "AppData")).sort()).toEqual(["Local", "Roaming"]);
      expect(fs.readdirSync(path.join(h, "AppData", "Local"))).toEqual([]);
    }
  });

  it("refuses a private HOME where something already sits in the link's place or a profile folder is itself a link", () => {
    const planted = fs.mkdtempSync(path.join(root, "p1-"));
    fs.mkdirSync(path.join(planted, "AppData", "Local", "Kiro-Cli"), { recursive: true });
    expect(() => prepareKiroWindowsHome(planted, { LOCALAPPDATA: local }, "win32")).toThrow(/already exists/);
    const swapped = fs.mkdtempSync(path.join(root, "p2-"));
    const elsewhere = path.join(root, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.symlinkSync(elsewhere, path.join(swapped, "AppData"), "junction");
    expect(() => prepareKiroWindowsHome(swapped, { LOCALAPPDATA: local }, "win32")).toThrow(/not a plain folder/);
    expect(fs.readdirSync(elsewhere)).toEqual([]);
  });

  it("clean-up never reaches through a redirected parent folder to someone else's link", () => {
    // Another place that holds its OWN Kiro-Cli link (as a relocated real store would).
    const other = fs.mkdtempSync(path.join(root, "other-"));
    fs.mkdirSync(path.join(other, "Local"));
    const theirs = path.join(other, "Local", "Kiro-Cli");
    fs.symlinkSync(path.join(local, "Kiro-Cli"), theirs, "junction");
    // A left-over private HOME whose AppData was swapped for a link to that place.
    const stale = fs.mkdtempSync(path.join(root, "stale-"));
    fs.symlinkSync(other, path.join(stale, "AppData"), "junction");
    expect(unlinkKiroStoreLink(stale)).toBe(false);
    expect(isLink(theirs)).toBe(true);
    // The ordinary case still works: a plain private HOME loses its link, and only the link.
    const plain = fs.mkdtempSync(path.join(root, "plain-"));
    prepareKiroWindowsHome(plain, { LOCALAPPDATA: local }, "win32");
    expect(unlinkKiroStoreLink(plain)).toBe(true);
    expect(unlinkKiroStoreLink(plain)).toBe(false);
    expect(fs.readFileSync(path.join(local, "Kiro-Cli", "login.db"), "utf8")).toBe("keep");
    fs.unlinkSync(theirs);
  });
});
