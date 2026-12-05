// Fake `kiro-cli` for tests: replays REAL kiro-cli 2.28.0 stream-json samples
// (kiro.*.ndjson, captured headless and scrubbed of ids/paths); `whoami` probe.
import { runFake } from "./fake-lib.mjs";

// `chat --list-models --format json`: the model listing (shape captured from
// kiro-cli 3.8.2). FAKE_CLI_STATE=logged-out fails it like the real CLI, and
// FAKE_CLI_PAYLOAD (a model id) swaps the list so a test can tell a fresh
// listing from a remembered one.
if (process.argv.slice(2).includes("--list-models")) {
  if (process.env.FAKE_CLI_STATE === "logged-out") {
    process.stderr.write("Not logged in. Run kiro-cli login\n");
    process.exit(1);
  }
  const only = process.env.FAKE_CLI_PAYLOAD;
  const models = only
    ? [{ model_name: only, model_id: only, rate_multiplier: 1.0, rate_unit: "Credit" }]
    : [
        { model_name: "auto", description: "Chosen by task", model_id: "auto", context_window_tokens: 1000000, rate_multiplier: 1.0, rate_unit: "Credit" },
        { model_name: "fixture-large", description: "A large fixture model", model_id: "fixture-large", context_window_tokens: 1000000, rate_multiplier: 2.0, rate_unit: "Credit" },
      ];
  process.stdout.write(JSON.stringify({ models }) + "\n");
  process.exit(0);
}

await runFake({
  cli: "kiro",
  version: "kiro-cli 2.28.0",
  isAuth: (a) => a[0] === "whoami",
  authOut: (ok) => (ok ? "Logged in as user@example.invalid" : "Not logged in. Run kiro-cli login"),
});
