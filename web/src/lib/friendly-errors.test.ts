import { describe, expect, it } from "vitest";
import { friendlyError } from "./friendly-errors";

describe("friendlyError", () => {
  it.each([
    ['Agent "general" restricts its tools, but the external agent CLI "antigravity" controls its own tools and cannot enforce that restriction.', "use-cli-agent"],
    ["ExpiredTokenException: The security token included in the request is expired", "aws-sign-in"],
    ["budget_blocked: this month's spend reached the monthly budget", "open-budget"],
    ["the kill switch is on: new builds are refused", "open-command-centre"],
    ["AccessDeniedException: You don't have access to the model with the specified model ID.", "pick-model"],
    ["ThrottlingException: Too many requests", "retry"],
    ['no provider is configured (unknown provider "x")', "open-providers"],
    ["Failed to fetch", "retry"],
  ])("%s -> %s", (msg, kind) => {
    expect(friendlyError(msg)?.action?.kind).toBe(kind);
  });

  it("explains the Kiro CLI start failure on Windows and points at Settings", () => {
    const hit = friendlyError("Kiro CLI exited with code 1: error: home directory not found");
    expect(hit?.title).toBe("Kiro CLI couldn't start");
    expect(hit?.hint).toContain("Use my own agents & plugins");
    expect(hit?.action?.kind).toBe("open-providers");
  });

  it("leaves unknown errors alone", () => {
    expect(friendlyError("something odd happened")).toBeUndefined();
    expect(friendlyError(undefined)).toBeUndefined();
  });
});
