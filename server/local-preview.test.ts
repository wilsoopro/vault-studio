import { describe, expect, it } from "vitest";
import { previewReadAllowed } from "./local-preview.js";

describe("read-only preview gate", () => {
  it("permits only reviewed local reads", () => {
    expect(previewReadAllowed("GET", "/api/config")).toBe(true);
    expect(previewReadAllowed("GET", "/api/notes/daily?date=2026-10-12")).toBe(true);
    expect(previewReadAllowed("GET", "/api/setup/status")).toBe(true);
    for (const name of ["status", "sources", "rules", "previews", "drafts", "connectors"]) {
      expect(previewReadAllowed("GET", `/api/communications/${name}`)).toBe(true);
      expect(previewReadAllowed("PUT", `/api/communications/${name}`)).toBe(false);
    }
  });
  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"])("blocks %s", (method) => {
    expect(previewReadAllowed(method, "/api/config")).toBe(false);
  });
  it.each([
    "/api/setup/status?cli=1", "/api/setup/status?cli%3D1", "/api/cli", "/api/models",
    "/api/config/", "/api/CONFIG", "/api/%63onfig", "/api/files/read?path=secret",
    "/api/notes/daily?date=2026-10-12&cli=1", "/api/notes/daily?date=../../secret",
    "/api/communications/inbox", "/api/communications/status?source=mail", "/api/communications/preview",
    "/api/plugins/panel/summary", "/api/health/status", "/api/capture/ingest",
  ])("denies unreviewed route or query %s", (url) => {
    expect(previewReadAllowed("GET", url)).toBe(false);
  });
});
