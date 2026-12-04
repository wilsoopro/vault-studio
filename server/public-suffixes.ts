/**
 * server/public-suffixes.ts — the ONE list of shared platform domains (wave 3
 * review 2, MINOR 2), used by:
 *  - the capture sanitiser (server/capture/sanitize.ts siteKey): a subdomain
 *    of one of these names a customer or a person, so only the platform is
 *    stored ("acme-corp.slack.com" -> "slack.com");
 *  - the userscripts guard (server/userscripts.ts): a "*." match on one of
 *    these runs on every customer of that platform, so it is refused.
 *
 * Not a full public-suffix list (that is a large, changing data file); it
 * covers the shared hosting and SaaS platforms a userscript is likely to
 * target. Anything under amazonaws.com is treated as shared at every depth
 * (s3, execute-api, elb, … all put one customer per subdomain).
 */

/** Platforms where every subdomain is a customer or a person. */
export const MULTI_TENANT_DOMAINS: ReadonlySet<string> = new Set([
  "slack.com",
  "atlassian.net",
  "github.io",
  "gitlab.io",
  "zendesk.com",
  "freshdesk.com",
  "service-now.com",
  "salesforce.com",
  "force.com",
  "sharepoint.com",
  "notion.site",
  "myshopify.com",
  "herokuapp.com",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "workers.dev",
  "web.app",
  "firebaseapp.com",
  "appspot.com",
  "monday.com",
  "zoom.us",
  "webex.com",
  "okta.com",
  "box.com",
  "myworkday.com",
  "visualstudio.com",
  "azurewebsites.net",
  "cloudapp.net",
  "blob.core.windows.net",
  "amazonaws.com",
  "cloudfront.net",
  "substack.com",
  "medium.com",
  "wordpress.com",
  "blogspot.com",
  "glitch.me",
  "onrender.com",
  "fly.dev",
]);

/** Common two-label public suffixes, so "acme.example.co.uk" reduces to "example.co.uk" (not "co.uk"). */
export const TWO_LABEL_SUFFIXES: ReadonlySet<string> = new Set(
  "co.uk org.uk ac.uk gov.uk me.uk com.au net.au org.au edu.au co.nz org.nz co.jp ne.jp com.br com.mx co.za com.sg com.hk co.in co.kr com.tr com.cn".split(" "),
);

/** The shared platform `host` is, or lies under, when it is one (longest match), else undefined. */
export function sharedPlatformOf(host: string): string | undefined {
  const h = host.toLowerCase();
  let best: string | undefined;
  for (const d of MULTI_TENANT_DOMAINS) {
    if ((h === d || h.endsWith(`.${d}`)) && (!best || d.length > best.length)) best = d;
  }
  return best;
}

/**
 * True when a "*." wildcard on `host` would cover a whole shared platform or
 * public suffix: the platform itself, a two-label suffix, or anything under
 * amazonaws.com (one customer per subdomain at every depth).
 */
export function isSharedWildcardBase(host: string): boolean {
  const h = host.toLowerCase();
  if (TWO_LABEL_SUFFIXES.has(h) || MULTI_TENANT_DOMAINS.has(h)) return true;
  return h === "amazonaws.com" || h.endsWith(".amazonaws.com");
}
