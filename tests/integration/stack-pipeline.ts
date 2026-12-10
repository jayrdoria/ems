/**
 * Compose-based pipeline test (phase 14), against the RUNNING dev stack:
 *   EMS campaign → dispatcher + injectors (worker) → KumoMTA → mock receiver
 *   → Kumo log webhook → events worker → message status, suppressions, stats
 * plus the headers a recipient actually sees (Mailpit) and a forged webhook.
 *
 *   docker compose exec -T app pnpm test:stack
 *
 * Writes tagged fake data to the dev database (example.com recipients only).
 */
import { randomUUID } from "node:crypto";
import type { MessageStatus } from "@prisma/client";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { campaignDeps } from "@/server/campaigns/deps";
import { campaignAction, createCampaign } from "@/server/campaigns/service";
import { getCampaignSummary } from "@/server/stats/campaign-summary";
import { createTemplate } from "@/server/templates/service";

const APP = process.env.STACK_APP_URL ?? "http://localhost:3000";
const MAILPIT = process.env.STACK_MAILPIT_URL ?? "http://mailpit:8025";
const TIMEOUT_MS = 180_000;

/** Mock receiver behaviour by local part → what EMS must end up with. */
const CASES: { prefix: string; status: MessageStatus; suppression: string | null }[] = [
  { prefix: "ok", status: "DELIVERED", suppression: null },
  { prefix: "bounce-hard", status: "BOUNCED_HARD", suppression: "HARD_BOUNCE" },
  { prefix: "bounce-soft", status: "BOUNCED_SOFT", suppression: null },
  { prefix: "defer", status: "DEFERRED", suppression: null },
  { prefix: "complain", status: "DELIVERED", suppression: "COMPLAINT" },
  { prefix: "oob", status: "BOUNCED_HARD", suppression: "HARD_BOUNCE" },
];

