/**
 * shared/bedrock.ts — facts the AWS Bedrock sign-in card and the server agree
 * on: the region list, how Bedrock is signed in to, the failure codes a test
 * can answer with, the console links, and a model's short name. Pure: no I/O,
 * so the server, the browser and the tests all import it.
 */

/** Regions offered in the card's dropdown. Keep the list here and nowhere else. */
export const BEDROCK_REGIONS = [
  "us-east-1",
  "us-east-2",
  "us-west-2",
  "ca-central-1",
  "sa-east-1",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "eu-central-1",
  "eu-north-1",
  "ap-south-1",
  "ap-southeast-1",
  "ap-southeast-2",
  "ap-northeast-1",
  "ap-northeast-2",
] as const;
export const BEDROCK_DEFAULT_REGION = "us-east-1";

/**
 * How a Bedrock provider signs in:
 *  - "chain": the AWS credential chain (what `aws login` and profiles feed);
 *  - "keys": access keys kept in the private secrets store;
 *  - "bearer": a Bedrock API key kept in the private secrets store.
 */
export type BedrockAuthMode = "chain" | "keys" | "bearer";

/** Why a Bedrock test failed. The UI turns each into one line and one fix. */
export type BedrockErrorCode =
  | "no-credentials"
  | "expired"
  | "unrecognized"
  | "model-access"
  | "access-denied"
  | "region"
  | "unknown";

/** `aws login` (browser sign-in) first shipped in this AWS CLI version. */
export const AWS_LOGIN_MIN_VERSION = "2.32.0";
/** AWS's install page for the AWS CLI (it has a section per operating system). */
export const AWS_CLI_INSTALL_URL = "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html";

/**
 * The install link for the computer the page runs on: the Windows section on
 * Windows, the top of the page (where the Linux and macOS steps start) on
 * anything else. `userAgent` is the browser's; unknown reads as "not Windows".
 */
export function awsCliInstallUrl(userAgent: string | undefined): string {
  return /Windows|Win32|Win64/i.test(userAgent ?? "") ? `${AWS_CLI_INSTALL_URL}#install-windows` : AWS_CLI_INSTALL_URL;
}
/** First-time-use form for Anthropic models (AWS asks for it once per account). */
export const BEDROCK_ANTHROPIC_FORM_URL = "https://console.aws.amazon.com/bedrock/home#/providers/anthropic";

/** The Bedrock console, opened on `region`. */
export function bedrockConsoleUrl(region: string | undefined): string {
  const r = region && /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/.test(region) ? region : BEDROCK_DEFAULT_REGION;
  return `https://console.aws.amazon.com/bedrock/home?region=${r}`;
}

/**
 * Is this AWS CLI new enough for `aws login`? Takes the version as GET
 * /api/tools/aws reports it ("aws-cli/2.33.1") or bare ("2.33.1").
 */
export function awsCliSupportsLogin(version: string | undefined): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(version ?? "");
  if (!m) return false;
  const have = [Number(m[1]), Number(m[2]), Number(m[3])];
  const need = AWS_LOGIN_MIN_VERSION.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (have[i]! !== need[i]!) return have[i]! > need[i]!;
  }
  return true;
}

/** How many `cause` levels of an error are read. */
const BEDROCK_CAUSE_DEPTH = 5;

/** Name, type, code and message of an error and of every `cause` under it. */
function errorText(err: unknown): string {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; cur && depth < BEDROCK_CAUSE_DEPTH; depth++) {
    const e = cur as { name?: unknown; message?: unknown; __type?: unknown; Code?: unknown; code?: unknown; cause?: unknown };
    for (const v of [e.name, e.__type, e.Code, e.code, e.message]) {
      if (typeof v === "string") parts.push(v);
    }
    cur = e.cause;
  }
  if (parts.length === 0 && typeof err === "string") parts.push(err);
  return parts.join(" ");
}

/**
 * Classify a Bedrock failure. An error that wraps another (`cause`) is judged
 * by the innermost one, because the wrapper's own words ("appear expired or
 * lack permission") describe a guess, not the service's answer.
 */
export function bedrockErrorCode(err: unknown, depth = 0): BedrockErrorCode {
  const cause = (err as { cause?: unknown } | undefined)?.cause;
  // At most 5 levels down, as errorText reads: a cause chain that loops back
  // on itself must not recurse without end.
  if (cause && depth < BEDROCK_CAUSE_DEPTH) return bedrockErrorCode(cause, depth + 1);
  const hay = errorText(err);
  if (/ExpiredToken|TokenExpired|token included in the request is expired|\b(has|is|have) expired\b|session.{0,40}expired|aws (sso )?login/i.test(hay)) {
    return "expired";
  }
  if (/CredentialsProviderError|Could not load credentials|Unable to locate credentials|Could not resolve credentials|No credentials|profile .{0,80}could not be found/i.test(hay)) {
    return "no-credentials";
  }
  if (/UnrecognizedClient|InvalidClientTokenId|InvalidSignature|SignatureDoesNotMatch|IncompleteSignature|security token included in the request is invalid|invalid (api )?key|bearer token/i.test(hay)) {
    return "unrecognized";
  }
  const denied = /AccessDenied|not authorized|Forbidden|UnauthorizedOperation/i.test(hay);
  // "bedrock:ListFoundationModels" also holds the word "model", so match the phrases a model refusal uses.
  if (denied && /access to (the|this) model|model access|use case|bedrock:(Invoke|Converse)/i.test(hay)) return "model-access";
  if (/ValidationException|ResourceNotFound/i.test(hay) && /model/i.test(hay)) return "model-access";
  if (denied) return "access-denied";
  if (/ENOTFOUND|EAI_AGAIN|UnknownEndpoint|Region is missing|InvalidRegion|Could not connect to the endpoint|not a valid region/i.test(hay)) {
    return "region";
  }
  return "unknown";
}

/** Geography words an inference profile name starts with ("US Anthropic Claude ..."). */
const GEO_PREFIX = /^(US-GOV|US|EU|APAC|AU|JP|CA|GLOBAL)\s+/i;
/** Vendor words dropped from a model name, longest first. */
const VENDOR_PREFIX = /^(Anthropic|Amazon|Meta|Mistral AI|Mistral|Cohere|AI21 Labs|AI21|DeepSeek|OpenAI|Writer|Stability AI|TwelveLabs|Qwen|Google|NVIDIA|MiniMax|Moonshot AI)\s+/i;

/**
 * A model's short name for the card's list: "US Anthropic Claude Sonnet 4.5"
 * reads "Claude Sonnet 4.5", "Amazon Nova Pro" reads "Nova Pro". A label that
 * is only an id is returned as it is.
 */
export function friendlyBedrockModelName(label: string | undefined, id: string): string {
  const raw = (label ?? "").trim() || id;
  const short = raw.replace(GEO_PREFIX, "").replace(VENDOR_PREFIX, "").trim();
  return short || raw;
}

/** Does this model id or name belong to Anthropic (the vendor with a first-use form)? */
export function isAnthropicModel(idOrName: string | undefined): boolean {
  return /anthropic|claude/i.test(idOrName ?? "");
}
