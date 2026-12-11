/**
 * End-to-end check of the local MTA stack (phase 7):
 *   app builds a message → KumoMTA (Basic auth) → mock receiver → Kumo log hook (HMAC) → app webhook
 *   → mta-events queue; accepted mail lands in Mailpit with a valid DKIM signature.
 *
 *   docker compose exec app pnpm mta:smoke
 *   ... pnpm mta:smoke --via-proxy   with docker-compose.proxy.yml (ADR-0008): also proves the
 *                                     mail reached the receiver through a KumoProxy container
 */
import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFile, writeFile } from "node:fs/promises";
import { dkimVerify } from "mailauth/lib/dkim/verify";
import { env } from "@/lib/env";
import { buildMessage, trackingBaseUrl } from "@/server/mail/build";
import { compileTemplate } from "@/server/mail/compile";
import { injectMessage, MtaError } from "@/server/mta/client";
import { mtaEventsQueue } from "@/server/queue/queues";

const MAILPIT = "http://mailpit:8025";
const run = randomUUID().slice(0, 8);

interface Case {
  local: string;
  expect: { type: string; classification?: string }[];
}

const CASES: Case[] = [
  { local: "ok", expect: [{ type: "Delivery" }] },
  { local: "bounce-hard", expect: [{ type: "Bounce", classification: "InvalidRecipient" }] },
  { local: "bounce-soft", expect: [{ type: "Bounce", classification: "QuotaIssues" }] },
  { local: "defer", expect: [{ type: "TransientFailure" }] },
  { local: "complain", expect: [{ type: "Delivery" }, { type: "Feedback" }] },
  { local: "oob", expect: [{ type: "Delivery" }, { type: "OOB" }] },
];

type LogRecord = Record<string, unknown> & {
  type: string;
  recipient?: string | string[];
  bounce_classification?: string;
  headers?: Record<string, unknown>;
  meta?: { extra?: { ems_id?: string } };
};

/**
 * The complainer of an ARF report is in the decoded X-KumoRef trace, not in `recipient`
 * (that is our own bounce mailbox, which received the report).
 */
function recipientOf(r: LogRecord): string {
  if (r.type === "Feedback") {
    const report = r.feedback_report as
      { supplemental_trace?: { recipient?: string }; original_rcpto_to?: string[] } | undefined;
    return report?.supplemental_trace?.recipient ?? report?.original_rcpto_to?.[0] ?? "";
  }
  return (Array.isArray(r.recipient) ? r.recipient[0] : r.recipient) ?? "";
}

