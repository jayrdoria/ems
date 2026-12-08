import { describe, expect, it } from "vitest";
import { GMAIL_CLIP_WARN_BYTES, prepareTemplate } from "./service";

describe("prepareTemplate", () => {
  it("sanitizes, generates text and counts tracked links", () => {
    const p = prepareTemplate(
      '<p>Hello {{first_name}}</p><a href="https://example.com">Go</a><script>x()</script><a href="{{unsubscribe_url}}">u</a>',
    );
    expect(p.html).not.toContain("<script");
    expect(p.text).toContain("Hello {{first_name}}");
    expect(p.trackedLinks).toBe(1);
    expect(p.warnings).toEqual(["Removed unsafe content: <script>"]);
  });

  it("warns about Gmail clipping, unknown merge tags and a missing unsubscribe tag", () => {
    const big = `<p>{{TEST}}</p><p>${"x".repeat(GMAIL_CLIP_WARN_BYTES)}</p>`;
    const w = prepareTemplate(big).warnings.join("\n");
    expect(w).toMatch(/Gmail clips/);
    expect(w).toMatch(/Unknown merge tags will be sent as written: \{\{TEST\}\}/);
    expect(w).toMatch(/unsubscribe link will be added/);
  });

  it("keeps a provided text part", () => {
    expect(prepareTemplate("<p>a</p>", "Custom text").text).toBe("Custom text");
  });
});
