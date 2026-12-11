import { describe, it, expect } from "vitest";
import { listModelsWithStatus, type Provider } from "./base.js";
import { meterProvider } from "../usage/ledger.js";
import type { ModelListResponse } from "../../shared/types.js";

function provider(list: () => Promise<{ id: string }[]>, detailed?: () => Promise<ModelListResponse>): Provider {
  return {
    name: "fixture",
    listModels: list,
    ...(detailed ? { listModelsDetailed: detailed } : {}),
    async *stream() {},
  };
}

describe("listModelsWithStatus (GET /api/models)", () => {
  it("a list that loads is live, with when it was read", async () => {
    const out = await listModelsWithStatus(provider(async () => [{ id: "m1" }]), () => 1234);
    expect(out).toEqual({ models: [{ id: "m1" }], status: "live", fetchedAt: 1234 });
  });

  it("a listing that throws is an answer with the provider's own message, not a failed request", async () => {
    const out = await listModelsWithStatus(provider(async () => { throw new Error("The security token included in the request is expired"); }));
    expect(out).toEqual({ models: [], status: "error", detail: "The security token included in the request is expired" });
  });

  it("an error with no message still says something", async () => {
    const out = await listModelsWithStatus(provider(async () => { throw new Error(""); }));
    expect(out.detail).toBe("The provider could not list its models.");
  });

  it("a provider that reports its own status is passed through", async () => {
    const own: ModelListResponse = { models: [{ id: "default" }], status: "signed-out", detail: "Run `x login`." };
    const out = await listModelsWithStatus(provider(async () => [], async () => own));
    expect(out).toBe(own);
  });

  it("the metered wrapper the routes use keeps the provider's own status (a CLI sign-out is not 'live')", async () => {
    // Listing is never metered, so the ledger and budget are never touched here.
    const opts = { what: "chat", ledger: {}, budget: {}, prices: () => undefined, estimateUsd: () => 0 } as unknown as Parameters<typeof meterProvider>[1];
    const own: ModelListResponse = { models: [{ id: "default" }], status: "signed-out", detail: "Run `x login`.", command: "x login" };
    expect(await listModelsWithStatus(meterProvider(provider(async () => [{ id: "default" }], async () => own), opts))).toBe(own);
    const plain = await listModelsWithStatus(meterProvider(provider(async () => [{ id: "m" }]), opts), () => 7);
    expect(plain).toEqual({ models: [{ id: "m" }], status: "live", fetchedAt: 7 });
  });
});
