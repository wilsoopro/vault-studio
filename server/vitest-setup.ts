/** server/vitest-setup.ts — runs before each test file (vitest.config.ts setupFiles). */
import { pinRealTmpdirOnWindows } from "./tmp-testing.js";

pinRealTmpdirOnWindows();
