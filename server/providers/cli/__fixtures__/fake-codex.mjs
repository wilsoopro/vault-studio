// Fake `codex` (OpenAI Codex CLI) for tests: recorded `exec --json`, `login status`.
import { runFake } from "./fake-lib.mjs";

await runFake({
  cli: "codex",
  version: "codex-cli 0.161.0",
  isAuth: (a) => a[0] === "login" && a[1] === "status",
  authOut: (ok) => (ok ? "Logged in using ChatGPT (user@example.invalid)" : "Not logged in"),
});
