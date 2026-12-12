# Test results: 2026-10-12

## Release decision: HOLD

The full unit/integration run is not green. Read-only triage of its JSON results found **1,743 passed, 249 failed, 4 skipped, 1,996 total**. Of **181 test files**, 124 passed and 57 failed. The reporter also counts 718 nested suites; that is not the file count.

Evidence: `vault-studio-unit-results.json`, recorded 2026-10-12 03:04:04 to 03:13:27 UTC on Windows. JSON SHA-256: `765da239f62533c0beaa01df84cda125de4eb9d562b73f2517138446c46bf7f2`.

This snapshot predates the later documentation corrections, CSS import adjustment, and navigation-expectation correction. No full-suite rerun was performed for this triage. No clean unchanged baseline was run: **these failures must not all be called pre-existing or harmless platform noise**. Unchanged source alone does not establish unchanged behavior.

### Invocation and scope caveat

The lead records a launch from the parent workspace, with the project selected by `--root`, using installed Node and default plus JSON reporters. The exact complete argv was not recovered; the following preserves the known command shape with generic paths, **not a verified exact replay**. Additional flags and output-option spelling remain unconfirmed.

```bash
"$NODE_EXE" project/node_modules/vitest/vitest.mjs run --root project   --reporter=default --reporter=json   --outputFile=artifacts/vault-studio-unit-results.json
```

Here `project/` is the repository relative to the launch directory, `artifacts/` is a generic output directory, and `NODE_EXE` selects installed Node. Selecting a Vitest root does not prove the process working directory matched the repository. Relative fixture paths are a specific concern below. This was the Vitest run, not evidence that every step of the package test script passed.

## Failure categories

These are mutually exclusive **message-signature buckets**, applied in the order shown, not 249 proven root causes. A failed test can carry additional failure messages.

| Code | Failures | Observed signature / interpretation |
|---|---:|---|
| S | 107 | Symlink creation rejected with EPERM. Many tests stopped before their security assertion; this is missing coverage, not a passing security result. |
| M | 17 | File mode expected 0600 but observed 0666, represented as 384 versus 438 or octal strings. Windows permissions need separate verification. |
| C | 28 | CLI build fixture reported not installed. Shared fake launchers are extensionless POSIX shell scripts (`server/providers/cli/testing.ts:30-36`). |
| P | 18 | Other permission-denied errors: 17 memory-test directory cleanups and one service/log-tail case. Memory stacks point to teardown at `server/memory/memory.test.ts:61`. |
| O | 79 | Other assertions/errors, including shell availability, path/case assumptions, timeouts, navigation drift and unresolved behavior. Not classified as platform-only. |
| **Total** | **249** | All failures retained. |

The 28 skill-import failures and 27 file-browser failures are all S signatures; fixture setup can cascade across a file. Other O failures include missing shell utilities, empty CLI output/missing fixture artifacts, Unix process-group assumptions, permission-fault injection using chmod, path separator differences and Linux-case expectations executed on a Windows filesystem. These explain plausible mechanisms, not a clean-baseline result.

## Changed-area checks and suspicious failures

