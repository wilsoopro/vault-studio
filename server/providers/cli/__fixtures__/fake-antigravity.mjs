// Fake `agy` (Antigravity CLI) for tests: replays stream-json recordings shaped
// like the official headless documentation (antigravity.text/error.ndjson).
// The auth probe is the zero-turn `-p /quota` query the adapter uses.
import { runFake } from "./fake-lib.mjs";

await runFake({
  cli: "antigravity",
  version: "agy 1.4.12",
  isAuth: (a) => a[0] === "-p" && a[1] === "/quota",
  authOut: (ok) => (ok ? '{"plan":"fixture","quota":{"remaining":"plenty"}}' : "error: authentication required. Run `agy` and sign in with Google."),
});
