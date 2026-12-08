import render from "dom-serializer";
import { Element, Text, isTag, type ChildNode, type Document } from "domhandler";
import { parseDocument } from "htmlparser2";

/**
 * Compiles a sanitized template once per campaign into literal chunks + slots, so rendering
 * each recipient is plain string concatenation (no HTML parsing per message).
 */
export const MERGE_TAGS = [
  "first_name",
  "last_name",
  "email",
  "unsubscribe_url",
  "brand_name",
  "postal_address",
] as const;
export type MergeTag = (typeof MERGE_TAGS)[number];

const TAG = /\{\{\s*([a-zA-Z_]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;
const SLOT =
  /__EMS_(LINK_(\d+)|PREHEADER|PIXEL|UNSUB)__|\{\{\s*([a-zA-Z_]+)\s*(?:\|\s*([^}]*?)\s*)?\}\}/g;

export type Part =
  | { t: "lit"; v: string }
  | { t: "link"; position: number }
  | { t: "tag"; name: string; fallback: string | null; raw: string }
  | { t: "pixel" }
  | { t: "preheader" }
  | { t: "unsub" };

export interface TrackedLink {
  position: number;
  url: string;
}

export interface CompiledTemplate {
  html: Part[];
  text: Part[];
  links: TrackedLink[];
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Merge tags used in a template that the EMS does not fill (they would be sent literally). */
export function unknownMergeTags(...sources: string[]): string[] {
  const known = new Set<string>(MERGE_TAGS);
  const found = new Set<string>();
  for (const source of sources) {
    for (const match of source.matchAll(TAG)) {
      const name = match[1] ?? "";
      if (!known.has(name.toLowerCase())) found.add(`{{${name}}}`);
    }
  }
  return [...found];
}

export function hasUnsubscribeTag(source: string): boolean {
  return [...source.matchAll(TAG)].some((m) => m[1]?.toLowerCase() === "unsubscribe_url");
}

/** http(s) links without merge tags and without data-ems-notrack are tracked. */
function isTrackable(el: Element): boolean {
  const href = el.attribs.href?.trim() ?? "";
  // Links with merge tags carry per-recipient data that a stored redirect target would lose.
  // (No TAG.test() here: TAG is global, so .test() would carry lastIndex between calls.)
  return /^https?:\/\//i.test(href) && !href.includes("{{") && !("data-ems-notrack" in el.attribs);
}

function findAll(
  nodes: ChildNode[],
  predicate: (el: Element) => boolean,
  out: Element[] = [],
): Element[] {
  for (const node of nodes) {
    if (isTag(node)) {
      if (predicate(node)) out.push(node);
      findAll(node.children, predicate, out);
    }
  }
  return out;
}

/** Same rule (and order) everywhere: the campaign stores these as CampaignLink rows. */
export function extractTrackedLinks(sanitizedHtml: string): TrackedLink[] {
  const doc = parseDocument(sanitizedHtml);
  return findAll(doc.children, (el) => el.name === "a" && isTrackable(el)).map((el, position) => ({
    position,
    url: el.attribs.href?.trim() ?? "",
  }));
}

function appendChildren(parent: Document | Element, nodes: ChildNode[]): void {
  for (const node of nodes) {
    node.parent = parent;
    parent.children.push(node);
  }
}

function footerHtml(brandName: string, postalAddress: string | null): ChildNode[] {
  const address = postalAddress ? `<br>${escapeHtml(postalAddress)}` : "";
  const footer = parseDocument(
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
      `<td style="padding:24px 16px;font-family:Arial,Helvetica,sans-serif;font-size:12px;line-height:18px;color:#6b7280;text-align:center">` +
      `You received this email from ${escapeHtml(brandName)}. ` +
      `<a href="__EMS_UNSUB__" style="color:#6b7280;text-decoration:underline">Unsubscribe</a>${address}` +
      `</td></tr></table>`,
  );
  return footer.children;
}

function toParts(rendered: string): Part[] {
  const parts: Part[] = [];
  let last = 0;
  for (const match of rendered.matchAll(SLOT)) {
    const index = match.index ?? 0;
    if (index > last) parts.push({ t: "lit", v: rendered.slice(last, index) });
    const [raw, slot, linkPos, tagName, fallback] = match;
    if (slot?.startsWith("LINK_")) parts.push({ t: "link", position: Number(linkPos) });
    else if (slot === "PREHEADER") parts.push({ t: "preheader" });
    else if (slot === "PIXEL") parts.push({ t: "pixel" });
    else if (slot === "UNSUB") parts.push({ t: "unsub" });
    else
      parts.push({
        t: "tag",
        name: (tagName ?? "").toLowerCase(),
        fallback: fallback ?? null,
        raw,
      });
    last = index + raw.length;
  }
  if (last < rendered.length) parts.push({ t: "lit", v: rendered.slice(last) });
  return parts;
}

export function compileTemplate(input: {
  html: string;
  text: string;
  brandName: string;
  postalAddress: string | null;
}): CompiledTemplate {
  const doc = parseDocument(input.html);
  const anchors = findAll(doc.children, (el) => el.name === "a" && isTrackable(el));
  const links = anchors.map((el, position) => {
    const url = el.attribs.href?.trim() ?? "";
    el.attribs.href = `__EMS_LINK_${position}__`;
    return { position, url };
  });

  const body = findAll(doc.children, (el) => el.name === "body")[0];
  const container: Document | Element = body ?? doc;
  const preheader = new Text("__EMS_PREHEADER__");
  preheader.parent = container;
  container.children.unshift(preheader);
  if (!hasUnsubscribeTag(input.html)) {
    appendChildren(container, footerHtml(input.brandName, input.postalAddress));
  }
  appendChildren(container, [new Text("__EMS_PIXEL__")]);

  const textFooter = hasUnsubscribeTag(input.text)
    ? ""
    : `\n\n--\nYou received this email from ${input.brandName}.\nUnsubscribe: __EMS_UNSUB__` +
      (input.postalAddress ? `\n${input.postalAddress}` : "");

  return {
    html: toParts(render(doc, { encodeEntities: "utf8", decodeEntities: true })),
    text: toParts(`${input.text.trimEnd()}${textFooter}\n`),
    links,
  };
}
