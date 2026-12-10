/**
 * Local "internet" for KumoMTA (dev only, never deployed). Behaviour by recipient local part:
 *
 *   bounce-hard*  → 550 5.1.1 at RCPT            (Kumo Bounce, InvalidRecipient)
 *   bounce-soft*  → 552 5.2.2 at RCPT            (Kumo Bounce, QuotaIssues)
 *   defer*        → 451 4.3.0 at RCPT            (Kumo TransientFailure, then Expiration)
 *   complain*     → 250, then an ARF report to the return path   (Kumo Feedback)
 *   oob*          → 250, then a DSN 5.1.1 to the return path     (Kumo OOB)
 *   load*         → 250, counted only (load tests: no Mailpit copy) (Kumo Delivery)
 *   anything else → 250, copied to Mailpit for inspection        (Kumo Delivery)
 *
 * GET  :8090/stats  → counters per outcome;  GET :8090/clients → connections per client IP;
 * POST :8090/reset → zero both.
 */
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createTransport } from "nodemailer";
import { SMTPServer, type SMTPServerAddress } from "smtp-server";

const SMTP_PORT = Number(process.env.MOCK_SMTP_PORT ?? 2525);
const HTTP_PORT = Number(process.env.MOCK_HTTP_PORT ?? 8090);
const MAILPIT = { host: process.env.MAILPIT_HOST ?? "mailpit", port: 1025 };
const KUMO = { host: process.env.KUMO_SMTP_HOST ?? "kumomta", port: 25 };
const MAX_MESSAGE_BYTES = 2_000_000;

type Outcome = "accepted" | "bounce_hard" | "bounce_soft" | "deferred" | "complaint" | "oob";
const stats: Record<Outcome, number> = {
  accepted: 0,
  bounce_hard: 0,
  bounce_soft: 0,
  deferred: 0,
  complaint: 0,
  oob: 0,
};

/** SMTP connections per client IP: proves mail arrived through a KumoProxy (`mta:smoke --via-proxy`). */
const clients: Record<string, number> = {};

const mailpit = createTransport({ ...MAILPIT, secure: false, ignoreTLS: true });
const kumo = createTransport({ ...KUMO, secure: false, ignoreTLS: true, name: "mock-isp.test" });

const localPart = (address: string) => address.split("@")[0]?.toLowerCase() ?? "";

function smtpError(code: number, message: string): Error {
  return Object.assign(new Error(message), { responseCode: code });
}

function rcptOutcome(address: string): Error | null {
  const local = localPart(address);
  if (local.startsWith("bounce-hard")) {
    stats.bounce_hard++;
    return smtpError(550, "5.1.1 Recipient address rejected: User unknown");
  }
  if (local.startsWith("bounce-soft")) {
    stats.bounce_soft++;
    return smtpError(552, "5.2.2 Mailbox full");
  }
  if (local.startsWith("defer")) {
    stats.deferred++;
    return smtpError(451, "4.3.0 Temporary failure, try again later");
  }
  return null;
}

const headersOf = (raw: string) => raw.slice(0, Math.max(0, raw.search(/\r?\n\r?\n/)));

function arfReport(returnPath: string, recipient: string, original: string): string {
  const boundary = `arf-${randomUUID()}`;
  return [
    "From: Feedback Loop <fbl@mock-isp.test>",
    `To: <${returnPath}>`,
    "Subject: Abuse report",
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@mock-isp.test>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=feedback-report; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "This is an email abuse report (mock).",
    "",
    `--${boundary}`,
    "Content-Type: message/feedback-report",
    "",
    "Feedback-Type: abuse",
    "User-Agent: ems-mock-receiver/1.0",
    "Version: 1",
    `Original-Mail-From: <${returnPath}>`,
    `Original-Rcpt-To: <${recipient}>`,
    `Arrival-Date: ${new Date().toUTCString()}`,
    `Reported-Domain: ${returnPath.split("@")[1]?.replace(/^bounce\./, "") ?? ""}`,
    "",
    `--${boundary}`,
    "Content-Type: message/rfc822",
    "",
    original.replace(/\r?\n/g, "\r\n"),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

function dsnReport(returnPath: string, recipient: string, original: string): string {
  const boundary = `dsn-${randomUUID()}`;
  return [
    "From: Mail Delivery System <mailer-daemon@mock-isp.test>",
    `To: <${returnPath}>`,
    "Subject: Undelivered Mail Returned to Sender",
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@mock-isp.test>`,
    "Auto-Submitted: auto-replied",
    "MIME-Version: 1.0",
    `Content-Type: multipart/report; report-type=delivery-status; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Your message could not be delivered (mock).",
    "",
    `--${boundary}`,
    "Content-Type: message/delivery-status",
    "",
    "Reporting-MTA: dns; mock-isp.test",
    `Arrival-Date: ${new Date().toUTCString()}`,
    "",
    `Final-Recipient: rfc822; ${recipient}`,
    "Action: failed",
    "Status: 5.1.1",
    `Diagnostic-Code: smtp; 550 5.1.1 <${recipient}>: Recipient address rejected: User unknown`,
    "",
    `--${boundary}`,
    "Content-Type: text/rfc822-headers",
    "",
    headersOf(original).replace(/\r?\n/g, "\r\n"),
    "",
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

async function afterAccept(from: string, recipients: string[], raw: string): Promise<void> {
  for (const to of recipients) {
    const local = localPart(to);
    if (local.startsWith("complain")) {
      stats.complaint++;
      await kumo.sendMail({
        envelope: { from: "fbl@mock-isp.test", to: from },
        raw: arfReport(from, to, raw),
      });
    } else if (local.startsWith("oob")) {
      stats.oob++;
      await kumo.sendMail({
        envelope: { from: "mailer-daemon@mock-isp.test", to: from },
        raw: dsnReport(from, to, raw),
      });
    } else {
      stats.accepted++;
      if (!local.startsWith("load")) await mailpit.sendMail({ envelope: { from, to }, raw });
    }
  }
}

const smtp = new SMTPServer({
  name: "mx.mock-isp.test",
  authOptional: true,
  disabledCommands: ["STARTTLS", "AUTH"],
  size: MAX_MESSAGE_BYTES,
  logger: false,
  onConnect(session, callback) {
    const ip = session.remoteAddress.replace(/^::ffff:/, "");
    clients[ip] = (clients[ip] ?? 0) + 1;
    callback();
  },
  onRcptTo(address: SMTPServerAddress, _session, callback) {
    callback(rcptOutcome(address.address) ?? undefined);
  },
  onData(stream, session, callback) {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk: Buffer) => chunks.push(chunk));
    stream.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const from = session.envelope.mailFrom ? session.envelope.mailFrom.address : "";
      const to = session.envelope.rcptTo.map((r) => r.address);
      callback();
      afterAccept(from, to, raw).catch((err: unknown) =>
        console.error("mock follow-up failed", err),
      );
    });
  },
});

smtp.listen(SMTP_PORT, "0.0.0.0", () => console.info(`mock receiver SMTP on :${SMTP_PORT}`));

createHttpServer((req, res) => {
  if (req.url === "/stats" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(stats));
  } else if (req.url === "/clients" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(clients));
  } else if (req.url === "/reset" && req.method === "POST") {
    for (const key of Object.keys(stats) as Outcome[]) stats[key] = 0;
    for (const key of Object.keys(clients)) delete clients[key];
    res.writeHead(204).end();
  } else {
    res.writeHead(404).end();
  }
}).listen(HTTP_PORT, "0.0.0.0", () => console.info(`mock receiver HTTP on :${HTTP_PORT}`));
