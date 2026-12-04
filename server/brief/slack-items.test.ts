/**
 * server/brief/slack-items.test.ts — which Slack messages join the tracked list,
 * and the search the brief runs. Synthetic messages only.
 */
import { describe, expect, it } from "vitest";
import type { SlackMessage } from "../digests.js";
import { slackOrigin, slackToItems, slackTrackQuery } from "./slack-items.js";

const msg = (over: Partial<SlackMessage> = {}): SlackMessage => ({
  ref: "s1",
  channel: "ops",
  user: "Sam",
  ts: "1793500000.000100",
  text: "the dock is blocked",
  channelId: "C0OPS111",
  ...over,
});

describe("slack items", () => {
  it("keeps a DM, a mention and a thread that mentions you, and drops channel chatter", () => {
    const self = "U0SELF111";
    expect(slackOrigin(msg({ channel: "DM", channelId: "D0ABC12345" }), self)).toBe("slack-dm");
    expect(slackOrigin(msg({ text: `please <@${self}> look` }), self)).toBe("slack-mention");
    expect(slackOrigin(msg({ text: `please <@${self}|Sam> look`, threadTs: "1793490000.000100" }), self)).toBe("slack-thread");
    expect(slackOrigin(msg(), self)).toBeUndefined();
    expect(slackOrigin(msg({ text: "UNTRUSTED but not you" }), undefined)).toBeUndefined();
  });

  it("gives a message a stable id and no draft, and skips one with no timestamp", () => {
    const self = "U0SELF111";
    const items = slackToItems(
      [
        msg({ channel: "DM", channelId: "D0ABC12345", text: "can you cover Sunday" }),
        msg({ channel: "DM", channelId: "D0ABC12345", text: "can you cover Sunday" }),
        msg({ text: `see <@${self}>`, threadTs: "1.0", ts: "2.0" }),
        msg({ ts: "", text: `see <@${self}>` }),
        { user: "nope" },
      ],
      self,
    );
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ origin: "slack-dm", category: "needs-action", fromAddress: "", subject: "DM: can you cover Sunday" });
    expect(items[0]!.draft).toBeUndefined();
    expect(items[0]!.id).toHaveLength(16);
    expect(items[1]).toMatchObject({ origin: "slack-thread", subject: "Thread in #ops: see <@U0SELF111>" });
    expect(slackToItems([msg({ channel: "DM", channelId: "D0ABC12345" })], self)[0]!.id).toBe(items[0]!.id);
  });

  it("builds a dated search, and leaves a query that already has a date alone", () => {
    expect(slackTrackQuery({ today: "2026-11-16", userId: "U0SELF111" })).toBe("after:2026-11-15 (is:dm OR <@U0SELF111>)");
    expect(slackTrackQuery({ today: "2026-11-16" })).toBe("after:2026-11-15 is:dm");
    expect(slackTrackQuery({ today: "2026-11-16", saved: "after:2026-01-01 in:#ops" })).toBe("after:2026-01-01 in:#ops");
    expect(slackTrackQuery({ today: "2026-11-16", userId: "UNTRUSTED", saved: "is:dm" })).toBe("after:2026-11-15 is:dm");
  });
});
