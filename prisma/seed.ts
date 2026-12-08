/**
 * Development seed. Never runs in production.
 *
 *   pnpm db:seed                      small: 2k contacts, 4 campaigns × 1k recipients
 *   pnpm db:seed -- --size large      phase-3 load: 300k contacts, 12 campaigns × 31.5k (~1M events)
 *   pnpm db:seed -- --contacts 50000 --campaigns 6 --recipients 5000
 *
 * Base data (brands, warmup plan, pairs, admins, lists, templates) is upserted. Bulk data
 * (contacts, campaigns, messages, events) is generated in SQL and only added when missing;
 * for a clean slate run `pnpm db:reset` first.
 * All addresses are on reserved domains (example.com/.net/.org, *.test) and IPs are from
 * TEST-NET-1 (192.0.2.0/24), so nothing here can reach a real mailbox or server.
 */
import { Prisma, PrismaClient } from "@prisma/client";
import { parseArgs } from "node:util";
import { z } from "zod";
import { env } from "../src/lib/env";
import { rollupDays } from "../src/server/jobs/rollup";
import { addUtcDays, utcDayStart, utcDaysBetween } from "../src/server/time";

const SIZES = {
  small: { contacts: 2_000, campaigns: 4, recipients: 1_000 },
  large: { contacts: 300_000, campaigns: 12, recipients: 31_500 },
} as const;

const argsSchema = z.object({
  size: z.enum(["small", "large"]).default("small"),
  contacts: z.coerce.number().int().positive().optional(),
  campaigns: z.coerce.number().int().min(0).optional(),
  recipients: z.coerce.number().int().positive().optional(),
});

/** EMS-PLAN §3.4, using the lower bound of each range (conservative). */
const WARMUP_STAGES: { dayFrom: number; dayTo: number | null; dailyCap: number }[] = [
  { dayFrom: 1, dayTo: 1, dailyCap: 200 },
  { dayFrom: 2, dayTo: 2, dailyCap: 400 },
  { dayFrom: 3, dayTo: 3, dailyCap: 800 },
  { dayFrom: 4, dayTo: 4, dailyCap: 1_500 },
  { dayFrom: 5, dayTo: 5, dailyCap: 2_500 },
  { dayFrom: 6, dayTo: 6, dailyCap: 4_000 },
  { dayFrom: 7, dayTo: 7, dailyCap: 6_000 },
  { dayFrom: 8, dayTo: 10, dailyCap: 8_000 },
  { dayFrom: 11, dayTo: 14, dailyCap: 14_000 },
  { dayFrom: 15, dayTo: 21, dailyCap: 20_000 },
  { dayFrom: 22, dayTo: 28, dailyCap: 27_000 },
  { dayFrom: 29, dayTo: null, dailyCap: 30_000 },
];

const BRANDS = [
  { slug: "stakes", name: "Stakes", fromName: "Stakes" },
  { slug: "x7", name: "X7 Casino", fromName: "X7 Casino" },
] as const;

const PAIR_COUNT = 10;
const ACTIVE_PAIRS = 4; // stage A (EMS-PLAN §3.4)

const prisma = new PrismaClient();

function parseOptions() {
  const { values } = parseArgs({
    options: {
      size: { type: "string" },
      contacts: { type: "string" },
      campaigns: { type: "string" },
      recipients: { type: "string" },
    },
    allowPositionals: true,
  });
  const args = argsSchema.parse(values);
  const preset = SIZES[args.size];
  return {
    contacts: args.contacts ?? preset.contacts,
    campaigns: args.campaigns ?? preset.campaigns,
    recipients: args.recipients ?? preset.recipients,
  };
}