- **Navigation regression:** `web/src/lib/wave7.test.ts:17` still expected the old grouped navigation membership. This is directly associated with the UI navigation changes. That expectation was subsequently corrected and its file passed; this historical snapshot still contains its failure.
- **Truthful setup and plugin changes passed their targeted assertions in the full JSON:** schema/sample defaults, fresh unconfigured state, mock never ready even with a saved test, no automatically registered example panel, and isolated plugin CSP. The setup completion test instead failed on its 0600 assertion (`server/setup.test.ts:94`). Plugin API tests passed 12/12 and provider registry tests passed 6/6. This narrows suspicion but does not prove no wider regression.
- **Security-related Windows root validation mismatch:** the Site Decoder settings test returned 200 instead of 400 for the root-directory setting (`server/slacker.test.ts:103`). Earlier shell-name checks passed; the test title alone is misleading. `server/slacker.ts:657-659` compares a resolved path with the root of the unresolved input, which differs for a drive-relative root spelling on Windows. This was a real validation defect, not merely a missing utility. It was subsequently fixed with fail-before/pass-after regressions; see final verification below.
- **Brain search/rebuild:** two failures returned no search hit / zero projects (`server/brain.test.ts:149-156,182-186`). They use relative fixture roots; `server/brain.ts:252` resolves them against the process working directory. Absolute-fixture scanner tests passed. Check launch-directory behavior before blaming provider defaults.
- **Service probe environmental coupling:** `server/services.test.ts:122-138` assumes every configured port is offline, including fixed port 8080; one was online. Host/URL rejection assertions preceding that assertion passed. Port occupancy is plausible but was not independently measured.
- **Userscript accepted-build timeout:** `server/userscripts.test.ts` timed out after 10 seconds while testing automatic registration of an accepted build. No established root cause; do not increase the timeout without diagnosing the build/fixture path.
- **Git safety expectation:** `server/cli-run.test.ts:203-204` received the expected refusal status but not the expected reason text. Two `server/wave4-review.test.ts` failures were in the negative-control marker creation, before verifying the protected path. Guard effectiveness is not established by those failed tests.
- **Provider-save preservation test blocked by import construction:** `server/config-api.test.ts:329-331` builds a filesystem path from URL pathname; its failure has a duplicated drive prefix and URL-encoded spaces. The save-preservation behavior was not reached and remains unverified in this test.
- **MCP imports:** four non-symlink failures in `server/mcp/import.test.ts` include display-path separators and object expectations containing source paths. Inspect actual fields before treating a whole-object failure as a merge-order regression.
- **Plugin rollback security coverage:** `server/builds/hardening.test.ts:204-218` removes a fixture directory then attempts a symlink; the final restored-directory check sees ENOENT. A symlink limitation is plausible, but this failed rollback assertion is still unresolved. It is not the removed production example-panel registration.

At triage, the inspected brain, service-test, Site Decoder, userscript-test, CLI-run-test, config-API-test, fake-CLI-fixture, build-hardening-test and MCP-import-test files matched the supplied archive. Site Decoder source/tests were subsequently changed for the root validation fix. That is source provenance only, not a passing baseline or proof of non-regression.

## Failed file summary

Codes refer to the signature table above. Counts sum to 249.

| File | Failed | Signatures |
|---|---:|---|
| `server/auth.test.ts` | 2 | M:1, O:1 |
| `server/brain.test.ts` | 4 | S:2, O:2 |
| `server/catalog.test.ts` | 1 | S:1 |
| `server/cli-run.test.ts` | 7 | O:6, S:1 |
| `server/commands.test.ts` | 3 | O:3 |
| `server/config-api.test.ts` | 2 | M:1, O:1 |
| `server/deck.test.ts` | 1 | S:1 |
| `server/entry.test.ts` | 2 | S:2 |
| `server/folders.test.ts` | 1 | S:1 |
| `server/home-api.test.ts` | 2 | S:2 |
| `server/jarvis.test.ts` | 1 | S:1 |
| `server/learning-protection.test.ts` | 1 | S:1 |
| `server/notes.test.ts` | 4 | S:4 |
| `server/s5-auth.test.ts` | 2 | M:1, O:1 |
| `server/secrets.test.ts` | 2 | M:2 |
| `server/services.test.ts` | 2 | O:1, S:1 |
| `server/sessions-history.test.ts` | 1 | S:1 |
| `server/setup.test.ts` | 1 | M:1 |
| `server/skills-import.test.ts` | 28 | S:28 |
| `server/slacker.test.ts` | 9 | O:8, S:1 |
| `server/userscripts-pack.test.ts` | 1 | S:1 |
| `server/userscripts.test.ts` | 1 | O:1 |
| `server/w3h-parity.test.ts` | 1 | O:1 |
| `server/wave2-hardening.test.ts` | 1 | M:1 |
| `server/wave3-review.test.ts` | 1 | M:1 |
| `server/wave4-review.test.ts` | 3 | O:3 |
| `server/wave6-review.test.ts` | 3 | O:2, P:1 |
| `server/wave7-digests.test.ts` | 2 | S:2 |
| `server/wave7-notes.test.ts` | 5 | S:5 |
| `server/artifacts/artifacts.test.ts` | 3 | S:2, M:1 |
| `server/builds/hardening.test.ts` | 10 | O:6, S:4 |
| `server/builds/runner.test.ts` | 1 | O:1 |
| `server/builds/worktree.test.ts` | 3 | S:3 |
| `server/calendar/calendar.test.ts` | 1 | M:1 |
| `server/capture/capture.test.ts` | 3 | M:3 |
| `server/files/files.test.ts` | 27 | S:27 |
| `server/evolve/skills.test.ts` | 1 | S:1 |
| `server/insights/insights.test.ts` | 1 | S:1 |
| `server/mcp/import.test.ts` | 5 | O:4, S:1 |
| `server/mcp/manager.test.ts` | 1 | M:1 |
| `server/memory/memory.test.ts` | 18 | M:1, P:17 |
| `server/plugins/loader.test.ts` | 5 | S:4, O:1 |
| `server/tools/builtins.test.ts` | 1 | S:1 |
| `server/tools/s5-read-deny.test.ts` | 4 | S:1, O:3 |
| `server/tools/sandbox.test.ts` | 4 | S:3, O:1 |
| `server/usage/budget.test.ts` | 1 | M:1 |
| `server/usage/ledger-integrity.test.ts` | 1 | M:1 |
| `server/builds/engines/cli.test.ts` | 11 | C:10, O:1 |
| `server/providers/cli/api.test.ts` | 2 | O:2 |
| `server/providers/cli/confine.test.ts` | 9 | C:4, O:5 |
| `server/providers/cli/detect.test.ts` | 3 | O:3 |
| `server/providers/cli/mcp-config.test.ts` | 5 | C:3, O:2 |
| `server/providers/cli/own-config.test.ts` | 7 | O:4, C:3 |
| `server/providers/cli/passthrough.test.ts` | 16 | C:8, S:4, O:4 |
| `server/providers/cli/provider.test.ts` | 5 | O:5 |
| `server/providers/cli/spawn.test.ts` | 6 | O:6 |
| `web/src/lib/wave7.test.ts` | 1 | O:1 |