const failures: string[] = [];
const check = (ok: boolean, message: string) => {
  console.info(`${ok ? "  ok " : "  FAIL"} ${message}`);
  if (!ok) failures.push(message);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const tag = randomUUID().slice(0, 8);
  const admin = await prisma.user.upsert({
    where: { email: "stack.test@example.test" },
    update: { role: "ADMIN", isActive: true },
    create: { email: "stack.test@example.test", name: "Stack test", role: "ADMIN" },
  });
  const actor = {
    user: { id: admin.id, email: admin.email, name: admin.name, role: admin.role },
    ip: "127.0.0.1",
  };
  const pair = await prisma.sendingPair.findFirst({
    where: { status: "ACTIVE", domain: { status: "ACTIVE" } },
    orderBy: { number: "asc" },
  });
  const brand = await prisma.brand.findFirstOrThrow({
    where: pair?.brandId ? { id: pair.brandId } : {},
    orderBy: { name: "asc" },
  });

  const { template } = await createTemplate(prisma, actor, {
    name: `Stack ${tag}`,
    brandId: brand.id,
    source: "MANUAL",
    html: `<p>Hi {{first_name|there}} {{customer.id}}</p><p><a href="https://example.com/stack">Link</a></p><p><a href="{{unsubscribe_url}}">Unsubscribe</a></p>`,
  });
  const list = await prisma.contactList.create({ data: { name: `Stack ${tag}` } });
  const emails = CASES.map((c) => `${c.prefix}-${tag}@example.com`);
  for (const email of emails) {
    const contact = await prisma.contact.create({ data: { email, firstName: "Stack" } });
    await prisma.listMembership.create({ data: { listId: list.id, contactId: contact.id } });
  }
  const campaign = await createCampaign(prisma, actor, {
    name: `Stack ${tag}`,
    brandId: brand.id,
    templateId: template.id,
    listId: list.id,
    subject: `Stack pipeline ${tag}`,
    trackOpens: true,
    trackClicks: true,
  });
  const started = Date.now();
  await campaignAction(campaignDeps(), actor, campaign.id, "schedule");
  console.info(`campaign ${campaign.id} scheduled (${emails.length} recipients)`);

  // 1. Every message reaches its expected status.
  const expected = new Map(CASES.map((c) => [`${c.prefix}-${tag}@example.com`, c]));
  let statuses = new Map<string, MessageStatus>();
  while (Date.now() - started < TIMEOUT_MS) {
    const rows = await prisma.message.findMany({
      where: { campaignId: campaign.id },
      include: { contact: { select: { email: true } } },
    });
    statuses = new Map(rows.map((m) => [m.contact.email, m.status]));
    if (
      rows.length === emails.length &&
      emails.every((e) => statuses.get(e) === expected.get(e)?.status)
    )
      break;
    await sleep(2_000);
  }
  console.info(`\nstatuses after ${Math.round((Date.now() - started) / 1000)} s:`);
  for (const [email, c] of expected) {
    check(
      statuses.get(email) === c.status,
      `${c.prefix}: ${statuses.get(email) ?? "missing"} (want ${c.status})`,
    );
  }

  // 2. Suppressions: hard bounces and complaints only.
  console.info("\nsuppressions:");
  const suppressions = new Map(
    (await prisma.suppression.findMany({ where: { email: { in: emails } } })).map((s) => [
      s.email,
      s.reason,
    ]),
  );
  for (const [email, c] of expected) {
    check(
      (suppressions.get(email) ?? null) === c.suppression,
      `${c.prefix}: ${suppressions.get(email) ?? "none"} (want ${c.suppression ?? "none"})`,
    );
  }

  // 3. Campaign stats (raw events for today + rollups) match.
  console.info("\nstats:");
  const s = await getCampaignSummary(prisma, campaign.id);
  check(s.recipients === emails.length, `recipients ${s.recipients}`);
  check(s.complaints === 1, `complaints ${s.complaints} (want 1)`);
  check(s.bounceHard >= 2, `hard bounces ${s.bounceHard} (want ≥ 2: 5.1.1 at RCPT + OOB DSN)`);
  check(s.delivered >= 2, `delivered ${s.delivered} (want ≥ 2)`);

  // 4. What the recipient sees.
  console.info("\nheaders at the recipient (Mailpit):");
  const search = (await (
    await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:ok-${tag}@example.com`)}`)
  ).json()) as { messages?: { ID: string }[] };
  const id = search.messages?.[0]?.ID;
  check(Boolean(id), "delivered message is in Mailpit");
  if (id) {
    const raw = await (await fetch(`${MAILPIT}/api/v1/message/${id}/raw`)).text();
    const head = raw.slice(0, raw.search(/\r?\n\r?\n/));
    const has = (name: string) => new RegExp(`^${name}:`, "im").test(head);
    for (const name of [
      "DKIM-Signature",
      "Message-ID",
      "Date",
      "List-Unsubscribe",
      "List-Unsubscribe-Post",
      "Feedback-ID",
      "X-EMS-ID",
    ]) {
      check(has(name), `${name} present`);
    }
    check(
      /^List-Unsubscribe-Post:\s*List-Unsubscribe=One-Click/im.test(head),
      "one-click unsubscribe (RFC 8058)",
    );
    check(!has("X-Tenant") && !has("X-Campaign"), "routing headers stripped");
    check(/^Subject:.*Stack pipeline/im.test(head), "subject");
  }

  // 5. A forged webhook is refused and changes nothing.
  console.info("\nwebhook:");
  const forged = await fetch(`${APP}/api/v1/webhooks/mta`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-ems-signature": "v1=deadbeef",
      "x-ems-timestamp": String(Math.floor(Date.now() / 1000)),
    },
    body: JSON.stringify([{ type: "Bounce", recipient: emails[0] }]),
  });
  check(forged.status === 401, `forged webhook → ${forged.status} (want 401)`);

  // The deferred message keeps retrying in Kumo; stop the campaign so it ends cleanly.
  await campaignAction(campaignDeps(), actor, campaign.id, "cancel").catch(() => undefined);

  if (failures.length) {
    console.error(`\nFAILED (${failures.length}):\n - ${failures.join("\n - ")}`);
    process.exitCode = 1;
  } else {
    console.info(`\nStack pipeline passed in ${Math.round((Date.now() - started) / 1000)} s.`);
  }
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis().disconnect();
  });
