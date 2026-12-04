/**
 * server/specs/agent.ts — the built-in `spec` agent's system prompt, made
 * from server/specs/spec-workflow.source.md when the agents are loaded.
 *
 * The source is the KiroCrew spec-workflow skill. Here it is used verbatim as
 * the method, minus: the YAML frontmatter, and every mention of the
 * "Spec Builder app", "KiroCrew" and a "worker slot" (Vault Studio has none of
 * those). A missing source file gives a short fallback prompt, never a throw,
 * so a broken checkout cannot stop the agent list from loading.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SPEC_AGENT_NAME = "spec";
export const SPEC_WORKFLOW_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "spec-workflow.source.md");

const FALLBACK_PROMPT =
  "You are the Kiro Spec agent. Turn the idea in the seed message into requirements.md, design.md and tasks.md at the exact paths it names, one phase at a time, stopping for the user's review after each file.";

/** Strip the frontmatter and the app-specific wording from the skill text. */
export function specPromptFromSource(src: string): string {
  let text = src.replace(/\r\n/g, "\n");
  // YAML frontmatter: a leading `---` line through the next `---` line.
  text = text.replace(/^---\n[\s\S]*?\n---\n+/, "");
  text = text
    // "the Kiro Spec agent** inside the Spec Builder app. You ..." -> "the Kiro Spec agent**. You ..."
    .replace(/\s+inside (?:the )?Spec Builder app\b/gi, "")
    .replace(/\s+(?:in|for|of) (?:the )?Spec Builder app\b/gi, "")
    .replace(/\b(?:the )?Spec Builder app\b/gi, "the app")
    .replace(/\s+inside (?:a |the )?(?:spec-builder )?worker slot\b/gi, "")
    .replace(/\b(?:a |the )?(?:spec-builder )?worker slots?\b/gi, "the session")
    .replace(/\bKiro ?Crew\b/gi, "the app");
  // The source's "Execution" section describes an in-session autonomous loop
  // this app does not run: here "Start building" queues ONE build on the
  // Builds page from tasks.md, and a human accepts or rejects it there.
  text = text.replace(/\n## Execution \(handoff\)[\s\S]*$/, "\n" + EXECUTION_SECTION);
  return text.trim() + "\n";
}

const EXECUTION_SECTION = `## Execution (handoff)

You do NOT build. When every needed file is approved, the user clicks **Start building**
in the app. That queues ONE build from \`tasks.md\`: a coding engine works in a copy of
\`<WORKING_DIR>\`, the project's own verify command runs, and the result waits on the
Builds page for the user to **Accept** or **Reject**. Nothing is merged on its own.
So \`tasks.md\` must stand alone: a coding agent that has never seen this chat must be
able to carry it out from the file alone.
`;


let cached: { mtimeMs: number; prompt: string } | undefined;

/** The `spec` agent's system prompt (re-read when the source file changes). */
export function loadSpecSystemPrompt(file: string = SPEC_WORKFLOW_SOURCE): string {
  try {
    const st = fs.statSync(file);
    if (file === SPEC_WORKFLOW_SOURCE && cached && cached.mtimeMs === st.mtimeMs) return cached.prompt;
    const prompt = specPromptFromSource(fs.readFileSync(file, "utf8"));
    if (file === SPEC_WORKFLOW_SOURCE) cached = { mtimeMs: st.mtimeMs, prompt };
    return prompt;
  } catch {
    return FALLBACK_PROMPT;
  }
}
