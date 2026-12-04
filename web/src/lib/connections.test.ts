import { describe, it, expect } from "vitest";
import { connectionState } from "./connections";

describe("connection evidence", () => {
  it("never treats missing or installed-only state as authenticated", () => {
    expect(connectionState(undefined)).toEqual({ label: "Not checked", tone: "neutral" });
    expect(connectionState({ installed: false, auth: "unknown" }).label).toBe("Not detected on host");
    expect(connectionState({ installed: true, auth: "unknown" })).toEqual({ label: "Installed · login unverified", tone: "neutral" });
  });
  it("uses the CLI's reported result without claiming model access", () => {
    expect(connectionState({ installed: true, auth: "ok" })).toEqual({ label: "Login reported by CLI", tone: "ok" });
    expect(connectionState({ installed: true, auth: "login-needed" }).label).toBe("Sign-in needed");
  });
  it("does not carry old green status through loading or errors", () => {
    const signedIn = { installed: true, auth: "ok" as const };
    expect(connectionState(signedIn, true).label).toBe("Checking");
    expect(connectionState(signedIn, false, true)).toEqual({ label: "Check unavailable", tone: "warn" });
    expect(connectionState({ ...signedIn, error: "probe failed" }).label).toBe("Check unavailable");
  });
});
