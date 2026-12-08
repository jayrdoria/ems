import MailComposer from "nodemailer/lib/mail-composer";
import { escapeHtml, type CompiledTemplate, type Part } from "./compile";
import { signToken } from "./tokens";

export interface MessageContext {
  /** EMS Message.id (UUID), created before injection (ADR-0002). */
  messageId: string;
  campaign: {
    id: string;
    subject: string;
    preheader: string | null;
    trackOpens: boolean;
    trackClicks: boolean;
  };
  brand: {
    slug: string;
    name: string;
    fromName: string;
    fromLocalPart: string;
    replyTo: string | null;
    postalAddress: string | null;
  };
  pair: { number: number; domain: string; hostname: string };
  contact: { email: string; firstName: string | null; lastName: string | null };
  /** Base URL for tracking + unsubscribe, already resolved for this pair (see trackingBaseUrl). */
  trackingBaseUrl: string;
  tokenSecret: string;
  now?: Date;
}

export interface BuiltMessage {
  envelope: { from: string; to: string };
  /** Full RFC 5322 message, ready for the MTA. */
  raw: Buffer;
  headers: {
    messageId: string;
    listUnsubscribe: string;
  };
}

/** Resolves TRACKING_BASE_URL for a pair: "{domain}" → the pair's sending domain (D-12). */
export function trackingBaseUrl(template: string, pairDomain: string): string {
  return template.replaceAll("{domain}", pairDomain).replace(/\/+$/, "");
}

/** Header values never contain line breaks (header injection). */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

function renderParts(
  parts: Part[],
  slots: {
    link: (position: number) => string;
    tag: (name: string, fallback: string | null, raw: string) => string;
    unsub: string;
    pixel: string;
    preheader: string;
  },
): string {
  let out = "";
  for (const part of parts) {
    switch (part.t) {
      case "lit":
        out += part.v;
        break;
      case "link":
        out += slots.link(part.position);
        break;
      case "tag":
        out += slots.tag(part.name, part.fallback, part.raw);
        break;
      case "unsub":
        out += slots.unsub;
        break;
      case "pixel":
        out += slots.pixel;
        break;
      case "preheader":
        out += slots.preheader;
        break;
    }
  }
  return out;
}

function tagValue(
  name: string,
  fallback: string | null,
  raw: string,
  ctx: MessageContext,
  unsubscribeUrl: string,
): string {
  switch (name) {
    case "first_name":
      return ctx.contact.firstName ?? fallback ?? "";
    case "last_name":
      return ctx.contact.lastName ?? fallback ?? "";
    case "email":
      return ctx.contact.email;
    case "unsubscribe_url":
      return unsubscribeUrl;
    case "brand_name":
      return ctx.brand.name;
    case "postal_address":
      return ctx.brand.postalAddress ?? fallback ?? "";
    default:
      return raw; // unknown tags are flagged at template intake; left as written
  }
}

/**
 * Builds one complete message (D10 B): headers per EMS-PLAN §11, tracked links, open pixel,
 * one-click unsubscribe (RFC 8058), HTML + plain-text alternative.
 */
export async function buildMessage(
  compiled: CompiledTemplate,
  ctx: MessageContext,
): Promise<BuiltMessage> {
  const now = ctx.now ?? new Date();
  const base = ctx.trackingBaseUrl;
  const token = (kind: "open" | "click" | "unsubscribe", position = 0) =>
    signToken({ kind, messageId: ctx.messageId, position, now }, ctx.tokenSecret);

  const unsubscribeToken = token("unsubscribe");
  const unsubscribePageUrl = `${base}/u/${unsubscribeToken}`;
  // RFC 8058: mailbox providers POST "List-Unsubscribe=One-Click" to this exact URL.
  const oneClickUrl = `${base}/api/v1/t/u/${unsubscribeToken}`;
  const linkUrl = (position: number) => {
    const original = compiled.links[position]?.url ?? "";
    return ctx.campaign.trackClicks ? `${base}/api/v1/t/c/${token("click", position)}` : original;
  };

  const html = renderParts(compiled.html, {
    link: (position) => escapeHtml(linkUrl(position)),
    tag: (name, fallback, raw) =>
      escapeHtml(tagValue(name, fallback, raw, ctx, unsubscribePageUrl)),
    unsub: escapeHtml(unsubscribePageUrl),
    pixel: ctx.campaign.trackOpens
      ? `<img src="${escapeHtml(`${base}/api/v1/t/o/${token("open")}`)}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px;overflow:hidden" />`
      : "",
    preheader: ctx.campaign.preheader
      ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(ctx.campaign.preheader)}${"&#8199;&#65279;&#847; ".repeat(30)}</div>`
      : "",
  });
  const text = renderParts(compiled.text, {
    link: linkUrl,
    tag: (name, fallback, raw) => tagValue(name, fallback, raw, ctx, unsubscribePageUrl),
    unsub: unsubscribePageUrl,
    pixel: "",
    preheader: "",
  });

  const envelopeFrom = `bounces@bounce.${ctx.pair.domain}`;
  const messageIdHeader = `<${ctx.messageId}@${ctx.pair.hostname}>`;
  const listUnsubscribe = `<${oneClickUrl}>`;
  const subject = oneLine(
    ctx.campaign.subject.replace(
      /\{\{\s*([a-zA-Z_]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g,
      (raw, name: string, fallback?: string) =>
        tagValue(name.toLowerCase(), fallback ?? null, raw, ctx, unsubscribePageUrl),
    ),
  );

  const composer = new MailComposer({
    from: {
      name: oneLine(ctx.brand.fromName),
      address: `${ctx.brand.fromLocalPart}@${ctx.pair.domain}`,
    },
    to: ctx.contact.email,
    ...(ctx.brand.replyTo ? { replyTo: ctx.brand.replyTo } : {}),
    subject,
    date: now,
    messageId: messageIdHeader,
    text,
    html,
    textEncoding: "quoted-printable",
    envelope: { from: envelopeFrom, to: ctx.contact.email },
    headers: {
      "List-Unsubscribe": listUnsubscribe,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      "X-EMS-ID": ctx.messageId,
      // Gmail Postmaster feedback loop identifier: campaign:brand:pair:sender
      "Feedback-ID": `${ctx.campaign.id.replace(/-/g, "").slice(0, 12)}:${ctx.brand.slug}:pair-${ctx.pair.number}:ems`,
      // Routing for KumoMTA (ADR-0001); stripped by the MTA before delivery.
      "X-Tenant": `pair-${ctx.pair.number}`,
      "X-Campaign": ctx.campaign.id,
    },
  });
  const raw = await composer.compile().build();

  return {
    envelope: { from: envelopeFrom, to: ctx.contact.email },
    raw,
    headers: { messageId: messageIdHeader, listUnsubscribe },
  };
}
