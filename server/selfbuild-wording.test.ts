/** Finding 4 (2026-10-24, the self-build validation on beta): the sandbox wording stays true on every host. */
import { describe, it, expect } from "vitest";
import { unsandboxedSelfBuildMessage } from "./automations/api.js";
import { describeSandbox } from "./builds/sandbox.js";

describe("finding 4: the 'install bubblewrap' remedy is said on Linux only", () => {
  it("Linux: offers bwrap; Windows and macOS: says it does not exist there", () => {
    expect(unsandboxedSelfBuildMessage("linux")).toMatch(/install bubblewrap \(bwrap\)/);
    expect(unsandboxedSelfBuildMessage("win32")).not.toMatch(/install bubblewrap/);
    expect(unsandboxedSelfBuildMessage("win32")).toMatch(/Linux only.*Windows/);
    expect(unsandboxedSelfBuildMessage("darwin")).toMatch(/macOS/);
    for (const p of ["linux", "win32", "darwin"] as const) expect(unsandboxedSelfBuildMessage(p)).toMatch(/Tick "I understand"/);
  });
  it("the sandbox description never claims 'bwrap not found' off Linux", () => {
    const d = describeSandbox({ mode: "none" } as never);
    if (process.platform === "linux") expect(d).toContain("bwrap not found");
    else expect(d).toMatch(/Linux-only/);
  });
});