async function seedBase() {
  const brands = await Promise.all(
    BRANDS.map((b) =>
      prisma.brand.upsert({
        where: { slug: b.slug },
        update: {},
        create: { ...b, postalAddress: "Seed Ltd, 1 Example Street, Example City" },
      }),
    ),
  );

  const plan = await prisma.warmupPlan.upsert({
    where: { name: "Default (EMS-PLAN 3.4)" },
    update: { isDefault: true },
    create: { name: "Default (EMS-PLAN 3.4)", isDefault: true },
  });
  await prisma.$transaction([
    prisma.warmupStage.deleteMany({ where: { planId: plan.id } }),
    prisma.warmupStage.createMany({ data: WARMUP_STAGES.map((s) => ({ ...s, planId: plan.id })) }),
  ]);

  const warmupStartedOn = addUtcDays(utcDayStart(new Date()), -3);
  for (let n = 1; n <= PAIR_COUNT; n++) {
    const name = `sender${n}.test`;
    const domain = await prisma.sendingDomain.upsert({
      where: { name },
      update: {},
      create: { name, status: n <= ACTIVE_PAIRS ? "ACTIVE" : "PENDING_DNS" },
    });
    const ip = await prisma.sendingIp.upsert({
      where: { address: `192.0.2.${10 + n}` },
      update: {},
      create: { address: `192.0.2.${10 + n}` },
    });
    await prisma.sendingPair.upsert({
      where: { number: n },
      update: {},
      create: {
        number: n,
        domainId: domain.id,
        ipId: ip.id,
        hostname: `mail${n}.${name}`,
        status: n <= ACTIVE_PAIRS ? "ACTIVE" : "DRAFT",
        warmupPlanId: plan.id,
        warmupStartedOn: n <= ACTIVE_PAIRS ? warmupStartedOn : null,
        warmupDay: n <= ACTIVE_PAIRS ? 4 : null,
      },
    });
  }

  for (const email of env().ADMIN_EMAILS) {
    await prisma.user.upsert({
      where: { email },
      update: { role: "ADMIN", isActive: true },
      create: { email, role: "ADMIN" },
    });
  }

  const lists = await Promise.all(
    brands.map((brand) =>
      prisma.contactList.upsert({
        where: { name: `Seed — ${brand.name}` },
        update: {},
        create: { name: `Seed — ${brand.name}`, brandId: brand.id, description: "Fake seed data" },
      }),
    ),
  );

  const templates = await Promise.all(
    brands.map(async (brand) => {
      const existing = await prisma.template.findFirst({
        where: { brandId: brand.id, name: `Seed — ${brand.name} welcome` },
      });
      if (existing) return existing;
      const html = `<!doctype html><html><body><h1>Hello from ${brand.name}</h1><p>Seed template.</p><p><a href="https://example.com/promo">See the offer</a></p></body></html>`;
      return prisma.template.create({
        data: {
          name: `Seed — ${brand.name} welcome`,
          brandId: brand.id,
          html,
          text: `Hello from ${brand.name}\n\nSeed template.\n\nSee the offer: https://example.com/promo`,
          sizeBytes: Buffer.byteLength(html),
        },
      });
    }),
  );

  return { brands, lists, templates };
}

async function seedContacts(target: number, listIds: { stakes: string; x7: string }) {
  const existing = await prisma.contact.count();
  if (existing >= target) {
    console.info(`contacts: ${existing} present, nothing to add`);
    return;
  }
  const chunk = 50_000;
  for (let from = existing + 1; from <= target; from += chunk) {
    const to = Math.min(from + chunk - 1, target);
    await prisma.$executeRaw`
      INSERT INTO contact (id, email, first_name, last_name, country, brand_slugs, source,
                           consent_source, consent_at, created_at, updated_at)
      SELECT gen_random_uuid(),
             'seed' || n || '@example.' || (ARRAY['com','net','org'])[1 + n % 3],
             (ARRAY['Alex','Sam','Jo','Max','Kim','Lee','Ana','Ben'])[1 + n % 8],
             'Test',
             (ARRAY['MT','PH','DE','FI','NO','CA','NZ','BR'])[1 + n % 8],
             ARRAY[CASE WHEN n % 2 = 0 THEN 'stakes' ELSE 'x7' END],
             'seed', 'seed-data', '2026-01-01T00:00:00Z', now(), now()
      FROM generate_series(${from}::int, ${to}::int) AS n
      ON CONFLICT (email) DO NOTHING`;
    console.info(`contacts: ${to}/${target}`);
  }
  await prisma.$executeRaw`
    INSERT INTO list_membership (list_id, contact_id, added_at)
    SELECT CASE WHEN 'stakes' = ANY(c.brand_slugs) THEN ${listIds.stakes}::uuid ELSE ${listIds.x7}::uuid END,
           c.id, now()
    FROM contact c
    ON CONFLICT DO NOTHING`;
}

/**
 * One completed campaign with `recipients` messages and a realistic spread of events.
 * Everything happens inside one transaction so the temp table and setseed() share a session.
 */
