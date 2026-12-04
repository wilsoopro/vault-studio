/**
 * web/src/lib/pair.test.ts — helpers behind Settings > "Log in my phone":
 * the QR module model (with the 4-module quiet zone the QR spec requires),
 * the "a phone can't reach this" loopback check, and the countdown text.
 */
import { describe, expect, it } from "vitest";
import { formatCountdown, isLoopbackUrl, QR_QUIET_ZONE, qrModel } from "./pair";

describe("qrModel", () => {
  const url = "https://vault.example.com/pair?code=AAAAAAAAAAAAAAAAAAAAAA";
  const m = qrModel(url);

  it("is a square symbol of a valid QR size plus a 4-module quiet zone on every side", () => {
    expect(QR_QUIET_ZONE).toBe(4);
    const modules = m.size - 2 * QR_QUIET_ZONE;
    // QR versions 1-40 are 21..177 modules, in steps of 4.
    expect(modules).toBeGreaterThanOrEqual(21);
    expect((modules - 21) % 4).toBe(0);
  });

  it("draws dark modules only inside the quiet zone", () => {
    const cells = [...m.path.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((x) => [Number(x[1]), Number(x[2])] as const);
    expect(cells.length).toBeGreaterThan(50);
    for (const [x, y] of cells) {
      expect(x).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(y).toBeGreaterThanOrEqual(QR_QUIET_ZONE);
      expect(x).toBeLessThan(m.size - QR_QUIET_ZONE);
      expect(y).toBeLessThan(m.size - QR_QUIET_ZONE);
    }
    // The top-left finder pattern's corner module is dark.
    expect(cells).toContainEqual([QR_QUIET_ZONE, QR_QUIET_ZONE]);
  });

  it("is deterministic and depends on the text", () => {
    expect(qrModel(url).path).toBe(m.path);
    expect(qrModel(`${url}B`).path).not.toBe(m.path);
  });
});

describe("isLoopbackUrl", () => {
  it("flags loopback/localhost origins a phone cannot reach", () => {
    for (const u of [
      "http://localhost:13033/pair?code=x",
      "http://127.0.0.1:5480/pair?code=x",
      "http://127.8.9.1/pair",
      "http://[::1]:5480/pair",
      "http://app.localhost/pair",
      "http://0.0.0.0:5480/pair",
    ]) {
      expect(isLoopbackUrl(u), u).toBe(true);
    }
  });

  it("does not flag a real host", () => {
    for (const u of ["https://vault.example.com/pair?code=x", "http://192.168.1.10:5480/pair", "https://localhost.example.com/pair"]) {
      expect(isLoopbackUrl(u), u).toBe(false);
    }
  });

  it("treats an unparsable URL as unreachable", () => {
    expect(isLoopbackUrl("not a url")).toBe(true);
  });
});

describe("formatCountdown", () => {
  it("renders m:ss, rounding up, never negative", () => {
    expect(formatCountdown(120_000)).toBe("2:00");
    expect(formatCountdown(119_001)).toBe("2:00");
    expect(formatCountdown(119_000)).toBe("1:59");
    expect(formatCountdown(9_000)).toBe("0:09");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-5)).toBe("0:00");
  });
});
