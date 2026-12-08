import { describe, expect, it } from "vitest";
import { sanitizeEmailHtml } from "./sanitize";

/** Synthetic template shaped like Mailcraft output: doctype, VML namespaces, MSO comments. */
const MAILCRAFT_LIKE = `<!DOCTYPE html>
<html lang="en" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="x-apple-disable-message-reformatting">
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>@media (max-width:600px){.col{width:100%!important}}</style>
</head>
<body style="margin:0">
<table role="presentation" width="100%"><tr><td class="col" style="padding:16px;color:#111">
<p>Hi {{first_name|there}},</p>
<a href="https://example.com/promo?a=1&amp;b=2" style="color:#0a0">Claim</a>
</td></tr></table>
</body>
</html>`;

describe("sanitizeEmailHtml", () => {
  it("keeps Mailcraft structure intact: doctype, namespaces, MSO comments, styles", () => {
    const { html, removed } = sanitizeEmailHtml(MAILCRAFT_LIKE);
    expect(removed).toEqual([]);
    expect(html).toMatch(/^<!DOCTYPE html>/i);
    expect(html).toContain('xmlns:v="urn:schemas-microsoft-com:vml"');
    expect(html).toContain("<!--[if mso]>");
    expect(html).toContain("<![endif]-->");
    expect(html).toContain("@media (max-width:600px)");
    expect(html).toContain("{{first_name|there}}");
    expect(html).toContain('href="https://example.com/promo?a=1&amp;b=2"');
  });

  it.each([
    ["<script>", "<p>x</p><script>alert(1)</script>", "<script"],
    ["iframe", '<iframe src="https://evil.test"></iframe>', "<iframe"],
    ["form", '<form action="https://evil.test"><input name="p"></form>', "<form"],
    ["svg", '<svg onload="alert(1)"></svg>', "<svg"],
    ["meta refresh", '<meta http-equiv="refresh" content="0;url=https://evil.test">', "refresh"],
    ["base", '<base href="https://evil.test/">', "<base"],
  ])("removes %s", (_label, input, forbidden) => {
    const { html, removed } = sanitizeEmailHtml(input);
    expect(html.toLowerCase()).not.toContain(forbidden);
    expect(removed.length).toBeGreaterThan(0);
  });

  it("strips event handlers but keeps the element", () => {
    const { html } = sanitizeEmailHtml(
      '<img src="https://x.test/a.png" onerror="alert(1)" alt="a">',
    );
    expect(html).toBe('<img src="https://x.test/a.png" alt="a">');
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "java&#x09;script:alert(1)",
    " javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
  ])("removes script URL %j", (url) => {
    const { html } = sanitizeEmailHtml(`<a href="${url}">x</a>`);
    expect(html).toBe("<a>x</a>");
  });

  it("allows http(s), mailto, tel, anchors, merge tags and raster data images", () => {
    const input =
      '<a href="https://a.test">1</a><a href="mailto:x@y.test">2</a><a href="tel:+356">3</a>' +
      '<a href="#top">4</a><a href="{{unsubscribe_url}}">5</a><img src="data:image/png;base64,iVBORw0KGgo=">';
    expect(sanitizeEmailHtml(input).removed).toEqual([]);
  });

  it("rejects data:image/svg+xml (can carry script)", () => {
    expect(sanitizeEmailHtml('<img src="data:image/svg+xml;base64,PHN2Zz4=">').html).toBe("<img>");
  });

  it("drops CSS expressions, @import and script URLs in styles", () => {
    expect(sanitizeEmailHtml('<p style="width:expression(alert(1))">x</p>').html).toBe("<p>x</p>");
    expect(sanitizeEmailHtml('<p style="background:url(javascript:alert(1))">x</p>').html).toBe(
      "<p>x</p>",
    );
    expect(
      sanitizeEmailHtml("<style>@import url(https://evil.test/x.css);</style><p>x</p>").html,
    ).toBe("<p>x</p>");
  });

  it("drops comments that smuggle script but keeps normal conditional comments", () => {
    const { html } = sanitizeEmailHtml(
      "<!--[if mso]><table><tr><td><![endif]--><!--[if IE]><script>alert(1)</script><![endif]--><p>x</p>",
    );
    expect(html).toBe("<!--[if mso]><table><tr><td><![endif]--><p>x</p>");
  });
});