async function main(): Promise<void> {
  const config = env();
  const mta = {
    url: config.MTA_INJECT_URL,
    user: config.MTA_INJECT_USER,
    password: config.MTA_INJECT_PASSWORD,
  };
  const failures: string[] = [];

  if (process.argv.includes("--via-proxy")) {
    await fetch("http://mock-receiver:8090/reset", { method: "POST" }); // count only this run's connections
  }

  // 1. The injection API refuses unauthenticated and pair-less requests.
  const anonymous = await fetch(`${mta.url}/api/inject/v1`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      envelope_sender: "a@b.test",
      content: "Subject: x\r\n\r\nx",
      recipients: [{ email: "ok@example.com" }],
    }),
  });
  console.info(`unauthenticated inject → ${anonymous.status}`);
  if (anonymous.status !== 401)
    failures.push(`unauthenticated inject returned ${anonymous.status}, expected 401`);

  try {
    await injectMessage(mta, {
      envelopeFrom: "bounces@bounce.sender1.test",
      to: "ok@example.com",
      raw: Buffer.from("From: a@sender1.test\r\nTo: ok@example.com\r\nSubject: no tenant\r\n\r\nx"),
      emsId: randomUUID(),
    });
    failures.push("inject without X-Tenant was accepted");
  } catch (error) {
    console.info(
      `inject without X-Tenant → refused (${error instanceof MtaError ? error.status : "?"})`,
    );
  }

  // 2. One message per mock pattern, built exactly like a real campaign message.
  const compiled = compileTemplate({
    html: '<html><body><p>Hi {{first_name|there}}</p><a href="https://example.com/x">Go</a></body></html>',
    text: "Hi {{first_name|there}}",
    brandName: "Brand A",
    postalAddress: "1 Example Street",
  });
  const sent = new Map<string, { emsId: string; email: string; case: Case }>();
  for (const c of CASES) {
    const emsId = randomUUID();
    const email = `${c.local}-${run}@example.com`;
    const built = await buildMessage(compiled, {
      messageId: emsId,
      campaign: {
        id: randomUUID(),
        subject: `Smoke ${c.local}`,
        preheader: null,
        trackOpens: true,
        trackClicks: true,
      },
      brand: {
        slug: "brand-a",
        name: "Brand A",
        fromName: "Brand A",
        fromLocalPart: "news",
        replyTo: null,
        postalAddress: "1 Example Street",
      },
      pair: { number: 1, domain: "sender1.test", hostname: "mail1.sender1.test" },
      contact: { email, firstName: "Smoke", lastName: null },
      trackingBaseUrl: trackingBaseUrl(config.TRACKING_BASE_URL, "sender1.test"),
      tokenSecret: config.TOKEN_SIGNING_SECRET,
    });
    await injectMessage(mta, {
      envelopeFrom: built.envelope.from,
      to: email,
      raw: built.raw,
      emsId,
    });
    sent.set(email, { emsId, email, case: c });
  }
  console.info(`injected ${sent.size} messages (run ${run})`);

  // 3. Wait for the log records to arrive through the signed webhook.
  const found = new Map<string, LogRecord[]>();
  const deadline = Date.now() + 120_000;
  let pending = [...sent.values()];
  while (pending.length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3_000));
    const jobs = await mtaEventsQueue().getJobs(
      ["waiting", "active", "completed", "failed", "delayed"],
      0,
      5_000,
    );
    found.clear();
    for (const job of jobs) {
      for (const record of job.data.records as LogRecord[]) {
        const email = recipientOf(record).toLowerCase();
        if (sent.has(email)) found.set(email, [...(found.get(email) ?? []), record]);
      }
    }
    pending = [...sent.values()].filter(
      ({ email, case: c }) =>
        !c.expect.every((e) =>
          (found.get(email) ?? []).some(
            (r) =>
              r.type === e.type &&
              (!e.classification || r.bounce_classification === e.classification),
          ),
        ),
    );
  }

  console.info("\npattern       expected                          received");
  for (const { email, emsId, case: c } of sent.values()) {
    const records = found.get(email) ?? [];
    const got = records.map(
      (r) =>
        `${r.type}${r.bounce_classification && r.bounce_classification !== "Uncategorized" ? `(${r.bounce_classification})` : ""}`,
    );
    const expected = c.expect.map(
      (e) => `${e.type}${e.classification ? `(${e.classification})` : ""}`,
    );
    const ok = c.expect.every((e) =>
      records.some(
        (r) =>
          r.type === e.type && (!e.classification || r.bounce_classification === e.classification),
      ),
    );
    console.info(
      `${ok ? "PASS" : "FAIL"} ${c.local.padEnd(12)} ${expected.join(" + ").padEnd(32)} ${[...new Set(got)].join(", ")}`,
    );
    if (!ok)
      failures.push(
        `${c.local}: expected ${expected.join(" + ")}, got ${got.join(", ") || "nothing"}`,
      );
    const delivery = records.find((r) => r.type === "Delivery" || r.type === "Bounce");
    if (
      delivery &&
      delivery.meta?.extra?.ems_id !== emsId &&
      delivery.headers?.["X-EMS-ID"] !== emsId
    ) {
      failures.push(`${c.local}: log record does not carry the EMS id (meta.extra / X-EMS-ID)`);
    }
  }

  // Keep samples of async records: phase 9 maps them back to messages.
  const samples = [...found.values()]
    .flat()
    .filter((r) => r.type === "OOB" || r.type === "Feedback");
  await writeFile("/tmp/mta-smoke-async-records.json", JSON.stringify(samples, null, 2));

  // 4. The accepted message is in Mailpit, DKIM-signed, routing headers stripped.
  const okEmail = `ok-${run}@example.com`;
  const search = (await (
    await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${okEmail}`)}`)
  ).json()) as {
    messages?: { ID: string }[];
  };
  const id = search.messages?.[0]?.ID;
  if (!id) {
    failures.push("accepted message not found in Mailpit");
  } else {
    const raw = await (await fetch(`${MAILPIT}/api/v1/message/${id}/raw`)).text();
    const head = raw.slice(0, raw.search(/\r?\n\r?\n/));
    const publicKey = (await readFile("/data/kumo-dkim/sender1.test.pub", "utf8")).replace(
      /-----[^-]+-----|\s/g,
      "",
    );
    const verdict = await dkimVerify(raw, {
      resolver: async (name: string, type: string) => {
        if (type === "TXT" && name === "ems1._domainkey.sender1.test")
          return [[`v=DKIM1; k=rsa; p=${publicKey}`]];
        throw Object.assign(new Error(`no record for ${name}`), { code: "ENOTFOUND" });
      },
    });
    const dkim = verdict.results?.[0]?.status?.result;
    console.info(
      `\nMailpit: DKIM-Signature ${/^DKIM-Signature:/im.test(head) ? "present" : "MISSING"}, verification: ${dkim}`,
    );
    if (dkim !== "pass") failures.push(`DKIM verification: ${dkim}`);
    if (/^X-Tenant:|^X-Campaign:/im.test(head))
      failures.push("X-Tenant / X-Campaign leaked to the recipient");
    if (!/^X-EMS-ID:/im.test(head)) failures.push("X-EMS-ID missing at the recipient");
  }

  // 5. With the proxy stack: every connection to the receiver came from a KumoProxy container.
  if (process.argv.includes("--via-proxy")) {
    const clients = (await (await fetch("http://mock-receiver:8090/clients")).json()) as Record<
      string,
      number
    >;
    const proxyIps = new Set<string>();
    for (let n = 1; n <= 4; n++) {
      const found = await lookup(`kumo-proxy-${n}`).catch(() => null);
      if (found) proxyIps.add(found.address);
    }
    const kumoIp = (await lookup("kumomta")).address;
    const viaProxy = Object.keys(clients).filter((ip) => proxyIps.has(ip));
    console.info(`
Receiver connections by client: ${JSON.stringify(clients)} (proxies: ${[...proxyIps].join(", ")})`);
    if (viaProxy.length === 0)
      failures.push("no connection reached the receiver through a KumoProxy");
    if (clients[kumoIp])
      failures.push(`KumoMTA (${kumoIp}) connected to the receiver directly, bypassing the proxy`);
  }

  await mtaEventsQueue().close();
  if (failures.length) {
    console.error(`\nFAILED:\n - ${failures.join("\n - ")}`);
    process.exitCode = 1;
  } else {
    console.info("\nAll MTA smoke checks passed.");
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
