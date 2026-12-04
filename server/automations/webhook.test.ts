/**
 * server/automations/webhook.test.ts — webhook secret, rate-limit and templating
 * helpers (the HTTP-level 401/429 behaviour is covered in api.test.ts).
 */
import { describe, it, expect } from "vitest";
import {
  generateSecret,
  hashSecret,
  verifySecret,
  RateLimiter,
  renderPromptTemplate,
  WEBHOOK_BODY_CAP_BYTES,
} from "./webhook.js";

describe("webhook secrets", () => {
  it("generates a usable secret and verifies it against its hash", () => {
    const secret = generateSecret();
    const hash = hashSecret(secret);
    expect(secret.length).toBeGreaterThan(20);
    expect(hash).toContain(":"); // salt:digest
    expect(verifySecret(secret, hash)).toBe(true);
  });

  it("rejects a wrong secret and a malformed stored hash", () => {
    const hash = hashSecret("right");
    expect(verifySecret("wrong", hash)).toBe(false);
    expect(verifySecret("right", "no-colon")).toBe(false);
    expect(verifySecret("", hash)).toBe(false);
  });

  it("salts so the same secret hashes differently each time", () => {
    const a = hashSecret("same");
    const b = hashSecret("same");
    expect(a).not.toBe(b);
    expect(verifySecret("same", a)).toBe(true);
    expect(verifySecret("same", b)).toBe(true);
  });
});

describe("RateLimiter", () => {
  it("allows up to N in a window then blocks until the window rolls", () => {
    const rl = new RateLimiter(60_000);
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) expect(rl.tryAcquire("hook", 3, t0)).toBe(true);
    expect(rl.tryAcquire("hook", 3, t0)).toBe(false); // 4th within the window
    // 61s later the window has rolled; a new attempt is allowed.
    expect(rl.tryAcquire("hook", 3, t0 + 61_000)).toBe(true);
  });

  it("tracks keys independently", () => {
    const rl = new RateLimiter();
    const t = 5_000_000;
    expect(rl.tryAcquire("a", 1, t)).toBe(true);
    expect(rl.tryAcquire("a", 1, t)).toBe(false);
    expect(rl.tryAcquire("b", 1, t)).toBe(true); // different hook, own budget
  });
});

describe("renderPromptTemplate", () => {
  it("substitutes {{body}} and {{body.field}} paths", () => {
    const body = { title: "Deploy", meta: { id: 42 } };
    expect(renderPromptTemplate("Issue: {{body.title}}", body)).toBe("Issue: Deploy");
    expect(renderPromptTemplate("Nested: {{body.meta.id}}", body)).toBe("Nested: 42");
    expect(renderPromptTemplate("Raw: {{body}}", body)).toContain('"title":"Deploy"');
  });

  it("renders unknown fields as empty and leaves other text intact", () => {
    expect(renderPromptTemplate("[{{body.missing}}] end", { a: 1 })).toBe("[] end");
  });

  it("truncates an oversized value to the 64 KB cap", () => {
    const big = { blob: "x".repeat(WEBHOOK_BODY_CAP_BYTES + 5_000) };
    const out = renderPromptTemplate("{{body.blob}}", big);
    expect(out).toContain("…[truncated]");
    expect(out.length).toBeLessThan(WEBHOOK_BODY_CAP_BYTES + 50);
  });
});