## Earlier separate verification and release gate (historical)

The lead separately reports a successful build, **73 focused UI test passes**, and **one empty-server end-to-end pass**. These are separate runs, may overlap the full-run tests, and must not be added to the 1,743 count or presented as a green full suite. Later navigation corrections require their own focused result; they do not rewrite this snapshot.

Navigation and root validation were subsequently corrected, and native Windows execution is now explicitly held. Remaining before release: restore meaningful symlink, permission, process and rollback security coverage on supported environments; investigate the remaining behavior/timeouts; and obtain a comparable unchanged baseline plus a clean final verification run. Do not silently skip security assertions or claim real-provider connectivity from fixture tests.

Only this report was written during triage. No source/test changes, full-suite rerun, credential changes, installations or deployment were performed.


## Final scoped verification after triage

The historical full-run tables above remain unchanged. The following later runs
were made from the actual project directory using installed Node:

- `tsc -p tsconfig.app.json --noEmit` and `tsc -p tsconfig.web.json --noEmit`: PASS.
- `vite build`: PASS, with the existing large-chunk warning (main bundle over 500 kB).
- Focused Vitest: **109 passed / 10 files**, zero failed. Files: `views.test.ts`,
  `wave7.test.ts`, `theme.test.ts`, `home.test.ts`, `CliEngineRow.test.tsx`,
  `SetupWizard.test.tsx`, `shared/cli-engines.test.ts`, `connections.test.ts`,
  `server/shared.test.ts` and `server/doctor.test.ts`.
- `playwright test -c e2e/playwright.config.ts connections.spec.ts`: **1 passed**.
  On Windows the chromium project uses installed Edge. Covers actual empty server,
  production web bundle, no mock providers/example panels, no implicit CLI probes,
  login guides, invalid AWS-profile rejection, desktop/mobile and light theme.
- Site Decoder filtered settings regression: **4 passed**, 12 not selected. New tests
  reject slash/normalised filesystem roots and relative paths, accept safe absolute
  and tilde paths, and preserve the existing secret-save assertion. The negative
  control failed on root acceptance before the source fix. This specific validation
  defect is fixed; the other Site Decoder execution failures remain unresolved.
- New no-demo setup regression: **2 failed / 9 passed before fix**, then all 11
  setup component tests passed as part of the final focused run. First-run setup
  no longer picks or offers mock. Development fixtures remain separate.
- `node scripts/leak-scan.mjs`: PASS.

The navigation expectation is corrected and its file passes. Native Windows
execution remains on hold. These checks overlap the original suite; do not add
their passes to the full-run count or subtract selected fixes from its failures.
Full provider sign-in and inference remain unverified. No production account,
credential change, billable model request, deployment or publication occurred.
