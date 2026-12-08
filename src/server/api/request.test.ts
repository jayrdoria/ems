import { describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import { clientIp, readJsonBody } from "./request";

const jsonRequest = (body: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", {
    method: "POST",
    body,
    headers: { "content-type": "application/json", ...headers },
  });

async function errorOf(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("expected an ApiError");
}

describe("readJsonBody", () => {
  it("parses JSON", async () => {
    expect(await readJsonBody(jsonRequest('{"a":1}'))).toEqual({ a: 1 });
  });

  it("accepts +json media types", async () => {
    const req = jsonRequest("{}", { "content-type": "application/merge-patch+json" });
    expect(await readJsonBody(req)).toEqual({});
  });

  it("rejects a non-JSON content type with 415", async () => {
    const req = jsonRequest("{}", { "content-type": "text/plain" });
    expect((await errorOf(readJsonBody(req))).status).toBe(415);
  });

  it("rejects bodies over the cap with 413, even without content-length", async () => {
    const big = JSON.stringify({ s: "x".repeat(2_000) });
    expect((await errorOf(readJsonBody(jsonRequest(big), 1_000))).status).toBe(413);
  });

  it("rejects invalid and empty JSON with 400", async () => {
    expect((await errorOf(readJsonBody(jsonRequest("{nope")))).status).toBe(400);
    expect((await errorOf(readJsonBody(jsonRequest("  ")))).status).toBe(400);
  });
});

describe("clientIp", () => {
  it("prefers X-Real-IP, then the first X-Forwarded-For hop", () => {
    expect(
      clientIp(new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1" })),
    ).toBe("203.0.113.7");
    expect(clientIp(new Headers({ "x-forwarded-for": "198.51.100.1, 10.0.0.1" }))).toBe(
      "198.51.100.1",
    );
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
