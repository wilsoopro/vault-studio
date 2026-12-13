/**
 * web/src/components/SiteDecoderSetup.test.tsx — the Site Decoder setup's
 * views (rendered with react-dom/server, node): each row in each state, the
 * AI row with and without an AI service, the Advanced fold (values never in
 * the page) and the file picker.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FsDirsResponse } from "@shared/types";
import { SETUP_LINES, SETUP_QUESTIONS, causeText, type SetupRow, type SetupRowId } from "@shared/slacker-setup";
import { aiChoices } from "../lib/site-decoder-models";
import { FILE_PICKER_HELP, FilePickerView, filePlaces } from "./FilePicker";
import { AdvancedFold, AiRowControl, SETUP_HELP, SETUP_HOW, SETUP_INTRO, SetupRowView, TypeItIn } from "./SiteDecoderSetup";

const noop = () => {};
const words = (s: string): number => s.trim().split(/\s+/).length;
/** Words the reader does not know: none may be in the first view. */
const FIRST_VIEW_JARGON = /\bCLI\b|\bshell\b|environment|secrets\.json|-m\b|recipes\/|\bpath\b/i;

const rowHtml = (id: SetupRowId, row: SetupRow): string =>
  renderToStaticMarkup(
    <SetupRowView n={1} id={id} row={row}>
      <button type="button">a control</button>
    </SetupRowView>,
  );

describe("SetupRowView", () => {
  it("not done: the number, the question and its help line; no status line", () => {
    const html = rowHtml("program", { state: "todo" });
    expect(html).toContain('data-state="todo"');
    expect(html).toContain(SETUP_QUESTIONS.program);
    expect(html).toContain(SETUP_HELP.program);
    expect(html).toContain("(not done yet)");
    expect(html).not.toContain("slacker-row-program-line");
  });

  it("done: a tick in place of the number and the tick's words as a status", () => {
    const html = rowHtml("check", { state: "done", line: SETUP_LINES.ready });
    expect(html).toContain('data-state="done"');
    expect(html).toContain("<svg");
    expect(html).toContain("(done)");
    expect(html).toMatch(/role="status"[^>]*>Ready\. Open Site Decoder\./);
    expect(html).not.toContain("slacker-row-check-note");
  });

  it("done after a passed check: the version found sits beside the tick's words", () => {
    const html = rowHtml("check", { state: "done", line: SETUP_LINES.ready, note: "Version 1.2.3" });

    expect(html).toMatch(/data-testid="slacker-row-check-note"[^>]*>Version 1\.2\.3</);
  });

  it("problem: one red line, announced, that ends with the fix", () => {
    const html = rowHtml("check", { state: "problem", line: causeText("wrong-file") });
    expect(html).toContain('data-state="problem"');
    expect(html).toContain("(needs fixing)");
    expect(html.match(/role="alert"/g)).toHaveLength(1);
    expect(html).toContain("That file is not the program. Press Choose the file and pick the program.");
  });

  it("every question has one help line of 12 words or fewer, in plain words", () => {
    for (const id of Object.keys(SETUP_QUESTIONS) as SetupRowId[]) {
      expect(words(SETUP_HELP[id])).toBeLessThanOrEqual(12);
      expect(SETUP_HELP[id]).not.toMatch(FIRST_VIEW_JARGON);
    }
    expect(SETUP_INTRO).not.toMatch(FIRST_VIEW_JARGON);
    expect(SETUP_HOW).toHaveLength(3);
    for (const line of SETUP_HOW) expect(words(line)).toBeLessThanOrEqual(12);
  });
});

describe("AiRowControl", () => {
  const base = { saved: "", loading: false, busy: false, onPick: noop, onReload: noop };
  const bedrock = { providers: { bedrock: { type: "bedrock" } }, defaultProvider: "bedrock" };
  const HAIKU = { id: "anthropic.claude-3-haiku-20240307-v1:0", label: "Claude 3 Haiku" };

  it("no AI service: the program's own choice is selected, with one grey line and no error", () => {
    const html = renderToStaticMarkup(<AiRowControl {...base} choices={aiChoices({ providers: { mock: { type: "mock" } }, defaultProvider: "mock", defaultModel: null, lists: {} })} />);

    expect(html).toMatch(/<option value="" selected="">Let the program choose \(recommended\)<\/option>/);
    expect(html).toMatch(/<p class="vs-sd-help" data-testid="slacker-ai-none">It will use the AWS sign-in on this computer\.<\/p>/);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("<button");
  });

  it("nothing saved: the program's own choice is preselected above the user's models", () => {
    const choices = aiChoices({ ...bedrock, defaultModel: null, lists: { bedrock: { models: [HAIKU] } } });

    const html = renderToStaticMarkup(<AiRowControl {...base} choices={choices} />);

    expect(html).toMatch(/<option value="" selected="">Let the program choose \(recommended\)<\/option><optgroup label="AWS Bedrock">/);
    expect(html).not.toContain("slacker-ai-none");
  });

  it("lists Same as my chat after the program's own choice, then the models by their friendly names, never a raw id as the label", () => {
    const choices = aiChoices({ ...bedrock, defaultModel: HAIKU.id, lists: { bedrock: { models: [HAIKU, { id: "amazon.nova-lite-v1:0", label: "Nova Lite" }] } } });
    const html = renderToStaticMarkup(<AiRowControl {...base} choices={choices} saved={HAIKU.id} />);
    expect(html).toMatch(/<option value="">Let the program choose \(recommended\)<\/option><option value="__same_as_chat__" selected="">Same as my chat<\/option>/);
    expect(html).toContain('<optgroup label="AWS Bedrock">');
    expect(html).toContain(">Nova Lite</option>");
    // The chat's model is offered once, as Same as my chat.
    expect(html).not.toContain(">Claude 3 Haiku</option>");
  });

  it("a typed-in AI shows as its own row, and an empty list offers Try again", () => {
    const choices = aiChoices({ ...bedrock, defaultModel: HAIKU.id, lists: {} });
    expect(renderToStaticMarkup(<AiRowControl {...base} choices={choices} saved="my.own-model" />)).toMatch(/<option value="my.own-model" selected="">The one you typed in<\/option>/);
    const empty = aiChoices({ ...bedrock, defaultModel: null, lists: {} });
    expect(renderToStaticMarkup(<AiRowControl {...base} choices={empty} />)).toMatch(/Your AI list did not load\..*Try again/);
    expect(renderToStaticMarkup(<AiRowControl {...base} choices={empty} loading />)).toContain("Loading your AI list…");
  });
});

