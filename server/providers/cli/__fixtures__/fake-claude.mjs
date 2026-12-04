// Fake `claude` (Claude Code) for tests: recorded stream-json, `auth status` JSON.
import { runFake } from "./fake-lib.mjs";

await runFake({
  cli: "claude",
  version: "2.1.293 (Claude Code)",
  isAuth: (a) => a[0] === "auth" && a[1] === "status",
  authOut: (ok) =>
    JSON.stringify(ok ? { loggedIn: true, authMethod: "claude.ai", email: "user@example.invalid" } : { loggedIn: false, authMethod: "none" }),
});
