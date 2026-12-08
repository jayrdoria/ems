import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { env } from "@/lib/env";
import { signWebhook } from "@/server/mta/webhook";
import { mtaEventsQueue } from "@/server/queue/queues";

// The route is public; Auth.js is never called, but its module cannot load under plain Node ESM.
vi.mock("@/auth", () => ({ auth: async () => null }));
const { POST } = await import("./route");

const ctx = { params: Promise.resolve({}) };

function request(body: string, headers: Record<string, string>) {
  return new NextRequest("http://localhost/api/v1/webhooks/mta", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });
}

function signed(body: string, timestamp = String(Math.floor(Date.now() / 1000))) {
  return request(body, {
    "x-ems-timestamp": timestamp,
    "x-ems-signature": signWebhook(env().MTA_WEBHOOK_SECRET, timestamp, body),
  });
}

afterAll(async () => {
  await mtaEventsQueue().close();
});

describe("POST /api/v1/webhooks/mta", () => {
  it("queues a correctly signed batch and answers 202", async () => {
    const marker = `marker-${Date.now()}@example.com`;
    const res = await POST(signed(JSON.stringify([{ type: "Delivery", recipient: marker }])), ctx);
    expect(res.status).toBe(202);
    const jobs = await mtaEventsQueue().getJobs(["waiting", "active", "completed"], 0, 1_000);
    expect(jobs.some((j) => j.data.records.some((r) => r.recipient === marker))).toBe(true);
  });

  it("401 for a bad or missing signature (Kumo keeps retrying, nothing is lost)", async () => {
    const body = JSON.stringify([{ type: "Delivery" }]);
    expect((await POST(request(body, {}), ctx)).status).toBe(401);
    const forged = request(body, {
      "x-ems-timestamp": String(Math.floor(Date.now() / 1000)),
      "x-ems-signature": signWebhook("not-the-secret-not-the-secret-xx", "1", body),
    });
    expect((await POST(forged, ctx)).status).toBe(401);
  });

  it("401 for a replayed request outside the window", async () => {
    const old = String(Math.floor(Date.now() / 1000) - 3_600);
    expect((await POST(signed(JSON.stringify([{ type: "Delivery" }]), old), ctx)).status).toBe(401);
  });

  it("400 for a signed but malformed batch (Kumo drops it)", async () => {
    expect((await POST(signed("{not json"), ctx)).status).toBe(400);
    expect((await POST(signed("[]"), ctx)).status).toBe(400);
    expect((await POST(signed('[{"no":"type"}]'), ctx)).status).toBe(400);
  });
});
