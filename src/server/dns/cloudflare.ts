import { z } from "zod";
import { quoteTxt, type DnsRecord } from "./records";

/**
 * Keeps EMS's records in Cloudflare in sync (D3). Rules:
 *  - only records with `managedBy: "ems"` are written; Email Routing records are Cloudflare's
 *  - an existing record with the same type + name and the same content → unchanged
 *  - an existing record EMS created (comment marker) with other content → updated
 *  - anything else that would clash (another A/MX at that name, another SPF) → conflict, untouched
 *  - nothing is ever deleted; records are DNS-only (not proxied)
 */

export const EMS_COMMENT = "managed by EMS";
const API = "https://api.cloudflare.com/client/v4";

const envelope = <T extends z.ZodTypeAny>(result: T) =>
  z.object({
    success: z.boolean(),
    errors: z.array(z.object({ code: z.number(), message: z.string() })).default([]),
    result: result.nullable(),
    result_info: z.object({ page: z.number(), total_pages: z.number() }).partial().optional(),
  });

const zoneSchema = z.object({ id: z.string(), name: z.string(), status: z.string() });
const recordSchema = z.object({
  id: z.string(),
  type: z.string(),
  name: z.string(),
  content: z.string(),
  priority: z.number().optional(),
  comment: z.string().nullable().optional(),
});
export type CfRecord = z.infer<typeof recordSchema>;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class CloudflareClient {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async call<T extends z.ZodTypeAny>(
    path: string,
    schema: T,
    init: RequestInit = {},
  ): Promise<{ result: z.infer<T> | null; totalPages: number }> {
    const res = await this.fetchImpl(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const body = envelope(schema).safeParse(await res.json().catch(() => ({})));
    if (!body.success)
      throw new Error(`Cloudflare ${path}: unexpected response (HTTP ${res.status})`);
    if (!res.ok || !body.data.success) {
      const msg = body.data.errors.map((e) => `${e.code} ${e.message}`).join("; ");
      throw new Error(
        `Cloudflare ${init.method ?? "GET"} ${path.split("?")[0]}: ${msg || `HTTP ${res.status}`}`,
      );
    }
    return {
      result: body.data.result as z.infer<T> | null,
      totalPages: body.data.result_info?.total_pages ?? 1,
    };
  }

  async zone(name: string): Promise<z.infer<typeof zoneSchema> | null> {
    const { result } = await this.call(
      `/zones?name=${encodeURIComponent(name)}`,
      z.array(zoneSchema),
    );
    return result?.[0] ?? null;
  }

  async records(zoneId: string): Promise<CfRecord[]> {
    const all: CfRecord[] = [];
    for (let page = 1; ; page++) {
      const { result, totalPages } = await this.call(
        `/zones/${zoneId}/dns_records?per_page=500&page=${page}`,
        z.array(recordSchema),
      );
      all.push(...(result ?? []));
      if (page >= totalPages) return all;
    }
  }

  async create(zoneId: string, r: DnsRecord): Promise<void> {
    await this.call(`/zones/${zoneId}/dns_records`, recordSchema, {
      method: "POST",
      body: JSON.stringify(cfBody(r)),
    });
  }

  async update(zoneId: string, id: string, r: DnsRecord): Promise<void> {
    await this.call(`/zones/${zoneId}/dns_records/${id}`, recordSchema, {
      method: "PATCH",
      body: JSON.stringify(cfBody(r)),
    });
  }
}

function cfBody(r: DnsRecord) {
  return {
    type: r.type,
    name: r.name,
    content: r.type === "TXT" ? quoteTxt(r.content) : r.content,
    ttl: 1, // automatic
    proxied: r.type === "A" ? false : undefined,
    priority: r.type === "MX" ? (r.priority ?? 10) : undefined,
    comment: EMS_COMMENT,
  };
}

/** Cloudflare returns TXT content with or without surrounding quotes, possibly chunked. */
function unquoteTxt(v: string): string {
  const chunks = v.match(/"((?:[^"\\]|\\.)*)"/g);
  if (!chunks) return v;
  return chunks.map((c) => c.slice(1, -1).replaceAll('\\"', '"')).join("");
}

