import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LoadError } from "./LoadError";

describe("load error", () => {
  it("announces failure, labels stale data and offers retry", () => {
    const html = renderToStaticMarkup(<LoadError message="read blocked" onRetry={() => {}} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("read blocked");
    expect(html).toContain("Previously loaded data may be out of date");
    expect(html).toContain(">Retry</button>");
  });
  it("renders nothing without an error", () => {
    expect(renderToStaticMarkup(<LoadError message={undefined} onRetry={() => {}} />)).toBe("");
  });
  it("renders remote error text as data, never HTML", () => {
    const html = renderToStaticMarkup(<LoadError message="<script>bad()</script>" onRetry={() => {}} />);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
