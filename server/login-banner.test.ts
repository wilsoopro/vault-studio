import { describe, expect, it } from "vitest";
import { browserHost, loginBanner, loginUrl } from "./login-banner.js";

const TOKEN = "ab".repeat(32);

describe("login banner (S1 onboarding)", () => {
  it("prints the full /login?token= URL, the same shape as gen-token.mjs", () => {
    expect(loginUrl("127.0.0.1", 5480, TOKEN)).toBe(`http://127.0.0.1:5480/login?token=${TOKEN}`);
  });

  it("names the loopback address for a wildcard bind and brackets IPv6", () => {
    expect(browserHost("0.0.0.0")).toBe("127.0.0.1");
    expect(browserHost("::")).toBe("127.0.0.1");
    expect(browserHost("")).toBe("127.0.0.1");
    expect(browserHost("::1")).toBe("[::1]");
    expect(browserHost("localhost")).toBe("localhost");
    expect(loginUrl("0.0.0.0", 5621, TOKEN)).toBe(`http://127.0.0.1:5621/login?token=${TOKEN}`);
  });

  it("is two lines: the sign-in URL, then the doctor hint for a 401", () => {
    const lines = loginBanner("127.0.0.1", 5621, TOKEN, { tty: true });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`[vault-studio] sign in: open http://127.0.0.1:5621/login?token=${TOKEN}`);
    expect(lines[1]).toContain("Run npm run doctor if the browser shows 401");
  });

  it("Fix2 (W1 MINOR 1): masks the token when stdout is not a terminal (the default), pointing at doctor", () => {
    for (const lines of [loginBanner("0.0.0.0", 5621, TOKEN), loginBanner("0.0.0.0", 5621, TOKEN, { tty: false })]) {
      expect(lines).toHaveLength(2);
      expect(lines.join("\n")).not.toContain(TOKEN);
      expect(lines[0]).toContain(`http://127.0.0.1:5621/login?token=****${TOKEN.slice(-4)}`);
      expect(lines[1]).toContain("npm run doctor");
    }
  });
});
