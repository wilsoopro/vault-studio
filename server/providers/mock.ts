/**
 * server/providers/mock.ts — a deterministic provider that needs no credentials
 * and no network. Used by every test and by `defaultProvider: "mock"`.
 *
 * Scripting convention (so tests can drive a full tool round-trip):
 *  - If the last message is a tool result, the model "reads" it and emits a
 *    final text answer (no further tool calls -> the agent loop ends).
 *  - Else if the last user message is `CALL:<tool>:<jsonArgs>` — or ENDS with
 *    such a line after free text, so a test can send "no, don't do that" and
 *    script the fixing tool call in one message — the model emits a single
 *    tool_call for <tool> with those args (the loop runs it, feeds the
 *    result back, and calls stream() again -> the branch above finishes).
 *  - Otherwise the model echoes the user text back as streamed `text` deltas.
 *  - (Round S1) A user message starting `MOCK_ERROR` yields an `error` event.
 *  - (VS-M6) A user message starting `MOCK_ECHO_SYSTEM` replies with the
 *    system prompt the mock was given.
 *  - (Wave 2) A system prompt carrying `BRIEF_TRIAGE_V1` (the Morning brief
 *    triage) gets well-formed triage JSON for the mail in the user turn.
 *  - (Wave 4) A system prompt carrying `PIPELINE_PICK_V1` (the Pipeline pick
 *    agent) lists the candidates, then records the last one listed.
 *  - (Wave 5) A system prompt carrying `MEETING_BRIEF_V1` (the Calendar's
 *    meeting brief) gets a fixed markdown prep brief.
 *  - (Wave 7) A system prompt carrying `SLACK_DIGEST_V1` (the Slack digest)
 *    gets two fixed bullet lines counting the messages and channels.
 *  - A system prompt carrying `JARVIS_ASSIST_V1` (JARVIS's understanding
 *    tier) gets JSON naming the listed command whose NAME words appear in the
 *    request (two or more names joined by "then" in the request: a plan;
 *    "what can you" in the request: an answer; otherwise none).
 *  - A system prompt carrying `CAPTURE_EXPLAIN_V1` (the CI Engine's plain
 *    words for a candidate) gets fixed explanation JSON.
 */
import type { Model, SseEvent } from "../../shared/types.js";
import type { Provider, StreamRequest } from "./base.js";

const CALL_RE = /(?:^|\n)CALL:([A-Za-z0-9_]+):(\{[^\n]*\})$/;

/** Split text into small chunks so the UI sees genuine streaming. */
function chunk(text: string, size = 8): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length > 0 ? out : [""];
}

/** The one help line for the demo AI; the same words as web/src/lib/demo-ai.ts DEMO_AI_HELP. */
const DEMO_HELP = "Echoes your message. Pick a real AI to get answers.";

export class MockProvider implements Provider {
  readonly name = "mock";

  async listModels(): Promise<Model[]> {
    return [
      // Ids stay "mock-*" (config, sessions, tests); the labels are what a user reads.
      { id: "mock-small", label: "Demo model", provider: "mock", description: DEMO_HELP },
      { id: "mock-large", label: "Demo model (large)", provider: "mock", description: DEMO_HELP },
    ];
  }

