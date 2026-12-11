import { simpleParser, type ParsedMail } from "mailparser";
import { describe, expect, it } from "vitest";
import { buildMessage, trackingBaseUrl, type MessageContext } from "./build";
import { compileTemplate, extractTrackedLinks } from "./compile";
import { sanitizeEmailHtml } from "./sanitize";
import { htmlToPlainText } from "./text";
import { verifyToken } from "./tokens";

const SECRET = "k".repeat(40);
const now = new Date("2026-12-08T10:00:00Z");

const TEMPLATE = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<p>Hi {{first_name|there}} &amp; welcome</p>
<a href="https://example.com/one">One</a>
<a href="mailto:help@example.com">Mail us</a>
<a href="https://example.com/two?x=1&amp;y=2">Two</a>
<a href="https://example.com/p?e={{email}}">Personal</a>
<a href="https://example.com/skip" data-ems-notrack>Skip</a>
</body></html>`;

const sanitized = sanitizeEmailHtml(TEMPLATE).html;

function context(
  overrides: Partial<MessageContext["campaign"]> = {},
  contact: Partial<MessageContext["contact"]> = {},
): MessageContext {
  return {
    messageId: "01a255f8-5ccb-7781-910f-4e5799f5c5fe",
    campaign: {
      id: "01a25603-a385-7e10-8c21-3615fb916e3a",
      subject: "Hi {{first_name|friend}}, your offer",
      preheader: "Weekly picks",
      trackOpens: true,
      trackClicks: true,
      ...overrides,
    },
    brand: {
      slug: "brand-a",
      name: "Brand A",
      fromName: "Brand A",
      fromLocalPart: "news",
      replyTo: "support@example.com",
      postalAddress: "1 Example Street, Example City",
    },
    pair: { number: 3, domain: "sender3.test", hostname: "mail3.sender3.test" },
    contact: { email: "alice@example.com", firstName: "<Alice>", lastName: null, ...contact },
    trackingBaseUrl: trackingBaseUrl("https://track.{domain}/", "sender3.test"),
    tokenSecret: SECRET,
    now,
  };
}

async function build(
  ctx = context(),
): Promise<{ mail: ParsedMail; raw: string; compiledLinks: number }> {
  const compiled = compileTemplate({
    html: sanitized,
    text: htmlToPlainText(sanitized),
    brandName: "Brand A",
    postalAddress: "1 Example Street, Example City",
  });
  const built = await buildMessage(compiled, ctx);
  return {
    mail: await simpleParser(built.raw),
    raw: built.raw.toString("utf8"),
    compiledLinks: compiled.links.length,
  };
}

describe("buildMessage", () => {
  it("sets every required header (EMS-PLAN §11, RFC 8058)", async () => {
    const { mail, raw } = await build();
    const h = mail.headers;
    expect(mail.from?.value[0]).toEqual({ address: "news@sender3.test", name: "Brand A" });
    expect(mail.subject).toBe("Hi <Alice>, your offer");
    expect(mail.messageId).toBe("<01a255f8-5ccb-7781-910f-4e5799f5c5fe@mail3.sender3.test>");
    expect(mail.date?.toISOString()).toBe(now.toISOString());
    expect(mail.replyTo?.value[0]?.address).toBe("support@example.com");
    expect(String(h.get("x-ems-id"))).toBe("01a255f8-5ccb-7781-910f-4e5799f5c5fe");
    expect(String(h.get("x-tenant"))).toBe("pair-3");
    expect(String(h.get("feedback-id"))).toBe("01a25603a385:brand-a:pair-3:ems");
    // mailparser folds List-* headers into a structured "list" entry; check the raw header block.
    // Long headers are folded (RFC 5322 §2.2.3); unfold by removing CRLF before whitespace.
    const headerBlock = raw.slice(0, raw.indexOf("\r\n\r\n")).replace(/\r\n(?=[ \t])/g, "");
    expect(headerBlock).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
    expect(headerBlock).toMatch(
      /^List-Unsubscribe: <https:\/\/track\.sender3\.test\/api\/v1\/t\/u\/[\w.-]+>$/m,
    );
  });

  it("has an HTML part and a plain-text alternative", async () => {
    const { mail, raw } = await build();
    expect(raw).toMatch(/Content-Type: multipart\/alternative/i);
    expect(mail.html).toBeTruthy();
    expect(mail.text).toContain("Hi <Alice> & welcome");
    expect(mail.text).toMatch(/Unsubscribe: https:\/\/track\.sender3\.test\/u\//);
    expect(mail.text).toContain("1 Example Street, Example City");
  });

  it("escapes merge values in HTML", async () => {
    const { mail } = await build();
    expect(mail.html).toContain("Hi &lt;Alice&gt; &amp; welcome");
    expect(mail.html).not.toContain("<Alice>");
  });

  it("rewrites trackable links in order with signed click tokens", async () => {
    const { mail, compiledLinks } = await build();
    const html = String(mail.html);
    const clicks = [...html.matchAll(/https:\/\/track\.sender3\.test\/api\/v1\/t\/c\/([\w.-]+)/g)];
    expect(compiledLinks).toBe(2);
    expect(clicks).toHaveLength(2);
    const positions = clicks.map((m) => {
      const r = verifyToken(m[1] ?? "", [SECRET], { now, expectedKind: "click" });
      return r.ok ? r.payload.position : -1;
    });
    expect(positions).toEqual([0, 1]);
    expect(extractTrackedLinks(sanitized).map((l) => l.url)).toEqual([
      "https://example.com/one",
      "https://example.com/two?x=1&y=2",
    ]);
    // Not tracked: mailto, personalized link (merge tag), opt-out attribute.
    expect(html).toContain("mailto:help@example.com");
    expect(html).toContain("https://example.com/p?e=alice@example.com");
    expect(html).toContain("https://example.com/skip");
  });

  it("leaves links untouched and omits the pixel when tracking is off", async () => {
    const { mail } = await build(context({ trackClicks: false, trackOpens: false }));
    const html = String(mail.html);
    expect(html).not.toContain("/api/v1/t/c/");
    expect(html).not.toContain("/api/v1/t/o/");
    expect(html).toContain('href="https://example.com/two?x=1&amp;y=2"');
  });

  it("adds an open pixel, a hidden preheader and an unsubscribe footer", async () => {
    const { mail } = await build();
    const html = String(mail.html);
    expect(html).toMatch(
      /<img src="https:\/\/track\.sender3\.test\/api\/v1\/t\/o\/[\w.-]+" width="1" height="1"/,
    );
    expect(html).toMatch(/display:none[^>]*>Weekly picks/);
    expect(html).toMatch(
      /<a href="https:\/\/track\.sender3\.test\/u\/[\w.-]+"[^>]*>Unsubscribe<\/a>/,
    );
    expect(html.indexOf("Weekly picks")).toBeLessThan(html.indexOf("Hi &lt;Alice&gt;"));
  });

  it("uses the fallback when a merge value is missing", async () => {
    const { mail } = await build(context({}, { firstName: null }));
    expect(mail.subject).toBe("Hi friend, your offer");
    expect(mail.text).toContain("Hi there & welcome");
  });

  it("never lets a subject or from-name inject headers", async () => {
    const { mail, raw } = await build(context({ subject: "Hello\r\nBcc: victim@example.com" }));
    expect(mail.subject).toBe("Hello Bcc: victim@example.com");
    expect(raw).not.toMatch(/^Bcc:/im);
  });

  it("resolves the per-domain tracking host (D-12) and plain dev URLs", () => {
    expect(trackingBaseUrl("https://track.{domain}", "a.test")).toBe("https://track.a.test");
    expect(trackingBaseUrl("http://localhost:3000/", "a.test")).toBe("http://localhost:3000");
  });
});
