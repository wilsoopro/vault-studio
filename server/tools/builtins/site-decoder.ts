/**
 * server/tools/builtins/site-decoder.ts — the Chat side of Site Decoder.
 *
 * Ask Chat "decode example.com and get the reports table" and the model calls
 * `site_decoder`. It is NOT read-only, so the approval engine shows a card and
 * nothing runs until the human approves (a run costs model calls and opens a
 * headless browser). The run itself is server/slacker.ts runForChat: the same
 * readiness checks, fail-closed audit, one-at-a-time slot and redaction as
 * the Build button. The tool returns the recipe outline (Screens / APIs /
 * Recipe steps / Impact) as text the model can then build on.
 */
import type { Tool } from "../registry.js";

export type SiteDecoderRunner = (body: { site: string; goal: string; recipeName?: string }, signal?: AbortSignal) => Promise<{ ok: boolean; text: string }>;

export function createSiteDecoderTool(runner: SiteDecoderRunner): Tool {
  return {
    name: "site_decoder",
    description:
      "Reverse-engineer a website with the user's Site Decoder (Slacker CLI): map the screens a goal needs, capture the real API calls, " +
      "prove them, save a recipe, and return the recipe outline (screens, APIs, steps, impact). Takes several minutes and needs the user's approval. " +
      "Use when the user asks to decode, reverse-engineer or scrape a site, or to get a recipe/outline for one.",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        site: { type: "string", description: "The site URL, e.g. https://example.com/reports" },
        goal: { type: "string", description: "What the user wants from the site, in plain words" },
        recipeName: { type: "string", description: "Optional recipe name: letters, digits, _ and - (made from the site and goal if omitted)" },
      },
      required: ["site", "goal"],
      additionalProperties: false,
    },
    async run(args, ctx) {
      const site = typeof args["site"] === "string" ? args["site"] : "";
      const goal = typeof args["goal"] === "string" ? args["goal"] : "";
      const recipeName = typeof args["recipeName"] === "string" && args["recipeName"].trim() ? args["recipeName"].trim() : undefined;
      if (!site || !goal) return { result: "site_decoder needs both a site and a goal.", isError: true };
      const r = await runner({ site, goal, ...(recipeName ? { recipeName } : {}) }, ctx.signal);
      return { result: r.text, ...(r.ok ? {} : { isError: true }) };
    },
  };
}
