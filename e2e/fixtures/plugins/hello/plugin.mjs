/**
 * e2e/fixtures/plugins/hello/plugin.mjs — a minimal DATA-HOME plugin.
 *
 * Copy this folder to `$VAULT_STUDIO_HOME/plugins/hello/` and restart the
 * server. It shows the whole contract of a home plugin:
 *   - `id` (must equal the folder name) and `title`;
 *   - `mount(router)` adds routes under /api/plugins/hello/*;
 *   - `panel()` returns the HTML the Panels view shows in a sandboxed iframe;
 *   - `commandCentreDomains()` contributes cards to the Command Centre.
 *
 * The panel runs with an opaque origin (sandbox="allow-scripts", no
 * allow-same-origin) and a CSP with connect-src 'none', so it cannot call the
 * API itself. It asks the host page instead, over postMessage: the host only
 * ever fetches /api/plugins/hello/<path> on its behalf (GET, or POST when the
 * message carries method: "POST", with the message's plain-object `body` or
 * an empty `{}`).
 */
export default {
  id: "hello",
  title: "Hello Panel",
  mount(router) {
    router.get("/data", (_req, res) => {
      res.json({ greeting: "Hello from the hello plugin.", items: ["Loaded from the data home", "Rendered in a sandboxed frame", "Data fetched through the host bridge"] });
    });
  },
  panel() {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Hello Panel</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 20px; font: 14px/1.5 system-ui, sans-serif; background: var(--bg, #0e1116); color: var(--text, #e6edf3); }
  h1 { margin: 0 0 6px; font-size: 22px; }
  p { margin: 0 0 12px; color: var(--text-dim, #9aa7b4); }
  li { margin: 4px 0; }
  .chip { display: inline-block; padding: 2px 8px; border: 1px solid var(--border, #2b333d); border-radius: 999px; font-size: 12px; }
</style>
</head>
<body>
<span class="chip">plugin: hello</span>
<h1 id="greeting">Loading...</h1>
<p>This panel lives in the data home, not in the repo.</p>
<ul id="items"></ul>
<script>
  // Bridge client: one request id per call, answered by the host page.
  const pending = new Map();
  let next = 0;
  function vsFetch(path) {
    return new Promise((resolve) => {
      const reqId = String(++next);
      pending.set(reqId, resolve);
      parent.postMessage({ vsPlugin: 1, type: "fetch", reqId, path }, "*");
    });
  }
  window.addEventListener("message", (ev) => {
    if (ev.source !== parent) return;
    const m = ev.data;
    if (!m || m.vsPlugin !== 1) return;
    if (m.type === "theme" && m.vars) {
      for (const [k, v] of Object.entries(m.vars)) document.documentElement.style.setProperty(k, String(v));
    }
    if (m.type === "response" && pending.has(m.reqId)) {
      pending.get(m.reqId)(m);
      pending.delete(m.reqId);
    }
  });
  vsFetch("/data").then((r) => {
    const g = document.getElementById("greeting");
    if (r.status !== 200 || !r.body) { g.textContent = "Could not load data (" + r.status + ")"; return; }
    g.textContent = r.body.greeting;
    const ul = document.getElementById("items");
    for (const item of r.body.items) {
      const li = document.createElement("li");
      li.textContent = item;
      ul.appendChild(li);
    }
  });
</script>
</body>
</html>`;
  },
  commandCentreDomains() {
    return [{ id: "hello", title: "Hello", tone: "ok", summary: "The hello plugin is loaded." }];
  },
};