async function seedCampaign(opts: {
  index: number;
  brandId: string;
  listId: string;
  templateId: string;
  pairIds: string[];
  recipients: number;
  startedAt: Date;
}) {
  const name = `Seed campaign ${String(opts.index + 1).padStart(2, "0")}`;
  if (await prisma.campaign.findFirst({ where: { name } })) {
    console.info(`${name}: exists, skipped`);
    return;
  }
  const campaign = await prisma.campaign.create({
    data: {
      name,
      brandId: opts.brandId,
      templateId: opts.templateId,
      listId: opts.listId,
      subject: `${name}: weekly offers`,
      status: "COMPLETED",
      startedAt: opts.startedAt,
      completedAt: new Date(opts.startedAt.getTime() + 4 * 3_600_000),
      totalRecipients: opts.recipients,
    },
  });

  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT setseed(${(opts.index + 1) / 100})`;
      await tx.$executeRaw`
        CREATE TEMP TABLE seed_msg ON COMMIT DROP AS
        SELECT gen_random_uuid() AS id, c.id AS contact_id, c.email,
               (${opts.pairIds}::uuid[])[1 + (abs(hashtext(c.id::text)) % ${opts.pairIds.length})] AS pair_id,
               random() AS r_outcome, random() AS r_open, random() AS r_click, random() AS r_reopen,
               random() AS r_machine, random() AS r_bot, random() AS r_unsub, random() AS r_complaint,
               random() AS r_defer,
               ${opts.startedAt}::timestamptz + random() * interval '3 hours' AS injected_at
        FROM (
          SELECT c.id, c.email FROM contact c
          JOIN list_membership lm ON lm.contact_id = c.id AND lm.list_id = ${opts.listId}::uuid
          ORDER BY random() LIMIT ${opts.recipients}
        ) c`;
      await tx.$executeRaw`
        ALTER TABLE seed_msg
          ADD COLUMN status "MessageStatus", ADD COLUMN delivered_at timestamptz,
          ADD COLUMN first_opened_at timestamptz, ADD COLUMN first_clicked_at timestamptz`;
      await tx.$executeRaw`
        UPDATE seed_msg SET
          status = CASE WHEN r_outcome < 0.015 THEN 'BOUNCED_HARD'::"MessageStatus"
                        WHEN r_outcome < 0.025 THEN 'BOUNCED_SOFT'::"MessageStatus"
                        ELSE 'DELIVERED'::"MessageStatus" END,
          delivered_at = CASE WHEN r_outcome >= 0.025 THEN injected_at + random() * interval '60 seconds' END`;
      await tx.$executeRaw`
        UPDATE seed_msg SET first_opened_at = LEAST(now(), delivered_at + random() * interval '2 days')
        WHERE delivered_at IS NOT NULL AND r_open < 0.25`;
      await tx.$executeRaw`
        UPDATE seed_msg SET first_clicked_at = LEAST(now(), first_opened_at + random() * interval '10 minutes')
        WHERE first_opened_at IS NOT NULL AND r_click < 0.12`;

      await tx.$executeRaw`
        INSERT INTO message (id, campaign_id, contact_id, pair_id, email, status, injected_at,
                             delivered_at, first_opened_at, first_clicked_at, last_event_at, created_at)
        SELECT id, ${campaign.id}::uuid, contact_id, pair_id, email, status, injected_at, delivered_at,
               first_opened_at, first_clicked_at,
               GREATEST(injected_at, delivered_at, first_opened_at, first_clicked_at), injected_at
        FROM seed_msg`;

      // Events. occurred_at is clamped to now() so nothing lands in the future.
      await tx.$executeRaw`
        INSERT INTO event (id, occurred_at, type, message_id, campaign_id, contact_id, pair_id, is_machine)
        SELECT gen_random_uuid(), LEAST(now(), e.at), e.type::"EventType", m.id, ${campaign.id}::uuid,
               m.contact_id, m.pair_id, e.machine
        FROM seed_msg m
        CROSS JOIN LATERAL (VALUES
          (m.injected_at, 'INJECTED', false, true),
          (m.injected_at + interval '30 seconds', 'DEFERRED', false, m.r_defer < 0.05),
          (COALESCE(m.delivered_at, m.injected_at + interval '20 seconds'),
             CASE m.status WHEN 'BOUNCED_HARD' THEN 'BOUNCE_HARD'
                           WHEN 'BOUNCED_SOFT' THEN 'BOUNCE_SOFT' ELSE 'DELIVERED' END, false, true),
          (m.first_opened_at, 'OPEN', false, m.first_opened_at IS NOT NULL),
          (m.first_opened_at + random() * interval '3 days', 'OPEN', false,
             m.first_opened_at IS NOT NULL AND m.r_reopen < 0.4),
          (m.delivered_at + random() * interval '5 minutes', 'OPEN', true,
             m.delivered_at IS NOT NULL AND m.r_machine < 0.25),
          (m.first_clicked_at, 'CLICK', false, m.first_clicked_at IS NOT NULL),
          (m.delivered_at + random() * interval '30 seconds', 'CLICK', true,
             m.delivered_at IS NOT NULL AND m.r_bot < 0.01),
          (m.delivered_at + random() * interval '1 day', 'UNSUBSCRIBE', false,
             m.delivered_at IS NOT NULL AND m.r_unsub < 0.003),
          (m.delivered_at + random() * interval '1 day', 'COMPLAINT', false,
             m.delivered_at IS NOT NULL AND m.r_complaint < 0.0005)
        ) AS e(at, type, machine, keep)
        WHERE e.keep`;

      await tx.$executeRaw`
        INSERT INTO suppression (email, reason, source, campaign_id, message_id, created_at)
        SELECT m.email,
               CASE WHEN m.r_complaint < 0.0005 AND m.delivered_at IS NOT NULL THEN 'COMPLAINT'
                    WHEN m.status = 'BOUNCED_HARD' THEN 'HARD_BOUNCE'
                    ELSE 'UNSUBSCRIBE' END::"SuppressionReason",
               'seed', ${campaign.id}::uuid, m.id, now()
        FROM seed_msg m
        WHERE m.status = 'BOUNCED_HARD'
           OR (m.delivered_at IS NOT NULL AND (m.r_unsub < 0.003 OR m.r_complaint < 0.0005))
        ON CONFLICT (email) DO NOTHING`;
    },
    { timeout: 600_000, maxWait: 30_000 },
  );
  console.info(`${name}: ${opts.recipients} recipients`);
}

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to seed with NODE_ENV=production");
  }
  const options = parseOptions();
  console.info("seed options", options);

  const { brands, lists, templates } = await seedBase();
  const byBrand = (slug: string) => {
    const i = brands.findIndex((b) => b.slug === slug);
    const brand = brands[i];
    const list = lists[i];
    const template = templates[i];
    if (!brand || !list || !template) throw new Error(`Seed brand ${slug} incomplete`);
    return { brand, list, template };
  };
  const stakes = byBrand("stakes");
  const x7 = byBrand("x7");

  await seedContacts(options.contacts, { stakes: stakes.list.id, x7: x7.list.id });

  const pairIds = (
    await prisma.sendingPair.findMany({
      where: { status: "ACTIVE" },
      orderBy: { number: "asc" },
      select: { id: true },
    })
  ).map((p) => p.id);

  const today = utcDayStart(new Date());
  // Spread campaigns over the past ~50 days (inside the event partitions created by migration).
  const spacingDays = Math.max(1, Math.floor(48 / Math.max(1, options.campaigns)));
  for (let i = 0; i < options.campaigns; i++) {
    const target = i % 2 === 0 ? stakes : x7;
    const startedAt = new Date(
      addUtcDays(today, -(options.campaigns - i) * spacingDays - 1).getTime() + 9 * 3_600_000,
    );
    await seedCampaign({
      index: i,
      brandId: target.brand.id,
      listId: target.list.id,
      templateId: target.template.id,
      pairIds,
      recipients: options.recipients,
      startedAt,
    });
  }

  const first = await prisma.event.findFirst({
    orderBy: { occurredAt: "asc" },
    select: { occurredAt: true },
  });
  if (first) {
    const days = utcDaysBetween(first.occurredAt, today);
    const rows = await rollupDays(prisma, days);
    console.info(`rollups: ${days.length} days, ${rows} daily_stat rows`);
  }

  const [contacts, messages, events] = await Promise.all([
    prisma.contact.count(),
    prisma.message.count(),
    prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*) AS n FROM event`),
  ]);
  console.info(`done: ${contacts} contacts, ${messages} messages, ${events[0]?.n ?? 0} events`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
