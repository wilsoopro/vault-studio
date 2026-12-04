/**
 * web/src/components/TabStrip.test.tsx — overhaul G: the tab strip renders a
 * labelled tablist with one tab per open chat, marks the active one, and shows
 * the spinner / unread dot / engine badge / close button per tab. Rendered with
 * react-dom/server so it runs in node (no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Tab } from "../lib/tabs";
import { TabStripView } from "./TabStrip";

const tab = (id: string, extra: Partial<Tab> = {}): Tab => ({ id, sessionId: id, title: `Chat ${id}`, unread: false, lastSeenAt: 0, ...extra });
const noop = () => {};

function render(over: Partial<Parameters<typeof TabStripView>[0]> = {}): string {
  return renderToStaticMarkup(
    <TabStripView
      tabs={[tab("a", { provider: "mock" }), tab("b", { unread: true }), tab("c")]}
      activeTabId="a"
      streaming={new Set(["c"])}
      shown={new Set(["a"])}
      canAdd
      onActivate={noop}
      onClose={noop}
      onNew={noop}
      onMove={noop}
      {...over}
    />,
  );
}

describe("TabStripView", () => {
  const html = render();

  it("is a labelled tablist with one tab per open chat and the active one selected", () => {
    expect(html).toMatch(/role="tablist"[^>]*aria-label="Open chats"|aria-label="Open chats"[^>]*role="tablist"/);
    expect(html.match(/role="tab"/g)?.length).toBe(3);
    expect(html.match(/aria-selected="true"/g)?.length).toBe(1);
    expect(html).toMatch(/aria-selected="true"[^>]*tabindex="0"|tabindex="0"[^>]*aria-selected="true"/);
    expect(html.match(/tabindex="0"/g)?.length).toBe(1);
  });

  it("shows the engine badge, the unread dot and the streaming spinner on the right tabs", () => {
    expect(html.match(/data-testid="chat-tab-engine"/g)?.length).toBe(1);
    expect(html).toContain(">mock<");
    expect(html.match(/data-testid="chat-tab-unread"/g)?.length).toBe(1);
    expect(html).toMatch(/data-session-id="b"[^>]*data-unread="true"/);
    expect(html.match(/data-testid="chat-tab-spinner"/g)?.length).toBe(1);
    expect(html).toMatch(/data-session-id="c"[^>]*data-streaming="true"/);
    // Screen readers hear the state too, not only the dot / spinner.
    expect(html).toContain(", new reply");
    expect(html).toContain(", replying");
  });

  it("gives each tab a labelled close button outside the tab button, plus a + button", () => {
    expect(html.match(/data-testid="chat-tab-close"/g)?.length).toBe(3);
    expect(html).toContain('aria-label="Close Chat a"');
    // Not nested: each tab button closes before its close button opens.
    expect(html).toMatch(/<\/span><\/button><button type="button" class="vs-tab-close"/);
    expect(html.match(/<button[^>]*role="tab"(?:(?!<\/button>)[^])*chat-tab-close/g)).toBeNull();
    expect(html).toMatch(/data-testid="chat-tab-new"/);
    expect(html).not.toMatch(/data-testid="chat-tab-new"[^>]*disabled/);
    expect(html).toContain("Alt+Shift+1");
  });

  it("disables + when the strip is full of busy tabs, and with no active tab the first is the Tab stop", () => {
    const full = render({ canAdd: false, activeTabId: undefined });
    expect(full).toMatch(/<button[^>]*disabled=""[^>]*data-testid="chat-tab-new"|data-testid="chat-tab-new"[^>]*disabled=""/);
    expect(full.match(/aria-selected="true"/g)).toBeNull();
    expect(full).toMatch(/data-session-id="a"[^]*?tabindex="0"/);
  });
});
