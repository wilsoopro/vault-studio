# Local preview verification: 2026-10-12

Status: local developer-preview packaging, **release HOLD**.

## Source checks before packaging

- Both TypeScript checks passed; Vite production build passed. Large bundle warnings
  remain. The build was made with Node 24.16.0 on Windows.
- 22 focused assertions passed: 20 route-gate checks and two data-home isolation
  regressions. The allowlist refuses mutations, CLI/model probes, non-reviewed paths
  and unexpected query parameters. An explicit userHome override now reaches the
  file deny guard, avoiding ambient credential-directory metadata probes. A failing
  negative control used an empty fixture home, not real credentials. The normal
  default-home protection remains covered and unchanged.
- Real Edge browser + HTTP smoke test passed against the new read-only launcher:
  empty providers, temporary empty workspace, authentication, exact Host/Origin gate,
  nine blocked read paths, seven blocked write paths, desktop/mobile/light UI,
  no page-script errors or external page requests during the checked flow.
- The test launched from an unrelated working folder and supplied data-home and
  port overrides. The launcher ignored those overrides. Graceful parent-controlled
  shutdown removed its temporary state. Forced termination cleanup is not guaranteed.
- Source leak scanner passed. This is pattern-based screening, not a security or
  ownership certification. Raw logs with local filesystem paths are not distributed.

The initial smoke test correctly failed because the core sandbox requires at least
one workspace root. The preview now creates an empty workspace inside its own fresh
state folder. It does not grant access to the user's folders. The corrected smoke
test passed. No production sandbox behavior was weakened.

## Package boundary

Source, tests, built UI, public docs and supplied LICENSE/NOTICE are included.
Legacy fixture screenshots are excluded; only the five real empty-state audit
screenshots are retained. Test fixtures remain isolated source inputs and are never
loaded by the preview. Source maps are omitted from the ZIP; rebuild locally to
regenerate them. Installed dependencies, real user state, raw logs and private
project journals are excluded.

`PACKAGE-MANIFEST.json` lists file hashes. The ZIP checksum and extracted-package
verification receipt are supplied alongside the ZIP, because they refer to the
finished archive. Do not mistake the source smoke result above for that receipt.

## Scope limits retained

The historical full suite remains **1,743 passed / 249 failed / 4 skipped**; no final
full-suite rerun. No live provider login/inference, AWS access grant, full-app upload,
CLI execution or MCP session was tested by this packaging pass. Native Windows
execution and security limitations remain. Linux/macOS launcher paths were not
executed on this Windows machine. Full-app launch remains separate and opt-in.

No account setup, deployment or publication was performed. Open-source publication
still requires ownership, licence and policy review.
