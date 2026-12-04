/**
 * shared/slacker-names.ts — the recipe-name rule and the default recipe name
 * for the Slacker tab (edition 3, package A). Shared so the page shows the
 * same name the server would derive when the field is left empty.
 */

/**
 * Recipe / file names that may reach argv or a path: no dots, slashes or
 * spaces, and never a leading "-" (export passes the names as bare argv
 * words after --save-python-mcp, so "-x" / "--help" would read as a flag).
 */
export const RECIPE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

/** A recipe name from the site's host and the goal's first words (lowercase, [a-z0-9_]). */
export function deriveRecipeName(site: string, goal: string): string {
  let host = "site";
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(site) ? site : `https://${site}`).hostname.replace(/^www\./, "");
  } catch {
    /* keep "site" */
  }
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const words = slug(goal).split("_").filter(Boolean).slice(0, 4).join("_");
  const name = [slug(host.split(".").slice(0, -1).join(".") || host), words].filter(Boolean).join("_");
  return (name || "recipe").slice(0, 64).replace(/_+$/, "") || "recipe";
}
