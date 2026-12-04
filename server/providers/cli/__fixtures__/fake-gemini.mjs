// Fake `gemini` (Gemini CLI) for tests: recorded stream-json. Gemini has no
// auth-status command, so the auth probe never matches (status stays unknown).
import { runFake } from "./fake-lib.mjs";

await runFake({
  cli: "gemini",
  version: "0.63.0",
  isAuth: () => false,
  authOut: () => "",
});
