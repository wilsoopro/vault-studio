/**
 * web/src/components/GetStarted.test.ts — the Home checklist follows the AI
 * tool chosen in setup: which agent CLI its "turn on" step is about, and
 * whether the AWS step is listed at all.
 */
import { describe, expect, it } from "vitest";
import type { PublicConfig } from "../api/client";
import { getStartedToolId, showAwsStep } from "./GetStarted";

type Cfg = Pick<PublicConfig, "providers" | "defaultProvider">;
const cfg = (defaultProvider: string, providers: Record<string, unknown>): Cfg =>
  ({ defaultProvider, providers } as unknown as Cfg);

describe("getStartedToolId", () => {
  it("is the chat default when that is an agent CLI", () => {
    expect(getStartedToolId(cfg("kiro", { kiro: { type: "cli", cli: "kiro" } }))).toBe("kiro");
    expect(getStartedToolId(cfg("antigravity", { antigravity: { type: "cli", cli: "antigravity" } }))).toBe("antigravity");
  });

  it("falls back to Claude Code for an API default or a missing entry", () => {
    expect(getStartedToolId(cfg("bedrock", { bedrock: { type: "bedrock" }, kiro: { type: "cli", cli: "kiro" } }))).toBe("claude");
    expect(getStartedToolId(cfg("gone", {}))).toBe("claude");
  });
});

describe("showAwsStep", () => {
  it("lists the AWS step when chat runs on an API provider", () => {
    expect(showAwsStep(cfg("bedrock", { bedrock: { type: "bedrock" } }))).toBe(true);
    expect(showAwsStep(cfg("gone", {}))).toBe(true);
  });

  it("leaves it out when chat runs on an agent CLI and no AWS profile is set", () => {
    expect(showAwsStep(cfg("kiro", { kiro: { type: "cli", cli: "kiro" }, bedrock: { type: "bedrock" } }))).toBe(false);
  });

  it("keeps it when an AWS profile is already set next to the agent CLI", () => {
    expect(showAwsStep(cfg("kiro", { kiro: { type: "cli", cli: "kiro" }, bedrock: { type: "bedrock", profile: "work" } }))).toBe(true);
  });
});
