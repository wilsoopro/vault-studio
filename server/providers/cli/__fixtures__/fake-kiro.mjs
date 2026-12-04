// Fake `kiro-cli` for tests: replays REAL kiro-cli 2.28.0 stream-json samples
// (kiro.*.ndjson, captured headless and scrubbed of ids/paths); `whoami` probe.
import { runFake } from "./fake-lib.mjs";

await runFake({
  cli: "kiro",
  version: "kiro-cli 2.28.0",
  isAuth: (a) => a[0] === "whoami",
  authOut: (ok) => (ok ? "Logged in as user@example.invalid" : "Not logged in. Run kiro-cli login"),
});
