/**
 * server/fs-deny.ts — the credential / home-dotfile deny list shared by the
 * Files view (server/files/api.ts) and the agent tools' sandbox
 * (server/tools/sandbox.ts), S5 (gap 4).
 *
 * Two kinds of path are refused:
 *  - "credential": sensitivePaths(dataHome, userHome) — ~/.ssh, ~/.aws,
 *    ~/.gnupg, ~/.kiro, kiro-cli's login store, ~/.config/gh and the data
 *    home's guarded files (config, secrets, token, devices, ...);
 *  - "home-dot": any entry under the user home whose FIRST segment below the
 *    home starts with "." (~/.bashrc, ~/.gitconfig, ~/.config/**, ...).
 * Each is matched on the lexical path AND on the real path it lands on once
 * every existing symlink is followed, and case-folded on a case-insensitive
 * filesystem (darwin / win32), so a link or a different spelling does not
 * get round it.
 *
 * `check(p, root)`: when the caller names the workspace root it reached `p`
 * through, an area that CONTAINS that root is not applied inside it — a root
 * the user deliberately configured inside ~/.config/project (or a data home
 * under a dot folder) keeps working. A root that merely contains the home
 * (the case this list exists for) still has ~/.aws refused. The Files view
 * calls it without a root (strict: such a root is listed as protected).
 */
import os from "node:os";
import path from "node:path";
import { isWithin, plannedRealPath } from "./fs-guard.js";
import { sensitivePaths } from "./providers/cli/kiro-agent.js";

export type FsDenyKind = "credential" | "home-dot";

export interface FsDeny {
  /** Why `p` is refused (see the file header), or null when it is not. */
  check(p: string, root?: string): FsDenyKind | null;
}

export interface FsDenyOptions {
  /** The Vault Studio data home (its guarded files are credentials too). */
  dataHome: string | undefined;
  /** The user home whose credential folders and dot entries are refused (default os.homedir()). */
  userHome?: string;
  platform?: NodeJS.Platform;
}

export function createFsDeny(opts: FsDenyOptions): FsDeny {
  const platform = opts.platform ?? process.platform;
  const ci = platform === "darwin" || platform === "win32";
  const fold = (p: string): string => (ci ? p.toLowerCase() : p);
  /** The lexical and the planned-real form of `p`, folded. */
  const forms = (p: string): string[] => [...new Set([fold(path.resolve(p)), fold(plannedRealPath(p))])];
  const home = opts.userHome ?? os.homedir();
  const credentialDirs: string[] = [...new Set(sensitivePaths(opts.dataHome, home).flatMap(forms))];
  const homeForms = forms(home);

  return {
    check(p, root) {
      const pf = forms(p);
      const rf = root === undefined ? [] : forms(root);
      /** True when the configured root itself lies inside `area` (the area is then not applied). */
      const rootInside = (area: string): boolean => rf.some((r) => isWithin(r, area));
      for (const d of credentialDirs) {
        if (pf.some((f) => isWithin(f, d)) && !rootInside(d)) return "credential";
      }
      for (const h of homeForms) {
        for (const f of pf) {
          if (!isWithin(f, h)) continue;
          const first = path.relative(h, f).split(path.sep)[0] ?? "";
          if (first.startsWith(".") && !rootInside(path.join(h, first))) return "home-dot";
        }
      }
      return null;
    },
  };
}
