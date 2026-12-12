import { describe, expect, it } from "vitest";
import {
  awsCliInstallUrl,
  awsCliSupportsLogin,
  AWS_CLI_INSTALL_URL,
  bedrockConsoleUrl,
  bedrockErrorCode,
  friendlyBedrockModelName,
  isAnthropicModel,
  BEDROCK_DEFAULT_REGION,
  BEDROCK_REGIONS,
  type BedrockErrorCode,
} from "./bedrock.js";

/** An error shaped like the AWS SDK's: a `name` plus the service message. */
function sdkError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

describe("bedrockErrorCode", () => {
  const cases: [string, Error, BedrockErrorCode][] = [
    ["no credentials anywhere in the chain", sdkError("CredentialsProviderError", "Could not load credentials from any providers"), "no-credentials"],
    ["a profile that does not exist", sdkError("CredentialsProviderError", "Profile work could not be found in shared credentials file."), "no-credentials"],
    ["an expired session token", sdkError("ExpiredTokenException", "The security token included in the request is expired"), "expired"],
    ["an expired SSO session", sdkError("CredentialsProviderError", "The SSO session associated with this profile has expired. To refresh this SSO session run aws sso login with the corresponding profile."), "expired"],
    ["keys AWS does not recognise", sdkError("UnrecognizedClientException", "The security token included in the request is invalid."), "unrecognized"],
    ["a wrong secret key", sdkError("InvalidSignatureException", "The request signature we calculated does not match the signature you provided."), "unrecognized"],
    ["a model that is not turned on", sdkError("AccessDeniedException", "You don't have access to the model with the specified model ID."), "model-access"],
    ["the Anthropic first-use form not sent", sdkError("ResourceNotFoundException", "Model use case details have not been submitted for this account."), "model-access"],
    ["a model id the region does not have", sdkError("ValidationException", "The provided model identifier is invalid."), "model-access"],
    ["no permission for Bedrock at all", sdkError("AccessDeniedException", "User is not authorized to perform: bedrock:ListFoundationModels"), "access-denied"],
    ["a region with no Bedrock endpoint", sdkError("Error", "getaddrinfo ENOTFOUND bedrock.xx-nowhere-1.amazonaws.com"), "region"],
    ["no region set", sdkError("Error", "Region is missing"), "region"],
    ["anything else", sdkError("ThrottlingException", "Too many requests, please wait."), "unknown"],
  ];
  it.each(cases)("maps %s", (_label, err, code) => {
    expect(bedrockErrorCode(err)).toBe(code);
  });

  it("judges a wrapped error by its cause, not by the wrapper's own words", () => {
    const cause = sdkError("UnrecognizedClientException", "The security token included in the request is invalid.");
    const wrapped = new Error(`credentials appear expired or lack permission. ${cause.message}`, { cause });
    expect(bedrockErrorCode(wrapped)).toBe("unrecognized");
  });

  it("reads at most 5 causes down, so a cause chain that loops back ends", () => {
    const a = sdkError("WrapperError", "outer") as Error & { cause?: unknown };
    const b = sdkError("ExpiredTokenException", "The security token included in the request is expired") as Error & { cause?: unknown };
    a.cause = b;
    b.cause = a;
    expect(bedrockErrorCode(a)).toBe("expired");
    // Far deeper than is read (5 causes down, then 5 levels of text): the innermost error is never reached.
    let deep: Error = sdkError("ExpiredTokenException", "The security token included in the request is expired");
    for (let i = 0; i < 12; i++) deep = new Error(`wrapper ${i}`, { cause: deep });
    expect(bedrockErrorCode(deep)).toBe("unknown");
  });

  it("classifies plain text (a chat test reports only the message)", () => {
    expect(bedrockErrorCode("AccessDeniedException: You don't have access to the model with the specified model ID.")).toBe("model-access");
    expect(bedrockErrorCode(undefined)).toBe("unknown");
  });
});

describe("awsCliSupportsLogin", () => {
  it.each([
    ["aws-cli/2.32.0", true],
    ["aws-cli/2.33.1", true],
    ["3.0.0", true],
    ["aws-cli/2.31.9", false],
    ["aws-cli/1.44.2", false],
    ["", false],
    [undefined, false],
  ])("%s -> %s", (version, want) => {
    expect(awsCliSupportsLogin(version)).toBe(want);
  });
});

describe("friendlyBedrockModelName", () => {
  it.each([
    ["US Anthropic Claude Sonnet 4.5", "us.anthropic.claude-sonnet-4-5", "Claude Sonnet 4.5"],
    ["Global Anthropic Claude Sonnet 4.5", "global.anthropic.claude-sonnet-4-5", "Claude Sonnet 4.5"],
    ["Amazon Nova Pro", "amazon.nova-pro-v1:0", "Nova Pro"],
    ["US Meta Llama 4 Scout", "us.meta.llama4-scout", "Llama 4 Scout"],
    ["Nova Pro", "amazon.nova-pro-v1:0", "Nova Pro"],
    [undefined, "vendor.model-1", "vendor.model-1"],
    ["Anthropic", "anthropic.x", "Anthropic"],
  ])("%s (%s) -> %s", (label, id, want) => {
    expect(friendlyBedrockModelName(label, id)).toBe(want);
  });
});

describe("Bedrock links and regions", () => {
  it("opens the console on the chosen region, falling back to the default for a bad value", () => {
    expect(bedrockConsoleUrl("eu-west-1")).toBe("https://console.aws.amazon.com/bedrock/home?region=eu-west-1");
    expect(bedrockConsoleUrl("x&y=1")).toBe(`https://console.aws.amazon.com/bedrock/home?region=${BEDROCK_DEFAULT_REGION}`);
    expect(bedrockConsoleUrl(undefined)).toContain(BEDROCK_DEFAULT_REGION);
  });
  it("links the AWS CLI install section for the computer the page runs on", () => {
    expect(awsCliInstallUrl("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe(`${AWS_CLI_INSTALL_URL}#install-windows`);
    expect(awsCliInstallUrl("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(AWS_CLI_INSTALL_URL);
    expect(awsCliInstallUrl("Mozilla/5.0 (X11; Linux x86_64)")).toBe(AWS_CLI_INSTALL_URL);
    expect(awsCliInstallUrl(undefined)).toBe(AWS_CLI_INSTALL_URL);
    expect(AWS_CLI_INSTALL_URL).not.toContain("#");
  });
  it("lists the default region first, with no repeats", () => {
    expect(BEDROCK_REGIONS[0]).toBe(BEDROCK_DEFAULT_REGION);
    expect(new Set(BEDROCK_REGIONS).size).toBe(BEDROCK_REGIONS.length);
  });
  it("knows an Anthropic model by id or name", () => {
    expect(isAnthropicModel("us.anthropic.claude-sonnet-4-5")).toBe(true);
    expect(isAnthropicModel("Claude Sonnet 4.5")).toBe(true);
    expect(isAnthropicModel("amazon.nova-pro-v1:0")).toBe(false);
  });
});
