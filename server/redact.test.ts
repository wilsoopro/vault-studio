/**
 * server/redact.test.ts — the shared redactor used by the whole learning system
 * (lessons, observations, exports, logs). Nothing with a secret must reach disk.
 *
 * Probe secrets are assembled from parts at runtime so THIS source file never
 * contains a forbidden literal (the repo-wide leak-scan reads test files too).
 */
import { describe, it, expect } from "vitest";
import { redactString, redactValue, summarizeForStorage, REDACTED } from "./redact.js";

// Assembled probes — each only becomes "secret-shaped" once joined at runtime.
const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP"; // AKIA + 16 chars
const TEMP_KEY = "ASIA" + "ABCDEFGHIJKLMNOP";
const ACCOUNT = "4444" + "55556666"; // 12 digits once joined
const HEX_TOKEN = "a1b2c3d4".repeat(8); // 64 hex chars (login-token shaped)
const LOGIN_TOKEN = "f00dbabe".repeat(8); // an explicit caller-supplied secret

describe("redactString", () => {
  it("redacts an AWS access-key id and a temporary key id", () => {
    expect(redactString(`key=${AWS_KEY}`)).not.toContain(AWS_KEY);
    expect(redactString(`key=${TEMP_KEY}`)).not.toContain(TEMP_KEY);
  });

  it("redacts a Bearer credential but keeps the scheme", () => {
    const out = redactString(`Authorization: Bearer ${HEX_TOKEN}`);
    expect(out).not.toContain(HEX_TOKEN);
    expect(out).toContain("Bearer");
    expect(out).toContain(REDACTED);
  });

  it("redacts a 12-digit account id", () => {
    expect(redactString(`acct ${ACCOUNT} here`)).not.toContain(ACCOUNT);
  });

  it("redacts a long hex blob (session token / webhook secret)", () => {
    expect(redactString(`t=${HEX_TOKEN}`)).not.toContain(HEX_TOKEN);
  });

  it("redacts caller-supplied literal secrets wherever they appear", () => {
    const out = redactString(`the login token is ${LOGIN_TOKEN}!`, { secrets: [LOGIN_TOKEN] });
    expect(out).not.toContain(LOGIN_TOKEN);
  });

  it("leaves ordinary text untouched", () => {
    expect(redactString("prefer tabs over spaces in Makefiles")).toBe("prefer tabs over spaces in Makefiles");
  });
});

describe("redactValue", () => {
  it("redacts the value of any secret-named field, keeps other fields", () => {
    const out = redactValue({
      authorization: "Bearer xyz",
      password: "hunter2",
      apiKey: "sk-live-123",
      secretHash: "deadbeef",
      sessionToken: "abc",
      keep: "visible",
      nested: { client_secret: "s", note: "fine" },
    }) as Record<string, unknown>;
    expect(out.authorization).toBe(REDACTED);
    expect(out.password).toBe(REDACTED);
    expect(out.apiKey).toBe(REDACTED);
    expect(out.secretHash).toBe(REDACTED);
    expect(out.sessionToken).toBe(REDACTED);
    expect(out.keep).toBe("visible");
    expect((out.nested as Record<string, unknown>).client_secret).toBe(REDACTED);
    expect((out.nested as Record<string, unknown>).note).toBe("fine");
  });

  it("redacts secret-shaped strings inside arrays and nested objects", () => {
    const out = redactValue({ items: [`use ${AWS_KEY} to auth`, { deep: `id ${ACCOUNT}` }] });
    const text = JSON.stringify(out);
    expect(text).not.toContain(AWS_KEY);
    expect(text).not.toContain(ACCOUNT);
  });

  it("redacts a 12-digit account id stored as a number", () => {
    const out = redactValue({ accountId: Number(ACCOUNT) }) as Record<string, unknown>;
    expect(out.accountId).toBe(REDACTED);
  });
});

