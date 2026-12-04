/** Finding 3 (2026-10-24): a self-build run's "ok" reads as "build started"; the build's own state is shown beside it. */
import { describe, it, expect } from "vitest";
import { buildChip, runChipLabel } from "./Automations";

describe("self-build run labels", () => {
  it("'ok' with a build id is 'build started'; anything else keeps its status word", () => {
    expect(runChipLabel({ status: "ok", buildId: "b1" })).toBe("build started");
    expect(runChipLabel({ status: "ok" })).toBeUndefined();
    expect(runChipLabel({ status: "error", buildId: "b1" })).toBeUndefined();
  });
  it("the build chip names the state and what to do", () => {
    expect(buildChip("ready")).toEqual({ label: "build ready: review it", tone: "warn" });
    expect(buildChip("failed")).toEqual({ label: "build failed", tone: "error" });
    expect(buildChip("accepted").tone).toBe("ok");
    expect(buildChip("building").label).toBe("build building");
  });
});