describe("the folds", () => {
  it("Type it in instead is closed, with one labelled box, one help line and one button", () => {
    const html = renderToStaticMarkup(<TypeItIn summary="Type it in instead" label="Where the program file is" help="Paste the program file's full location (its path)." placeholder="e.g. x" value="" busy={false} testid="slacker-command" inputId="c" onChange={noop} onUse={noop} />);
    expect(html).toMatch(/^<details class="vs-sd-fold" data-testid="slacker-command-fold"><summary>Type it in instead<\/summary>/);
    expect(html).not.toContain("<details open");
    expect(html).toMatch(/<label for="c"[^>]*>Where the program file is<\/label>/);
    // Nothing typed: nothing to use.
    expect(html).toMatch(/disabled=""[^>]*data-testid="slacker-command-use"/);
  });

  it("Advanced is closed, names each setting plainly and never puts a stored value in the page", () => {
    const html = renderToStaticMarkup(
      <AdvancedFold
        ids={{ home: "h", args: "a" }}
        mask="__MASK__"
        home="~/data"
        args=""
        env={[{ key: "API_TOKEN", value: "__MASK__", stored: true }, { key: "ROLE", value: "", stored: false }]}
        busy={false}
        msg={{ ok: true, text: "Saved." }}
        onHome={noop}
        onArgs={noop}
        onEnv={noop}
        onSave={noop}
      />,
    );
    expect(html).toMatch(/^<details class="vs-sd-fold vs-sd-advanced" data-testid="slacker-advanced"><summary>Advanced<\/summary>/);
    for (const label of ["Where it keeps its files", "Extra options", "Extra settings it reads"]) expect(html).toContain(label);
    // Each technical word appears once, in brackets.
    for (const term of ["(data folder)", "(arguments)", "(environment variables)"]) expect(html.split(term)).toHaveLength(2);
    expect(html).not.toContain("__MASK__");
    expect(html).toContain('type="password"');
    expect(html).toContain(">saved</span>");
    expect(html).toContain(">needs a value</span>");
    expect(html).toContain("Save advanced settings");
  });
});

describe("FilePickerView", () => {
  const listing: FsDirsResponse = { path: "/home/me", parent: null, insideRoot: false, gitTop: false, entries: [{ name: "tools", git: false }], hidden: 2, truncated: false, files: [{ name: "decoder" }] };
  const view = (l: FsDirsResponse | undefined, loading = false) =>
    renderToStaticMarkup(<FilePickerView title="Choose the program file" listing={l} error={undefined} loading={loading} places={filePlaces(["/work/projects/", "C:\\Users\\me\\tools"])} onOpen={noop} onPick={noop} onClose={noop} />);

  it("offers Home and each allowed folder, by its own name, as places to start from", () => {
    expect(filePlaces(["/work/projects/", "C:\\Users\\me\\tools"])).toEqual([{ label: "Home" }, { label: "projects", path: "/work/projects/" }, { label: "tools", path: "C:\\Users\\me\\tools" }]);
    expect(view(undefined)).toMatch(/Start from:.*>Home<.*>projects<.*>tools</);
  });

  it("lists folders to open and files to choose, and says how", () => {
    const html = view(listing);
    expect(html).toContain(FILE_PICKER_HELP);
    expect(words(FILE_PICKER_HELP)).toBeLessThanOrEqual(12);
    expect(html).toContain('data-testid="file-picker-dir-tools"');
    expect(html).toContain('data-testid="file-picker-file-decoder"');
    expect(html).toContain("2 hidden or protected items not shown.");
    expect(html).not.toContain("file-picker-up");
  });

  it("has real loading and empty states", () => {
    expect(view(undefined, true)).toContain("Loading…");
    expect(view({ ...listing, entries: [], files: [], hidden: 0 })).toContain("Nothing to choose in this folder.");
  });
});