describe("summarizeForStorage", () => {
  it("redacts a tool-arg object so no secret substring survives (never reaches disk)", () => {
    const toolArg = {
      url: "https://example.test/api",
      headers: { Authorization: `Bearer ${HEX_TOKEN}` },
      body: `aws_access_key_id=${AWS_KEY}`,
      note: "harmless",
    };
    const text = summarizeForStorage(toolArg, { secrets: [LOGIN_TOKEN] });
    expect(text).not.toContain(HEX_TOKEN);
    expect(text).not.toContain(AWS_KEY);
    expect(text).toContain("harmless");
  });

  it("size-caps a large value", () => {
    const big = { note: "x".repeat(5000) };
    const text = summarizeForStorage(big, { maxLen: 200 });
    expect(text.length).toBeLessThan(400);
    expect(text).toMatch(/truncated/);
  });
});

/* Fix round F1 (m1): the provider-token shapes the review listed. Probes are
 * assembled at runtime like the ones above. */
describe("redactString: provider token patterns (fix round F1, m1)", () => {
  const probes: Record<string, string> = {
    anthropic: "sk-ant-" + "api03-" + "Ab1".repeat(10),
    openai: "sk-" + "proj-" + "Zx9".repeat(12),
    githubClassic: "ghp" + "_" + "a1B2c3D4e5".repeat(4).slice(0, 36),
    githubFineGrained: "github" + "_pat_" + "11ABCDEFG0" + "x".repeat(40),
    slackBot: "xox" + "b-" + "1234567" + "89012-abcdefABCDEF",
    slackUser: "xox" + "p-" + "abcdef-123456-ABCDEF",
    googleApi: "AIza" + "Sy" + "B".repeat(33),
    googleOauthSecret: "GOCSPX" + "-" + "q".repeat(28),
  };
  for (const [name, probe] of Object.entries(probes)) {
    it(`redacts a ${name} token`, () => {
      const out = redactString(`before ${probe} after`);
      expect(out).not.toContain(probe);
      expect(out).toBe(`before ${REDACTED} after`);
    });
  }

  it("redacts a 40-char AWS secret access key after its name, keeping the name", () => {
    const secret = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYEXAMPLEKEY";
    expect(secret).toHaveLength(40);
    for (const sep of ["=", " = ", ": ", ":"]) {
      const out = redactString(`aws_secret_access_key${sep}${secret}`);
      expect(out).not.toContain(secret);
      expect(out).toContain("aws_secret_access_key");
    }
    expect(redactString(`AWS_SECRET_ACCESS_KEY="${secret}"`)).not.toContain(secret);
  });

  it("leaves ordinary prose and short sk- words alone", () => {
    const text = "the task-runner uses sk-learn and a risk-free disk-image; AIza is a name";
    expect(redactString(text)).toBe(text);
  });

  it("accepts a LIVE secret list (a function read on every call)", () => {
    const live: string[] = [];
    const opts = { secrets: () => live };
    expect(redactString("value-abcdef", opts)).toBe("value-abcdef");
    live.push("value-abcdef");
    expect(redactString("value-abcdef", opts)).toBe(REDACTED);
  });
});

/* VS-M2: secrets that only a free-text NAME=value / NAME: value form, a CLI
 * flag, a URL, a PEM block or a JWT reveals. Probes are assembled at runtime. */