  async *stream(req: StreamRequest): AsyncIterable<SseEvent> {
    const last = req.messages[req.messages.length - 1];

    // Wave 4 (#8) fixture: the Pipeline "pick next" agent (its system text
    // carries PIPELINE_PICK_V1). First turn: list the candidates. After the
    // list: record the LAST candidate it was shown (so a test sees the pick
    // move an item to the top). After "recorded": a one-line answer.
    if (req.system?.includes("PIPELINE_PICK_V1")) {
      if (last?.role === "tool" && last.content.includes("\"candidates\"")) {
        let ids: string[] = [];
        try {
          ids = ((JSON.parse(last.content) as { candidates?: { id?: unknown }[] }).candidates ?? []).map((c) => String(c.id ?? ""));
        } catch {
          ids = [];
        }
        const id = ids[ids.length - 1] ?? "";
        yield { type: "tool_call", id: `mock-pick-${req.messages.length}`, name: "record_decision", args: { id, reason: "Mock pick: the last listed candidate (deterministic fixture)." } };
        return;
      }
      if (last?.role === "tool") {
        yield { type: "text", delta: "Decision recorded." };
        return;
      }
      yield { type: "tool_call", id: `mock-pick-${req.messages.length}`, name: "list_candidates", args: {} };
      return;
    }
    // A tool result just came back: produce the final answer.
    if (last?.role === "tool") {
      const summary = `Tool ${last.toolCallId ?? ""} returned: ${last.content}`.trim();
      for (const d of chunk(summary)) yield { type: "text", delta: d };
      yield { type: "token_usage", in: 1, out: summary.length };
      return;
    }

    const text = last?.content ?? "";
    const m = CALL_RE.exec(text.trim());
    if (m) {
      // Emit a scripted tool call. JSON.parse is safe here: the test author
      // wrote the args, and a bad payload surfaces as a test error.
      const args = JSON.parse(m[2]!) as Record<string, unknown>;
      yield { type: "tool_call", id: "mock-call-1", name: m[1]!, args };
      return;
    }

    // Optimiser fixture: when a draft carries the OPTIMIZE_FIXTURE marker the
    // mock returns a well-formed optimiser JSON payload (changed=true) so the
    // optimiser flow can be exercised deterministically end-to-end. No other
    // scripted path uses this marker, so ordinary echo/tool scripting and the
    // existing fallback tests are unaffected.
    if (text.includes("OPTIMIZE_FIXTURE")) {
      const payload = JSON.stringify({
        optimized:
          "Write unit tests for the module: cover the happy path and one error case, and report pass/fail. (ref OPTIMIZE_FIXTURE)",
        changed: true,
        reasons: ["Made the goal explicit", "Added an acceptance check"],
        clarityScore: 88,
      });
      for (const d of chunk(payload)) yield { type: "text", delta: d };
      return;
    }

    // Round S1 (A2) error fixture: a user message starting `MOCK_ERROR` makes
    // the mock report a run error (the rest of the text is the message), so the
    // "saved error survives a reload" path can be driven end-to-end offline.
    if (text.startsWith("MOCK_ERROR")) {
      yield { type: "error", message: text.slice("MOCK_ERROR".length).trim() || "mock error" };
      return;
    }

    // VS-M6 fixture: a user message starting `MOCK_ECHO_SYSTEM` makes the mock
    // reply with the system prompt it was handed, so a test can prove through
    // the real chat API what reached the prompt (lessons, accepted skills).
    if (text.startsWith("MOCK_ECHO_SYSTEM")) {
      const reply = `system: ${req.system ?? ""}`;
      for (const d of chunk(reply)) yield { type: "text", delta: d };
      return;
    }

    // Wave 2 (#3) fixture: the Morning brief's triage prompt (its system text
    // carries BRIEF_TRIAGE_V1). Reads the one-JSON-object-per-line mail block
    // and answers with well-formed triage JSON: automated senders are FYI,
    // people get a fixed polite draft. It never emits a tool call.
    if (req.system?.includes("BRIEF_TRIAGE_V1")) {
      const items: Record<string, string>[] = [];
      for (const line of text.split("\n")) {
        let m: { ref?: unknown; from?: unknown; address?: unknown; subject?: unknown };
        try {
          m = JSON.parse(line) as typeof m;
        } catch {
          continue;
        }
        if (typeof m.ref !== "string") continue;
        const who = `${String(m.from ?? "")} ${String(m.address ?? "")}`;
        if (/no-?reply|newsletter|notifications?/i.test(who)) {
          items.push({ ref: m.ref, category: "fyi", summary: `Automated mail: ${String(m.subject ?? "")}` });
        } else {
          items.push({
            ref: m.ref,
            category: "needs-action",
            why: "A person is waiting for your answer.",
            draft: "Hi,\n\nThanks for your message. I'll look at this today and come back to you properly by the end of the day.\n\nBest wishes",
          });
        }
      }
      const reply = JSON.stringify({ items });
      for (const d of chunk(reply, 64)) yield { type: "text", delta: d };
      return;
    }

    // Wave 5 (#13) fixture: the Calendar's meeting prep brief (its system
    // text carries MEETING_BRIEF_V1). Answers with a fixed markdown brief
    // naming the meeting's title; it never emits a tool call or an image.
    if (req.system?.includes("MEETING_BRIEF_V1")) {
      let title = "the meeting";
      try {
        const inner = text.split("\n").find((l) => l.startsWith("{"));
        const t = inner ? (JSON.parse(inner) as { title?: unknown }).title : undefined;
        if (typeof t === "string" && t) title = t;
      } catch {
        /* keep the generic title */
      }
      const brief = `## Purpose\nGet ready for ${title}.\n\n## Prepare\n- Re-read the invitation and any notes it links to.\n- Bring your open questions.\n\n## Questions to ask\n- What decision do we need from this meeting?\n- Who owns the follow-ups?\n`;
      for (const d of chunk(brief, 64)) yield { type: "text", delta: d };
      yield { type: "token_usage", in: text.length, out: brief.length };
      return;
    }

    // Wave 7 (#16) fixture: the Slack digest's summary prompt (its system
    // text carries SLACK_DIGEST_V1). Counts the one-JSON-object-per-line
    // messages and their channels; it never emits a tool call or an image.
    if (req.system?.includes("SLACK_DIGEST_V1")) {
      const channels = new Set<string>();
      let n = 0;
      for (const line of text.split("\n")) {
        try {
          const m = JSON.parse(line) as { ref?: unknown; channel?: unknown };
          if (typeof m.ref !== "string") continue;
          n++;
          channels.add(String(m.channel ?? ""));
        } catch {
          /* the fence lines */
        }
      }
      const reply = `- ${n} message(s) across ${channels.size} channel(s).\n- Nothing here needs a reply from the mock.`;
      for (const d of chunk(reply, 64)) yield { type: "text", delta: d };
      yield { type: "token_usage", in: text.length, out: reply.length };
      return;
    }

    // JARVIS understanding-tier fixture (its system text carries
    // JARVIS_ASSIST_V1). Reads the one-JSON-object-per-line command list and
    // the fenced request; picks commands by NAME words found in the request.
    // Deterministic, and it never emits a tool call.
    if (req.system?.includes("JARVIS_ASSIST_V1")) {
      const names: string[] = [];
      let request = "";
      let inRequest = false;
      for (const line of text.split("\n")) {
        if (line.startsWith("<<<REQUEST ")) inRequest = true;
        else if (line.startsWith("<<<END ")) inRequest = false;
        else if (inRequest) request += ` ${line}`;
        else {
          try {
            const c = JSON.parse(line) as { name?: unknown };
            if (typeof c.name === "string") names.push(c.name);
          } catch {
            /* the heading line */
          }
        }
      }
      const said = request.toLowerCase();
      const words = new Set(said.match(/[a-z0-9]+/g) ?? []);
      const fits = (name: string): boolean => {
        const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && w !== "open");
        return parts.length > 0 && parts.every((w) => words.has(w));
      };
      const hits = names.filter(fits).sort((a, b) => said.indexOf(a.split(/[^a-z0-9]+/i).pop()!.toLowerCase()) - said.indexOf(b.split(/[^a-z0-9]+/i).pop()!.toLowerCase()));
      let reply: string;
      if (said.includes("what can you")) reply = JSON.stringify({ answer: `I can run ${names.length} commands for you.`, suggest: names.slice(0, 2) });
      else if (hits.length >= 2 && /\bthen\b/.test(said)) reply = JSON.stringify({ steps: hits.map((intent) => ({ intent, args: "" })) });
      else if (hits.length >= 1) reply = JSON.stringify({ intent: hits[0], args: (/\babout (.+)$/.exec(request.trim()) ?? [])[1] ?? "" });
      else reply = JSON.stringify({ none: true, suggest: names.slice(0, 1) });
      for (const d of chunk(reply, 64)) yield { type: "text", delta: d };
      yield { type: "token_usage", in: text.length, out: reply.length };
      return;
    }

    // CI Engine explanation fixture (its system text carries
    // CAPTURE_EXPLAIN_V1): fixed, well-formed explanation JSON.
    if (req.system?.includes("CAPTURE_EXPLAIN_V1")) {
      const reply = JSON.stringify({
        summary: "You repeat this short routine many times a day.",
        idea: "A small userscript could do the repeated steps in one click.",
        build: "userscript",
      });
      for (const d of chunk(reply, 64)) yield { type: "text", delta: d };
      yield { type: "token_usage", in: text.length, out: reply.length };
      return;
    }

    const reply = `echo: ${text}`;
    for (const d of chunk(reply)) yield { type: "text", delta: d };
    yield { type: "token_usage", in: text.length, out: reply.length };
  }
}
