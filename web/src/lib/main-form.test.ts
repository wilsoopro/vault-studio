/**
 * web/src/lib/main-form.test.ts — the main Settings form's values: a stored
 * config that changes under unsaved edits is merged, never re-seeded over
 * them, and the AWS profile autofill never makes a fresh form "unsaved".
 */
import { describe, expect, it } from "vitest";
import type { PublicConfig } from "../api/client";
import { fillAwsProfiles, mainFormFromConfig, mergeMainForm, type MainFormValues } from "./main-form";
import { mainFormDirty } from "./settings-layout";

const base: MainFormValues = {
  providers: { bedrock: { type: "bedrock", region: "us-east-1" }, local: { type: "openai-compatible", baseURL: "http://localhost:1234/v1" } },
  defaultProvider: "local",
  defaultModel: "m1",
  approvalDefault: "ask",
  modelPrices: { m1: { inputPerMTok: 1, outputPerMTok: 2 } },
};

describe("mergeMainForm", () => {
  it("with nothing edited the form becomes the new stored config", () => {
    const next: MainFormValues = { ...base, defaultProvider: "bedrock", defaultModel: "nova" };
    expect(mergeMainForm(base, base, next)).toEqual(next);
  });

  it("a sibling save while the form is dirty keeps every edit and takes every untouched field", () => {
    // The user changed the safety level and the local provider's address ...
    const current: MainFormValues = {
      ...base,
      approvalDefault: "trust-reads",
      providers: { ...base.providers, local: { type: "openai-compatible", baseURL: "http://localhost:9999/v1" } },
    };
    // ... then the AWS Bedrock card saved a region and made its model the default.
    const next: MainFormValues = {
      ...base,
      providers: { ...base.providers, bedrock: { type: "bedrock", region: "eu-west-1" } },
      defaultProvider: "bedrock",
      defaultModel: "nova",
    };
    const merged = mergeMainForm(base, current, next);
    expect(merged).toEqual({
      providers: { bedrock: { type: "bedrock", region: "eu-west-1" }, local: { type: "openai-compatible", baseURL: "http://localhost:9999/v1" } },
      defaultProvider: "bedrock",
      defaultModel: "nova",
      approvalDefault: "trust-reads",
      modelPrices: base.modelPrices,
    });
    // Still unsaved against the new baseline: only the user's two edits.
    expect(mainFormDirty(next, merged)).toBe(true);
    expect(mainFormDirty(next, { ...merged, approvalDefault: "ask", providers: next.providers })).toBe(false);
  });

  it("one provider edited in two places is merged field by field; the user's field wins", () => {
    const current: MainFormValues = { ...base, providers: { ...base.providers, bedrock: { type: "bedrock", region: "us-east-1", profile: "work" } } };
    const next: MainFormValues = { ...base, providers: { ...base.providers, bedrock: { type: "bedrock", region: "ap-southeast-2" } } };
    expect(mergeMainForm(base, current, next).providers["bedrock"]).toEqual({ type: "bedrock", region: "ap-southeast-2", profile: "work" });
    const clash: MainFormValues = { ...base, providers: { ...base.providers, bedrock: { type: "bedrock", region: "us-west-2" } } };
    expect(mergeMainForm(base, clash, next).providers["bedrock"]).toEqual({ type: "bedrock", region: "us-west-2" });
  });

  it("a typed key is never dropped, and a provider made elsewhere appears", () => {
    const current: MainFormValues = { ...base, providers: { ...base.providers, local: { ...base.providers["local"]!, apiKey: "typed-key-not-real" } } };
    const next: MainFormValues = { ...base, providers: { ...base.providers, bedrock2: { type: "bedrock", region: "us-east-1" } } };
    const merged = mergeMainForm(base, current, next);
    expect(merged.providers["local"]).toEqual({ type: "openai-compatible", baseURL: "http://localhost:1234/v1", apiKey: "typed-key-not-real" });
    expect(merged.providers["bedrock2"]).toEqual({ type: "bedrock", region: "us-east-1" });
  });

  it("a provider the user added stays; one the user removed stays removed; an untouched one removed elsewhere goes", () => {
    const current: MainFormValues = { ...base, providers: { bedrock: base.providers["bedrock"]!, mine: { type: "mock" } } };
    const next: MainFormValues = { ...base, providers: { local: base.providers["local"]! } };
    expect(Object.keys(mergeMainForm(base, current, next).providers)).toEqual(["mine"]);
  });

  it("model prices merge per model id", () => {
    const current: MainFormValues = { ...base, modelPrices: { m1: { inputPerMTok: 9, outputPerMTok: 9 } } };
    const next: MainFormValues = { ...base, modelPrices: { ...base.modelPrices, m2: { inputPerMTok: 3, outputPerMTok: 4 } } };
    expect(mergeMainForm(base, current, next).modelPrices).toEqual({ m1: { inputPerMTok: 9, outputPerMTok: 9 }, m2: { inputPerMTok: 3, outputPerMTok: 4 } });
  });

  it("a model id that differs only by padding counts as untouched", () => {
    expect(mergeMainForm(base, { ...base, defaultModel: " m1 " }, { ...base, defaultModel: "m2" }).defaultModel).toBe("m2");
  });
});

describe("fillAwsProfiles", () => {
  const providers = { bedrock: { type: "bedrock" }, other: { type: "mock" } };

  it("fills a blank Bedrock profile and its region, and names what it filled", () => {
    const r = fillAwsProfiles(providers, ["default", "my-bedrock"], { "my-bedrock": "eu-west-1" });
    expect(r.filled).toEqual(["bedrock"]);
    expect(r.providers).toEqual({ bedrock: { type: "bedrock", profile: "my-bedrock", region: "eu-west-1" }, other: { type: "mock" } });
  });

  it("leaves typed values alone and returns the same object when there is nothing to fill", () => {
    const typed = { bedrock: { type: "bedrock", profile: "work", region: "us-east-1" } };
    const r = fillAwsProfiles(typed, ["default"], { default: "us-west-2" });
    expect(r.filled).toEqual([]);
    expect(r.providers).toBe(typed);
    expect(fillAwsProfiles(providers, [], {}).providers).toBe(providers);
  });

  it("a fresh open with an AWS config file is clean: the fill goes into the baseline too", () => {
    const config = { providers: { bedrock: { type: "bedrock" } }, defaultProvider: "bedrock", approvalDefault: "ask" } as unknown as PublicConfig;
    const seeded = mainFormFromConfig(config);
    const fill = (v: MainFormValues): MainFormValues => ({ ...v, providers: fillAwsProfiles(v.providers, ["default"], { default: "us-east-1" }).providers });
    const form = fill(seeded);
    // Measured against the raw stored config the untouched form would read as unsaved ...
    expect(mainFormDirty(seeded, form)).toBe(true);
    // ... so the same fill is applied to the baseline, and the form is clean until the user edits.
    expect(mainFormDirty(fill(seeded), form)).toBe(false);
    expect(mainFormDirty(fill(seeded), { ...form, approvalDefault: "trust" })).toBe(true);
  });
});