describe("VS-M2: free-text secret forms", () => {
  const PW = "hunter2" + "hunter2";
  const TOK = "abcd1234" + "efgh";

  it("AT: summarizeForStorage drops NAME=value and NAME: value secrets", () => {
    const out = summarizeForStorage(`DB_PASSWORD=${PW}\nAPI_TOKEN: ${TOK}`);
    expect(out).not.toContain(PW);
    expect(out).not.toContain(TOK);
    expect(out).toContain("DB_PASSWORD");
    expect(out).toContain("API_TOKEN");
  });

  it("covers every secret-named key family, any prefix, any case", () => {
    const keys = [
      "password", "DB_PASSWD", "pwd", "client_secret", "GITHUB_TOKEN", "api_key", "API-KEY", "apikey",
      "AWS_ACCESS_KEY", "private_key", "db_credential", "auth", "X_AUTH", "Mail.Password",
    ];
    for (const k of keys) {
      for (const sep of ["=", " = ", ": ", ":", '="', "='"]) {
        const quote = sep.endsWith('"') ? '"' : sep.endsWith("'") ? "'" : "";
        const out = redactString(`${k}${sep}${PW}${quote} next`);
        expect(out, `${k}${sep}`).not.toContain(PW);
        expect(out, `${k}${sep}`).toContain(k);
        expect(out, `${k}${sep}`).toContain("next");
      }
    }
  });

  it("removes a quoted value that contains spaces", () => {
    const out = redactString(`password: "correct horse battery"`);
    expect(out).not.toMatch(/horse|battery/);
  });

  it("redacts a JSON-serialised NAME=value without breaking the JSON", () => {
    const text = summarizeForStorage({ content: `DB_PASSWORD=${PW}\nother=fine` });
    expect(text).not.toContain(PW);
    expect(() => JSON.parse(text)).not.toThrow();
    expect(text).toContain("other=fine");
  });

  it("does not redact ordinary prose that names a secret without a value", () => {
    for (const text of [
      "open the password reset page",
      "rotate the API token weekly",
      "the author: Jane wrote it",
      "input_tokens: 512 and max_tokens=4096",
    ]) {
      expect(redactString(text)).toBe(text);
    }
  });

  it("redacts mysql -pVALUE, --password=VALUE and --password VALUE", () => {
    const cmd1 = redactString(`mysql -u root -p${PW} -h db`);
    expect(cmd1).not.toContain(PW);
    expect(cmd1).toContain("-h db");
    expect(redactString(`mysqldump --password=${PW} app`)).not.toContain(PW);
    expect(redactString(`psql --password ${PW} app`)).not.toContain(PW);
  });

  it("leaves -p flags of other commands alone (ports, parents)", () => {
    const text = "ssh -p2222 host && mkdir -p /tmp/x && mysql -P3306 -p";
    expect(redactString(text)).toBe(text);
  });

  it("redacts the password in URL userinfo, keeping scheme, user and host", () => {
    const out = redactString(`postgres://app:${PW}@db.example.test:5432/main`);
    expect(out).not.toContain(PW);
    expect(out).toContain("postgres://app:");
    expect(out).toContain("@db.example.test:5432/main");
  });

  it("redacts a whole PEM private-key block, even when truncated before END", () => {
    const body = "MIIEow" + "IBAAKCAQEA".repeat(6);
    const pem = ["-----BEGIN RSA PRIVATE" + " KEY-----", body, body, "-----END RSA PRIVATE" + " KEY-----"].join("\n");
    const out = redactString(`key:\n${pem}\ndone`);
    expect(out).not.toContain(body);
    expect(out).not.toContain("BEGIN RSA");
    expect(out).toContain("done");
    const cut = redactString(pem.slice(0, 80));
    expect(cut).not.toContain("MIIEow");
  });

  it("redacts a JWT", () => {
    const jwt = "eyJ" + "hbGciOiJIUzI1NiJ9" + "." + "eyJ" + "zdWIiOiIxMjM0In0" + "." + "dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const out = redactString(`token ${jwt} end`);
    expect(out).not.toContain(jwt);
    expect(out).not.toContain("hbGciOiJIUzI1NiJ9");
    expect(out).toBe(`token ${REDACTED} end`);
  });

  it("is idempotent on the new forms", () => {
    const once = redactString(`DB_PASSWORD=${PW} postgres://a:${PW}@h`);
    expect(redactString(once)).toBe(once);
  });

  it("redacts BEFORE truncating, so a cut can never leave a recognisable secret fragment", () => {
    // A toJSON payload is invisible to the structural pass and only surfaces as
    // text once serialised. Place an access-key id across the truncation edge:
    // truncating first would leave a 12-char fragment no rule recognises.
    const value = { toJSON: () => "x".repeat(29) + " " + AWS_KEY + " tail" };
    const text = summarizeForStorage(value, { maxLen: 43 });
    expect(text).not.toContain("AKIAABCD");
  });
});

