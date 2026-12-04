/**
 * e2e/fixtures/plugins/cc-extra/plugin.mjs — a data-home plugin that only
 * contributes a Command Centre card (wave 4, #6). Copy the folder to
 * `$VAULT_STUDIO_HOME/plugins/cc-extra/` and restart: the card appears in
 * the Command Centre's operating picture next to the built-in domains.
 *
 * A card is { id, title, tone: ok|warn|error|info, summary }. Its id must not
 * reuse a built-in domain id (today, build-loop, connectors, automations,
 * sync); a clashing card is dropped and logged.
 */
export default {
  id: "cc-extra",
  title: "Extra card",
  commandCentreDomains() {
    return [{ id: "cc-extra", title: "Example companion app", tone: "warn", summary: "Offline: start it from its own folder." }];
  },
};
