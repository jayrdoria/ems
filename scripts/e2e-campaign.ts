/**
 * End-to-end campaign check through the public API and the running stack:
 * sign in → create campaign on a list → schedule → dispatcher + injectors (worker) → KumoMTA
 * → mock receiver. Passes when the campaign completes and every recipient was accepted.
 *
 *   printf '%s' "$PW" | docker compose exec -T app pnpm e2e:campaign --email admin@ems.test --list "Seed — Brand A"
 */
import { cliArgs } from "@/lib/cli-args";
import { parseArgs } from "node:util";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const MOCK = process.env.E2E_MOCK_URL ?? "http://mock-receiver:8090";

let cookie = "";
async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    redirect: "manual",
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      cookie,
      ...(init.headers ?? {}),
    },
  });
  const setCookie = res.headers.getSetCookie();
  if (setCookie.length) {
    const jar = new Map(
      cookie
        .split("; ")
        .filter(Boolean)
        .map((c) => [c.split("=")[0], c]),
    );
    for (const c of setCookie) jar.set(c.split("=")[0], c.split(";")[0] ?? "");
    cookie = [...jar.values()].join("; ");
  }
  if (res.status >= 400)
    throw new Error(`${init.method ?? "GET"} ${path} → ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

const mockAccepted = async () =>
  ((await (await fetch(`${MOCK}/stats`)).json()) as { accepted: number }).accepted;

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: cliArgs(),
    options: {
      email: { type: "string" },
      list: { type: "string" },
      timeout: { type: "string", default: "300" },
    },
  });
  if (!values.email || !values.list) throw new Error("--email and --list are required");
  const password = await readStdin();

  const { csrfToken } = await api<{ csrfToken: string }>("/api/auth/csrf");
  await api("/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      csrfToken,
      email: values.email,
      password,
      callbackUrl: `${BASE}/`,
    }),
  });
  const me = await api<{ user: { email: string } }>("/api/v1/me");
  console.info(`signed in as ${me.user.email}`);

  const { lists } = await api<{
    lists: { id: string; name: string; brandId: string | null; memberCount: number }[];
  }>("/api/v1/lists");
  const list = lists.find((l) => l.name === values.list);
  if (!list?.brandId) throw new Error(`List "${values.list}" not found or has no brand`);
  const { templates } = await api<{ templates: { id: string }[] }>(
    `/api/v1/templates?brandId=${list.brandId}`,
  );
  const template = templates[0];
  if (!template) throw new Error("No template for the list's brand");

  const { campaign } = await api<{ campaign: { id: string } }>("/api/v1/campaigns", {
    method: "POST",
    body: JSON.stringify({
      name: `E2E ${new Date().toISOString()}`,
      brandId: list.brandId,
      templateId: template.id,
      listId: list.id,
      subject: "Hello {{first_name|there}}",
      preheader: "End-to-end check",
    }),
  });
  const { estimatedRecipients } = await api<{ estimatedRecipients: number }>(
    `/api/v1/campaigns/${campaign.id}`,
  );
  const before = await mockAccepted();
  const scheduled = await api<{ campaign: { status: string } }>(
    `/api/v1/campaigns/${campaign.id}/schedule`,
    { method: "POST" },
  );
  console.info(
    `campaign ${campaign.id}: ${scheduled.campaign.status}, ~${estimatedRecipients} recipients`,
  );

  const started = Date.now();
  const deadline = started + Number(values.timeout) * 1000;
  for (;;) {
    await new Promise((r) => setTimeout(r, 5_000));
    const { campaign: c } = await api<{ campaign: { status: string; totalRecipients: number } }>(
      `/api/v1/campaigns/${campaign.id}`,
    );
    const { summary } = await api<{
      summary: { injected: number; byStatus: Record<string, number> };
    }>(`/api/v1/campaigns/${campaign.id}/summary`);
    const accepted = (await mockAccepted()) - before;
    console.info(
      `${Math.round((Date.now() - started) / 1000)}s ${c.status} recipients=${c.totalRecipients} injected=${summary.injected} accepted=${accepted} ${JSON.stringify(summary.byStatus)}`,
    );
    if (c.status === "COMPLETED" && accepted >= c.totalRecipients) {
      console.info(
        `PASS: ${c.totalRecipients} recipients injected and accepted by the mock receiver`,
      );
      return;
    }
    if (Date.now() > deadline) throw new Error("Timed out before the campaign completed");
  }
}

main().catch((error: unknown) => {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