/* Review round 1: names the first VS-M2 rule missed, escaped JSON inside a
 * string, and values that are words rather than credentials. */
describe("review round 1: free-text secret names and values", () => {
  const PW = "hunter2" + "hunter2";

  it("redacts plural and run-together secret names", () => {
    for (const k of ["CLIENT_SECRETS", "GITHUB_TOKENS", "SECRETKEY", "PASSPHRASE", "DB_PASSPHRASE", "MY_PASSWORDS", "APIKEYS"]) {
      const out = redactString(`${k}=${PW} next`);
      expect(out, k).not.toContain(PW);
      expect(out, k).toContain(k);
      expect(out, k).toContain("next");
    }
  });

  it("redacts a password inside escaped JSON carried in a string", () => {
    const inner = JSON.stringify({ password: PW, user: "app" });
    const out = summarizeForStorage({ body: inner });
    expect(out).not.toContain(PW);
    expect(out).toContain("app");
    expect(() => JSON.parse(out)).not.toThrow();
    expect(redactString(`{\\"api_key\\":\\"${PW}\\"}`)).not.toContain(PW);
  });

  it("does not redact values that are punctuation or ordinary words", () => {
    for (const text of [
      "Unexpected token: }",
      "SyntaxError: Unexpected token: ]",
      "auth: required",
      "auth: none",
      "token: null",
      "password: true",
      "secret: false",
      "TOKEN=undefined",
      "password: optional",
      "auth: disabled",
      "token: ****",
    ]) {
      expect(redactString(text), text).toBe(text);
    }
  });

  it("still redacts a real value next to a word-like one", () => {
    expect(redactString(`auth: required\npassword: ${PW}`)).toBe(`auth: required\npassword: ${REDACTED}`);
  });
});

/* Review round 2: the round-1 exemptions were too wide for real secrets. */
describe("review round 2: short and all-symbol secrets, escaped JSON with backslashes", () => {
  it("redacts short numeric values under password / pin / otp / secret names", () => {
    for (const text of ["DB_PASSWORD=482913", "pin: 1234", "OTP=987654", "client_secret=42", "passcode: 2580"]) {
      const out = redactString(text);
      expect(out, text).toMatch(/\[redacted\]$/);
    }
  });

  it("redacts all-symbol values under secret names", () => {
    expect(redactString("password=!@#$%^&*")).toBe(`password=${REDACTED}`);
    expect(redactString("secret: }{][")).toBe(`secret: ${REDACTED}`);
  });

  it("keeps a short count under a tokens name readable", () => {
    expect(redactString("max_tokens=512")).toBe("max_tokens=512");
    expect(redactString("input_tokens: 4096")).toBe("input_tokens: 4096");
    expect(redactString("Unexpected token: }")).toBe("Unexpected token: }");
  });

  it("redacts escaped JSON whose value contains escaped backslashes", () => {
    const pw = "a" + "\\\\" + "b" + "Zq9x";
    const text = `{\\"password\\":\\"${pw}\\",\\"user\\":\\"app\\"}`;
    const out = redactString(text);
    expect(out).not.toContain("Zq9x");
    expect(out).toContain('\\"user\\":\\"app\\"');
    // Through the storage path too: the outer JSON stays valid.
    const stored = summarizeForStorage({ body: JSON.stringify({ password: "a\\b" + "Zq9x", user: "app" }) });
    expect(stored).not.toContain("Zq9x");
    expect(() => JSON.parse(stored)).not.toThrow();
  });
});

describe("review round 3: the token exemption needs a pure token name", () => {
  it("redacts a short value when the name also says secret / auth / password / pin", () => {
    for (const text of ["secret_token=42", "SECRET_TOKEN: 1234", "auth_token=7", "secretToken=99", "password_tokens=5", "pin_token: }"]) {
      expect(redactString(text), text).toMatch(/\[redacted\]$/);
    }
  });

  it("keeps a count under a plain token name readable", () => {
    for (const text of ["max_tokens=512", "input_tokens: 4096", "maxTokens=256", "Unexpected token: }"]) {
      expect(redactString(text), text).toBe(text);
    }
  });
});
