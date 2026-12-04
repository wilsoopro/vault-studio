import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigSchema } from "../shared/types.js";
import { studioPaths } from "./config.js";
import { createApp, type AppContext } from "./index.js";

let root: string;
let ambientHome: string;
let isolatedHome: string;
let ctx: AppContext | undefined;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vs-preview-isolation-")));
  ambientHome = path.join(root, "ambient-home");
  isolatedHome = path.join(root, "isolated-home");
  for (const home of [ambientHome, isolatedHome]) fs.mkdirSync(path.join(home, ".aws"), { recursive: true });
  vi.spyOn(os, "homedir").mockReturnValue(ambientHome);
});

afterEach(async () => {
  ctx?.scheduler.stop();
  ctx?.evolveScheduler.stop();
  ctx?.sessionLifecycle.stop();
  await ctx?.mcp.closeAll();
  ctx = undefined;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("createApp user-home isolation", () => {
  it.each([true, false])("uses the supplied home when present and preserves the default (override=%s)", async (override) => {
    const lstat = vi.spyOn(fs, "lstatSync");
    const realpath = vi.spyOn(fs, "realpathSync");
    const dataHome = path.join(root, "data");
    fs.mkdirSync(dataHome);
    ctx = createApp({
      config: ConfigSchema.parse({ providers: {}, workspaceRoots: [root], killSwitch: true, insights: { sources: [] }, health: { probes: [] } }),
      paths: studioPaths(dataHome),
      ...(override ? { userHome: isolatedHome } : {}),
      kiroAgentsDir: null,
      mcpImportHome: null,
      historyHome: dataHome,
      cliBaseEnv: { PATH: "" },
      buildEngines: [],
      sandbox: () => ({ mode: "none" }),
      providerFactory: () => { throw new Error("No provider may run in this test"); },
    });
    await ctx.pluginsReady;

    const checkedPaths = [...lstat.mock.calls, ...realpath.mock.calls].map(([file]) => path.resolve(String(file)));
    const expectedHome = override ? isolatedHome : ambientHome;
    expect(checkedPaths).toContain(path.join(expectedHome, ".aws"));
    if (override) expect(checkedPaths.filter((file) => file === ambientHome || file.startsWith(ambientHome + path.sep))).toEqual([]);
    expect(() => ctx!.toolCtx.sandbox.confine(path.join(expectedHome, ".aws"))).toThrow(/credential or settings folder/);
  });
});
