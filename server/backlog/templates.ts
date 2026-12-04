/**
 * server/backlog/templates.ts — built-in project templates for the backlog.
 *
 * "Vault Studio itself" lets the app build itself: the user registers THEIR
 * OWN checkout (a path they choose, ideally a throwaway clone) and gets a
 * project with this repo's verify gate plus a few starter backlog items. No
 * path is baked in. The chosen engine is kiro-cli (the CLI that is proven
 * headless); the user can re-save the project with another engine.
 */
import type { ProjectTemplate } from "../../shared/types.js";

export const PROJECT_TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: "vault-studio",
    name: "Vault Studio itself",
    description:
      "Improve Vault Studio with Vault Studio. Register your own checkout of this repository (a throwaway clone is safest); builds run in a separate worktree and are merged only when you accept them.",
    defaults: {
      baseBranch: "main",
      // `npm ci` in a fresh worktree, then the full unit suite + leak scan.
      setup: ["npm", "ci", "--no-audit", "--no-fund"],
      verify: ["npm", "test"],
      verifyTimeoutSec: 1800,
      allowedPaths: ["server", "web", "shared", "e2e", "docs", "scripts"],
      engine: "kiro-cli",
    },
    seed: [
      {
        title: "Add an End session button to the chat pane header",
        description:
          "Add an 'End session' button to the chat pane header that calls the existing session-end API (POST /api/sessions/:id/end) for the pane's session. Keep the existing header layout; add a unit or e2e test.",
        priority: 80,
      },
      {
        title: "Show the build engine on each build in the CI Engine view",
        description: "Each build row in the CI Engine view should show which engine ran it (build.engine). Add a test.",
        priority: 40,
      },
    ],
  },
];

export function getTemplate(id: string): ProjectTemplate | undefined {
  return PROJECT_TEMPLATES.find((t) => t.id === id);
}
