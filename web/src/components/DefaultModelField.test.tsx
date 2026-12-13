/**
 * web/src/components/DefaultModelField.test.tsx — "Which model?" in Settings >
 * Your AI (rendered with react-dom/server, node): no raw model id before a
 * fold is opened, for the demo AI or a real one.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { modelOptions } from "../lib/default-model";
import type { ModelLookState } from "../lib/settings-words";
import { DefaultModelField } from "./DefaultModelField";

const noop = () => {};
/** The page before the fold is opened. */
const firstView = (html: string): string => html.replace(/<details.*?<\/details>/g, "");
const NOVA = { id: "amazon.nova-pro-v1:0", label: "Amazon Nova Pro" };
const real = (value: string, models: (typeof NOVA)[], look: ModelLookState = { kind: "idle" }): string =>
  renderToStaticMarkup(<DefaultModelField demo={false} value={value} options={modelOptions({ models, current: value, bedrock: true })} look={look} onChange={noop} onShowModels={noop} />);

describe("DefaultModelField", () => {
  it("demo AI: one plain line, no dropdown, no button and no raw id in the first view", () => {
    const html = renderToStaticMarkup(<DefaultModelField demo value="mock-small" options={[]} look={{ kind: "idle" }} onChange={noop} onShowModels={noop} />);

    expect(html).toMatch(/data-testid="demo-ai-help">Demo model\. Echoes your message\. Pick a real AI to get answers\.<\/p>/);
    expect(firstView(html)).not.toContain("mock-small");
    expect(firstView(html)).not.toMatch(/<select|<input|<button/);
  });

  it("a real AI: a dropdown of friendly names with the current one selected, and Show my models", () => {
    const html = real(NOVA.id, [NOVA]);

    expect(html).toMatch(/<option value="amazon\.nova-pro-v1:0" selected="">Nova Pro<\/option>/);
    expect(html).toMatch(/data-testid="default-model-load"[^>]*>Show my models<\/button>/);
    expect(firstView(html).replace(/value="[^"]*"/g, "")).not.toContain(NOVA.id);
  });

  it("a typed value with a space around it still shows its model as chosen", () => {
    const html = real(` ${NOVA.id} `, [NOVA]);

    expect(html).toMatch(/<option value="amazon\.nova-pro-v1:0" selected="">Nova Pro<\/option>/);
    expect(html).not.toMatch(/<option value="" selected="">/);
  });

  it("says what Show my models is doing, and turns the button off while it looks", () => {
    expect(real("", [])).toContain("(press Show my models, then pick one)");
    expect(real("", [], { kind: "looking" })).toMatch(/disabled=""[^>]*>Show my models/);
    expect(real("", [NOVA], { kind: "found", count: 1 })).toContain("✓ 1 model found. Pick one in the list.");
  });

  it("the raw box is in a closed fold, for the demo AI and a real one", () => {
    const html = real(NOVA.id, [NOVA]);

    expect(html).toMatch(/<details class="vs-model-fold" data-testid="default-model-fold"><summary>Type the model&#x27;s exact name instead<\/summary>/);
    expect(html).not.toContain("<details open");
    expect(html).toMatch(/data-testid="default-model"[^>]*value="amazon\.nova-pro-v1:0"/);
  });
});
