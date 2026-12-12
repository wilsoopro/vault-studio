/**
 * web/src/components/BedrockSignInCard.test.tsx — the AWS Bedrock sign-in
 * card's states, rendered with react-dom/server (node): not signed in, AWS
 * CLI missing or too old, keys saved, a passed test with its model list, and
 * a failed test with its one line and one fix.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { awsCliInstallUrl, AWS_CLI_INSTALL_URL } from "@shared/bedrock";
import { awsSignInLine, bedrockFailure } from "../lib/bedrock-card";
import {
  BedrockSignInCardView,
  credentialsFromFields,
  BEDROCK_CARD_HELP,
  BEDROCK_CARD_TITLE,
  EMPTY_BEDROCK_FIELDS,
  type BedrockSignInCardViewProps,
} from "./BedrockSignInCard";

const noop = (): void => {};
function render(over: Partial<BedrockSignInCardViewProps> = {}): string {
  return renderToStaticMarkup(
    <BedrockSignInCardView
      choice="signin"
      saved="chain"
      cli="ready"
      region="us-east-1"
      fields={EMPTY_BEDROCK_FIELDS}
      onChoice={noop}
      onRegion={noop}
      onField={noop}
      onSignIn={noop}
      onReplace={noop}
      onRemove={noop}
      onTest={noop}
      onModel={noop}
      onPrompt={noop}
      {...over}
    />,
  );
}
// renderToStaticMarkup escapes these; compare against the same escaping.
const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/>/g, "&gt;");
const has = (html: string, testId: string): boolean => html.includes(`data-testid="${testId}"`);

describe("BedrockSignInCardView", () => {
  it("not signed in: title, the pinned help line, three choices in order, Sign in first", () => {
    const html = render();
    expect(html).toContain(BEDROCK_CARD_TITLE);
    expect(BEDROCK_CARD_TITLE).toBe("AWS Bedrock (Claude, Nova, Llama on your AWS account)");
    expect(BEDROCK_CARD_HELP).toBe("Get a key: AWS Console > Bedrock > API keys > Create. Or press Sign in with AWS.");
    expect(html).toContain(esc(BEDROCK_CARD_HELP));
    const order = ["bedrock-choice-signin", "bedrock-choice-keys", "bedrock-choice-apikey"].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('data-testid="bedrock-choice-signin" data-selected="true"');
    expect(html).toContain("Recommended");
    expect(has(html, "bedrock-signin")).toBe(true);
    expect(has(html, "bedrock-test")).toBe(true);
    // No result yet, and no paste field on the sign-in choice.
    expect(has(html, "bedrock-test-pass")).toBe(false);
    expect(has(html, "bedrock-test-fail")).toBe(false);
    expect(html).not.toContain("bedrock-field-");
  });

  it("region: a dropdown on the default, and a console link that follows it", () => {
    const html = render({ region: "eu-west-1" });
    expect(html).toMatch(/<option value="eu-west-1" selected="">/);
    expect(html).toContain('href="https://console.aws.amazon.com/bedrock/home?region=eu-west-1"');
    expect(html).toContain("Open Bedrock in the AWS console");
    expect(render()).toMatch(/<option value="us-east-1" selected="">/);
    // A region saved by hand that the list lacks is still shown.
    expect(render({ region: "me-central-1" })).toMatch(/<option value="me-central-1" selected="">/);
  });

  it.each(["missing", "old"] as const)("AWS CLI %s: one Install link in place of the Sign in button", (cli) => {
    const html = render({ cli });
    expect(has(html, `bedrock-cli-${cli}`)).toBe(true);
    expect(html).toContain(`href="${AWS_CLI_INSTALL_URL}"`);
    expect(html.split('data-testid="bedrock-cli-install"').length - 1).toBe(1);
    expect(has(html, "bedrock-signin")).toBe(false);
  });

  it("the Install link is the one for this computer when the page gives it", () => {
    const html = render({ cli: "missing", installUrl: awsCliInstallUrl("Mozilla/5.0 (Windows NT 10.0; Win64; x64)") });
    expect(html).toContain(`href="${AWS_CLI_INSTALL_URL}#install-windows"`);
  });

  it("no sign-in window on this computer: the command to run, grey and copyable, never a red dead end", () => {
    const html = render({ signIn: awsSignInLine({ opened: false, command: "aws login --profile work" }) });
    expect(html).toContain("Run this in your terminal, then press Test connection:");
    expect(html).toMatch(/data-testid="bedrock-signin-command"[^>]*>aws login --profile work</);
    expect(html).not.toContain("var(--danger)");
    // A window that did open shows no command.
    const opened = render({ signIn: awsSignInLine({ opened: true, command: "aws login" }) });
    expect(opened).toContain("A sign-in window opened.");
    expect(has(opened, "bedrock-signin-command")).toBe(false);
  });

  it("saved keys and a model reply use the same icon tick", () => {
    const saved = render({ choice: "keys", saved: "keys" });
    expect(saved).toMatch(/color:var\(--ok\)[^>]*><svg[^]*Saved/);
    expect(saved).not.toContain("✓");
    const models = [{ id: "m1", name: "Model One" }];
    const replied = render({ test: { state: "pass", models }, defaultModel: "m1", prompt: { state: "pass" } });
    expect(replied).toContain("The model replied.");
    expect(replied).not.toContain("✓");
  });

  it("AWS CLI check running: a loading line, no button yet", () => {
    const html = render({ cli: "checking" });
    expect(has(html, "bedrock-cli-checking")).toBe(true);
    expect(has(html, "bedrock-signin")).toBe(false);
  });

  it("paste choices: password fields for the secrets, nothing pre-filled", () => {
    const keys = render({ choice: "keys" });
    expect(keys).toMatch(/data-testid="bedrock-field-accessKeyId" type="text"/);
    expect(keys).toMatch(/data-testid="bedrock-field-secretAccessKey" type="password"/);
    expect(keys).toMatch(/data-testid="bedrock-field-sessionToken" type="password"/);
    expect(has(keys, "bedrock-field-apiKey")).toBe(false);
    const apikey = render({ choice: "apikey" });
    expect(apikey).toMatch(/data-testid="bedrock-field-apiKey" type="password"/);
    expect(has(apikey, "bedrock-field-accessKeyId")).toBe(false);
  });

  it("keys saved: says Saved with Replace and Remove, and shows no field and no value", () => {
    for (const [choice, saved] of [["keys", "keys"], ["apikey", "bearer"]] as const) {
      const html = render({ choice, saved });
      expect(has(html, "bedrock-saved")).toBe(true);
      expect(html).toContain("Saved");
      expect(has(html, "bedrock-replace")).toBe(true);
      expect(has(html, "bedrock-remove")).toBe(true);
      expect(html).not.toContain("bedrock-field-");
    }
    // Replace brings the empty fields back.
    expect(has(render({ choice: "keys", saved: "keys", replacing: true }), "bedrock-field-secretAccessKey")).toBe(true);
    // Sign in with AWS while keys are saved: say so, offer Remove.
    const blocked = render({ choice: "signin", saved: "keys" });
    expect(has(blocked, "bedrock-signin-blocked")).toBe(true);
    expect(has(blocked, "bedrock-signin")).toBe(false);
  });

  it("test running: a loading line and a disabled button", () => {
    const html = render({ test: { state: "running" } });
    expect(has(html, "bedrock-test-running")).toBe(true);
    expect(html).toMatch(/data-testid="bedrock-test" disabled=""/);
  });

  it("test pass: a green tick and a plain list of models by short name, the default ticked", () => {
    const models = [
      { id: "us.anthropic.claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      { id: "amazon.nova-pro-v1:0", name: "Nova Pro" },
    ];
    const html = render({ test: { state: "pass", models }, defaultModel: "amazon.nova-pro-v1:0" });
    expect(has(html, "bedrock-test-pass")).toBe(true);
    // The tick is the Check icon in the theme's colour: no text glyph, no hard-coded colour.
    expect(html).toContain("Connected. 2 models found.");
    expect(html).toMatch(/color:var\(--ok\)[^>]*><svg/);
    expect(html).not.toContain("✓");
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
    expect(html).toContain("Claude Sonnet 4.5");
    expect(html).toContain("Nova Pro");
    expect(html).toMatch(/<input[^>]*data-testid="bedrock-model-amazon\.nova-pro-v1:0"[^>]*checked=""/);
    expect(html).not.toMatch(/<input[^>]*data-testid="bedrock-model-us\.anthropic\.claude-sonnet-4-5"[^>]*checked=""/);
    // A ticked model can be tried with one prompt.
    expect(has(html, "bedrock-prompt")).toBe(true);
    expect(has(render({ test: { state: "pass", models } }), "bedrock-prompt")).toBe(false);
    expect(render({ test: { state: "pass", models: [models[0]!] } })).toContain("1 model found.");
  });

  it("test pass with no models: says what to do next", () => {
    const html = render({ test: { state: "pass", models: [] } });
    expect(has(html, "bedrock-models-empty")).toBe(true);
    expect(has(html, "bedrock-models")).toBe(false);
  });

  it("test fail: one red line and one fix, with the service's words under Details", () => {
    const none = render({ test: { state: "fail", ...bedrockFailure("no-credentials"), detail: "Could not load credentials from any providers" } });
    expect(has(none, "bedrock-test-fail")).toBe(true);
    expect(none).toContain("No credentials found. Press Sign in with AWS or paste keys.");
    expect(none).toMatch(/<button[^>]*data-testid="bedrock-test-fail-fix"[^>]*>Sign in with AWS<\/button>/);
    expect(none).toContain("<summary>Details</summary>Could not load credentials from any providers");
    expect(has(none, "bedrock-test-pass")).toBe(false);

    const region = render({ test: { state: "fail", ...bedrockFailure("region") } });
    expect(region).toContain("Pick another region.");
    expect(has(region, "bedrock-test-fail-fix")).toBe(false);
    expect(region).not.toContain("<summary>");
  });

  it("prompt fail on a model that is not enabled: the line and the Bedrock link", () => {
    const models = [{ id: "us.anthropic.claude-sonnet-4-5", name: "Claude Sonnet 4.5" }];
    const failure = bedrockFailure("model-access", { region: "us-east-1", model: models[0]!.id });
    const html = render({ test: { state: "pass", models }, defaultModel: models[0]!.id, prompt: { state: "fail", ...failure } });
    expect(html).toContain("Model not enabled in this region. Open Bedrock to turn it on.");
    expect(html).toMatch(/<a data-testid="bedrock-prompt-fail-fix" href="https:\/\/console\.aws\.amazon\.com\/bedrock\/home#\/providers\/anthropic"/);
    expect(has(render({ test: { state: "pass", models }, defaultModel: models[0]!.id, prompt: { state: "pass" } }), "bedrock-prompt-pass")).toBe(true);
  });

  it("every control's help line is twelve words or fewer", () => {
    for (const html of [render(), render({ choice: "keys" }), render({ choice: "apikey" }), render({ cli: "missing" })]) {
      const notes = [...html.matchAll(/<span class="vs-setup-note"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]!);
      expect(notes.length).toBeGreaterThan(3);
      for (const n of notes) expect(n.trim().split(/\s+/).length).toBeLessThanOrEqual(12);
    }
  });

  it("shows a heading only when given one", () => {
    expect(render({ heading: "Add AWS Bedrock" })).toContain("Add AWS Bedrock");
    expect(has(render(), "bedrock-card-heading")).toBe(false);
  });
});

describe("credentialsFromFields", () => {
  const f = { ...EMPTY_BEDROCK_FIELDS };
  it("needs both access keys, trims them, and adds a session token only when given", () => {
    expect(credentialsFromFields("keys", { ...f, accessKeyId: "ID" })).toBeUndefined();
    expect(credentialsFromFields("keys", { ...f, accessKeyId: " ID ", secretAccessKey: " S " })).toEqual({ mode: "keys", accessKeyId: "ID", secretAccessKey: "S" });
    expect(credentialsFromFields("keys", { ...f, accessKeyId: "ID", secretAccessKey: "S", sessionToken: "T" })).toMatchObject({ sessionToken: "T" });
  });
  it("takes a Bedrock API key for that choice only, and nothing for Sign in with AWS", () => {
    expect(credentialsFromFields("apikey", { ...f, apiKey: " K " })).toEqual({ mode: "bearer", apiKey: "K" });
    expect(credentialsFromFields("apikey", f)).toBeUndefined();
    expect(credentialsFromFields("signin", { ...f, apiKey: "K", accessKeyId: "ID", secretAccessKey: "S" })).toBeUndefined();
  });
});