export interface SyncItem {
  zone: string;
  record: DnsRecord;
  action: "create" | "update" | "unchanged" | "conflict" | "no-zone";
  detail?: string;
  existingId?: string;
}

/** Decides what to do for one zone's desired records against what Cloudflare has. Pure. */
export function diffZone(
  zone: string,
  desired: readonly DnsRecord[],
  existing: readonly CfRecord[],
): SyncItem[] {
  return desired.map((r): SyncItem => {
    const sameName = existing.filter(
      (e) => e.type === r.type && e.name.toLowerCase() === r.name.toLowerCase(),
    );
    const content = (e: CfRecord) =>
      e.type === "TXT" ? unquoteTxt(e.content) : e.content.toLowerCase();
    const want = r.type === "TXT" ? r.content : r.content.toLowerCase();
    if (sameName.some((e) => content(e) === want)) return { zone, record: r, action: "unchanged" };

    const ours = sameName.filter((e) => e.comment === EMS_COMMENT);
    const prefix = r.content.split(/[ ;]/)[0] ?? ""; // "v=spf1", "v=DKIM1", "v=DMARC1"
    if (r.type === "TXT") {
      // Several TXT records may share a name (e.g. a Google verification token next to SPF):
      // only one of the same kind is a clash.
      const sameKind = sameName.filter((e) => unquoteTxt(e.content).startsWith(prefix));
      const mine = sameKind.find((e) => e.comment === EMS_COMMENT);
      if (mine) return { zone, record: r, action: "update", existingId: mine.id };
      if (sameKind.length) {
        return {
          zone,
          record: r,
          action: "conflict",
          detail: `existing ${prefix} record: "${unquoteTxt(sameKind[0]?.content ?? "")}"`,
        };
      }
      return { zone, record: r, action: "create" };
    }
    if (r.type === "MX") {
      // bounce.<domain> should have exactly our MX; others at that name are a clash.
      const mine = ours[0];
      if (mine) return { zone, record: r, action: "update", existingId: mine.id };
      if (sameName.length)
        return {
          zone,
          record: r,
          action: "conflict",
          detail: `existing MX ${sameName.map((e) => e.content).join(", ")}`,
        };
      return { zone, record: r, action: "create" };
    }
    // A record: a CNAME at the same name also clashes.
    const cname = existing.find(
      (e) => e.type === "CNAME" && e.name.toLowerCase() === r.name.toLowerCase(),
    );
    if (cname) return { zone, record: r, action: "conflict", detail: `CNAME → ${cname.content}` };
    const mine = ours[0];
    if (mine) return { zone, record: r, action: "update", existingId: mine.id };
    if (sameName.length)
      return {
        zone,
        record: r,
        action: "conflict",
        detail: `existing A ${sameName.map((e) => e.content).join(", ")}`,
      };
    return { zone, record: r, action: "create" };
  });
}

export async function planCloudflareSync(client: CloudflareClient, records: readonly DnsRecord[]) {
  const desired = records.filter((r) => r.managedBy === "ems");
  const zones = [...new Set(desired.map((r) => r.zone))];
  const items: (SyncItem & { zoneId?: string })[] = [];
  for (const zone of zones) {
    const own = desired.filter((r) => r.zone === zone);
    const z = await client.zone(zone);
    if (!z) {
      items.push(
        ...own.map((record) => ({
          zone,
          record,
          action: "no-zone" as const,
          detail: "zone not added to Cloudflare yet",
        })),
      );
      continue;
    }
    const existing = await client.records(z.id);
    items.push(...diffZone(zone, own, existing).map((i) => ({ ...i, zoneId: z.id })));
  }
  return items;
}

export async function applyCloudflareSync(
  client: CloudflareClient,
  items: readonly (SyncItem & { zoneId?: string })[],
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  for (const i of items) {
    if (!i.zoneId) continue;
    if (i.action === "create") {
      await client.create(i.zoneId, i.record);
      created++;
    } else if (i.action === "update" && i.existingId) {
      await client.update(i.zoneId, i.existingId, i.record);
      updated++;
    }
  }
  return { created, updated };
}
