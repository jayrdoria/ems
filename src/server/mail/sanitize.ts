import render from "dom-serializer";
import { isComment, isTag, isText, type ChildNode, type Element } from "domhandler";
import { parseDocument } from "htmlparser2";

/**
 * Deny-list sanitizer for email HTML (Mailcraft output). An allow-list sanitizer would also
 * delete HTML comments, which carries Outlook's `<!--[if mso]>` conditional markup, VML and
 * namespaced tags, and break rendering. So everything is kept except what can execute or
 * exfiltrate: scripts, event handlers, script URLs, frames, forms, CSS expressions, meta
 * refresh. Previews are additionally rendered in a sandboxed iframe (phase 11).
 */
const BLOCKED_TAGS = new Set([
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "button",
  "select",
  "textarea",
  "option",
  "base",
  "link",
  "noscript",
  "svg",
  "math",
  "portal",
  "template",
]);

const URL_ATTRIBUTES = new Set([
  "href",
  "src",
  "background",
  "action",
  "formaction",
  "poster",
  "cite",
  "longdesc",
  "lowsrc",
  "dynsrc",
  "xlink:href",
  "data",
]);

const SAFE_URL = /^(https?:|mailto:|tel:|cid:|#)/i;
const SAFE_DATA_IMAGE = /^data:image\/(png|gif|jpe?g|webp);base64,[a-z0-9+/=\s]+$/i;
const MERGE_TAG_ONLY = /^\{\{\s*[a-z_]+(\|[^}]*)?\s*\}\}$/i;
const DANGEROUS_CSS =
  /expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|@import/i;
const DANGEROUS_COMMENT = /<\s*script|javascript\s*:|\bon[a-z]+\s*=/i;
// Browsers ignore whitespace/control characters inside a scheme ("java\tscript:").
const URL_NOISE = /[\u0000- \u007f]+/g;

export interface SanitizeResult {
  html: string;
  /** Human-readable list of what was removed, e.g. "<script> ×2". */
  removed: string[];
}

export function sanitizeEmailHtml(input: string): SanitizeResult {
  const document = parseDocument(input, { decodeEntities: true, lowerCaseAttributeNames: false });
  const counts = new Map<string, number>();
  const note = (what: string) => counts.set(what, (counts.get(what) ?? 0) + 1);

  const isSafeUrl = (raw: string, attribute: string, tag: string) => {
    const value = raw.replace(URL_NOISE, "");
    if (value === "" || MERGE_TAG_ONLY.test(raw.trim())) return true;
    if (SAFE_URL.test(value)) return true;
    if (tag === "img" && attribute === "src" && SAFE_DATA_IMAGE.test(raw.trim())) return true;
    return false;
  };

  const cleanElement = (el: Element): boolean => {
    const tag = el.name.toLowerCase();
    if (BLOCKED_TAGS.has(tag)) {
      note(`<${tag}>`);
      return false;
    }
    if (tag === "meta" && /refresh/i.test(el.attribs["http-equiv"] ?? "")) {
      note("<meta http-equiv=refresh>");
      return false;
    }
    if (tag === "style") {
      const css = el.children
        .filter(isText)
        .map((t) => t.data)
        .join("");
      if (DANGEROUS_CSS.test(css)) {
        note("<style> with expression/@import/script URL");
        return false;
      }
    }
    for (const name of Object.keys(el.attribs)) {
      const lower = name.toLowerCase();
      const value = el.attribs[name] ?? "";
      if (lower.startsWith("on")) {
        note("event handler attributes (on*)");
        delete el.attribs[name];
      } else if (lower === "srcdoc") {
        note("srcdoc attributes");
        delete el.attribs[name];
      } else if (URL_ATTRIBUTES.has(lower) && !isSafeUrl(value, lower, tag)) {
        note(`unsafe ${lower} URLs`);
        delete el.attribs[name];
      } else if (lower === "style" && DANGEROUS_CSS.test(value)) {
        note("style attributes with expression/script URL");
        delete el.attribs[name];
      }
    }
    return true;
  };

  const walk = (nodes: ChildNode[]): ChildNode[] =>
    nodes.filter((node) => {
      if (isComment(node)) {
        if (DANGEROUS_COMMENT.test(node.data)) {
          note("comments containing script");
          return false;
        }
        return true; // keeps <!--[if mso]> … <![endif]-->
      }
      if (isTag(node)) {
        if (!cleanElement(node)) return false;
        node.children = walk(node.children);
      }
      return true;
    });

  document.children = walk(document.children);
  const html = render(document, { encodeEntities: "utf8", decodeEntities: true });
  return { html, removed: [...counts].map(([what, n]) => (n > 1 ? `${what} ×${n}` : what)) };
}
