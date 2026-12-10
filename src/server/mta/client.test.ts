import { afterEach, describe, expect, it, vi } from "vitest";
import { injectMessage, MtaError } from "./client";

const config = { url: "http://kumomta:8000/", user: "ems", password: "p".repeat(20) };
const input = {
  envelopeFrom: "bounces@bounce.sender1.test",
  to: "a@example.com",
  raw: Buffer.from("Subject: x\r\n\r\nbody"),
  emsId: "01a255f8-5ccb-7781-910f-4e5799f5c5fe",
};

const ok = { success_count: 1, fail_count: 0, failed_recipients: [], errors: [] };

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(
    async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }),
  );
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("injectMessage", () => {
  it("posts one message with Basic auth, per-recipient metadata and trace headers", async () => {
    const fetchMock = mockFetch(200, ok);
    await injectMessage(config, input);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://kumomta:8000/api/inject/v1");
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from(`ems:${config.password}`).toString("base64")}`,
    );
    const body = JSON.parse(String(init.body));
    // The content must never be rendered by KumoMTA's template engine.
    expect(body.template_dialect).toBe("Static");
    expect(body).toMatchObject({
      envelope_sender: "bounces@bounce.sender1.test",
      content: "Subject: x\r\n\r\nbody",
      recipients: [{ email: "a@example.com", metadata: { ems_id: input.emsId } }],
      trace_headers: {
        supplemental_header: true,
        include_meta_names: ["tenant", "campaign", "extra"],
      },
    });
  });

  it.each([
    [500, true],
    [503, true],
    [429, true],
    [401, false],
    [400, false],
  ])("HTTP %i → MtaError retryable=%s", async (status, retryable) => {
    mockFetch(status, "nope");
    await expect(injectMessage(config, input)).rejects.toMatchObject({
      name: "MtaError",
      retryable,
      status,
    });
  });

  it("treats a per-message failure in a 200 response as permanent", async () => {
    mockFetch(200, {
      ...ok,
      success_count: 0,
      fail_count: 1,
      errors: ["X-Tenant header with value pair-<n> is required"],
    });
    await expect(injectMessage(config, input)).rejects.toMatchObject({ retryable: false });
  });

  it("treats network errors as retryable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("fetch failed"))),
    );
    const error = await injectMessage(config, input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MtaError);
    expect((error as MtaError).retryable).toBe(true);
  });
});
