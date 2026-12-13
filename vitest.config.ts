import { defineConfig, configDefaults } from "vitest/config";
import { fileURLToPath } from "node:url";

// Pin a deterministic, non-local timezone before worker processes start so any
// date-dependent logic is exercised away from the developer's own zone. Vitest
// forwards the parent process env to its workers, which read TZ at startup.
if (!process.env.TZ) {
  process.env.TZ = "UTC";
}

export default defineConfig({
  // The .tsx web tests use the automatic JSX runtime (as the app build does),
  // so components need no `import React` in scope.
  esbuild: { jsx: "automatic" },
  // Same "@shared" alias as vite.config.ts, so a web test can import a module
  // that uses it (overhaul G: store.tabs.test.ts drives the real store).
  resolve: { alias: { "@shared": fileURLToPath(new URL("./shared", import.meta.url)) } },
  test: {
    // Node-only server/shared tests. No DOM, no network, no AWS creds. The
    // web/src tests are pure helpers or react-dom/server renders, so they run
    // in node too (no jsdom dependency).
    environment: "node",
    // Vitest stubs every CSS import to "" unless it is listed here; the theme
    // contrast test reads the real stylesheet via `styles.css?raw`.
    css: { include: [/styles\.css/] },
    // server/**/*.test.mjs covers the optional built-in Money app (server/money/test),
    // which is plain JavaScript like the rest of server/money.
    include: ["server/**/*.test.ts", "server/**/*.test.mjs", "shared/**/*.test.ts", "web/src/**/*.test.ts", "web/src/**/*.test.tsx"],
    // Vitest and Playwright must never collect each other's files: vitest owns
    // *.test.ts under server/ + shared/, Playwright owns e2e/*.spec.ts. The
    // include list above already scopes vitest, but exclude e2e/ explicitly so
    // a stray *.test.ts there (or Playwright's expect) can never collide.
    exclude: [...configDefaults.exclude, "e2e/**", "**/*.spec.ts"],
    // Windows only: makes os.tmpdir() give the long folder name, not the
    // short one (RUNNER~1), so temp paths compare equal to resolved ones.
    setupFiles: ["server/vitest-setup.ts"],
    // Keep tests hermetic: each file gets a fresh module registry.
    isolate: true,
    // Fail fast if a test accidentally hangs waiting on real I/O.
    testTimeout: 10_000,
    hookTimeout: 10_000,
  },
});
