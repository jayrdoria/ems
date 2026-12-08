import type { EventType, PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";

/** Unique, reserved-domain test data so fixtures never collide within one integration run. */
export async function createCampaignFixture(db: PrismaClient, opts: { recipients?: number } = {}) {
  const tag = randomUUID().slice(0, 8);
  const brand = await db.brand.create({
    data: { slug: `b-${tag}`, name: `Brand ${tag}`, fromName: `Brand ${tag}` },
  });
  const domain = await db.sendingDomain.create({ data: { name: `d-${tag}.test` } });
  // IPv6 documentation prefix (RFC 3849): unique per fixture, never routable.
  const ip = await db.sendingIp.create({
    data: { address: `2001:db8::${tag.slice(0, 4)}:${tag.slice(4, 8)}` },
  });
  const pair = await db.sendingPair.create({
    data: {
      number: parseInt(tag.slice(0, 7), 16) + 1,
      domainId: domain.id,
      ipId: ip.id,
      hostname: `mail.d-${tag}.test`,
      status: "ACTIVE",
    },
  });
  const list = await db.contactList.create({ data: { name: `List ${tag}`, brandId: brand.id } });
  const template = await db.template.create({
    data: { name: `T ${tag}`, brandId: brand.id, html: "<p>x</p>", text: "x", sizeBytes: 8 },
  });
  const campaign = await db.campaign.create({
    data: {
      name: `C ${tag}`,
      brandId: brand.id,
      templateId: template.id,
      listId: list.id,
      subject: "s",
      status: "COMPLETED",
    },
  });

  const messages = [];
  for (let i = 0; i < (opts.recipients ?? 3); i++) {
    const contact = await db.contact.create({ data: { email: `r${i}-${tag}@example.com` } });
    messages.push(
      await db.message.create({
        data: {
          id: randomUUID(),
          campaignId: campaign.id,
          contactId: contact.id,
          pairId: pair.id,
          email: contact.email,
          status: "DELIVERED",
        },
      }),
    );
  }
  return { brand, pair, campaign, messages };
}

export interface EventSpec {
  type: EventType;
  at: Date;
  messageIndex?: number;
  machine?: boolean;
}

export async function insertEvents(
  db: PrismaClient,
  fixture: Awaited<ReturnType<typeof createCampaignFixture>>,
  specs: EventSpec[],
): Promise<void> {
  await db.event.createMany({
    data: specs.map((s) => {
      const message = fixture.messages[s.messageIndex ?? 0];
      return {
        id: randomUUID(),
        occurredAt: s.at,
        type: s.type,
        messageId: message?.id,
        contactId: message?.contactId,
        campaignId: fixture.campaign.id,
        pairId: fixture.pair.id,
        isMachine: s.machine ?? false,
      };
    }),
  });
}
