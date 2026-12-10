import { z } from "zod";

/** KumoMTA HTTP injection (ADR-0001). One finished message per request (D10 B). */
export interface MtaConfig {
  url: string;
  user: string;
  password: string;
  timeoutMs?: number;
}

export interface InjectInput {
  envelopeFrom: string;
  to: string;
  raw: Buffer;
  /** EMS Message.id → Kumo meta "extra" → log records + X-KumoRef (ADR-0002). */
  emsId: string;
}

const injectResponseSchema = z.object({
  success_count: z.number(),
  fail_count: z.number(),
  failed_recipients: z.array(z.string()),
  errors: z.array(z.string()),
});

export class MtaError extends Error {
  override name = "MtaError";
  constructor(
    message: string,
    /** true when retrying the same message later can succeed (network, 5xx, 429). */
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
  }
}

export async function injectMessage(config: MtaConfig, input: InjectInput): Promise<void> {
  const body = JSON.stringify({
    envelope_sender: input.envelopeFrom,
    content: input.raw.toString("utf8"),
    // The message is final (D10-B). Without this KumoMTA renders the content as a Jinja
    // template: unknown merge tags such as {{customer.id}} from other tools fail the message,
    // and sender-controlled text would be evaluated by the MTA (template injection).
    template_dialect: "Static",
    recipients: [{ email: input.to, metadata: { ems_id: input.emsId } }],
    // Carry our id into the supplemental trace header so ARF reports map back (ADR-0002).
    trace_headers: {
      supplemental_header: true,
      include_meta_names: ["tenant", "campaign", "extra"],
    },
  });

  let response: Response;
  try {
    response = await fetch(`${config.url.replace(/\/+$/, "")}/api/inject/v1`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString("base64")}`,
      },
      body,
      signal: AbortSignal.timeout(config.timeoutMs ?? 15_000),
    });
  } catch (error) {
    throw new MtaError(
      `MTA unreachable: ${error instanceof Error ? error.message : String(error)}`,
      true,
    );
  }

  const text = await response.text();
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 429;
    throw new MtaError(
      `MTA rejected injection (${response.status}): ${text.slice(0, 300)}`,
      retryable,
      response.status,
    );
  }
  const parsed = injectResponseSchema.safeParse(JSON.parse(text || "{}"));
  if (!parsed.success) throw new MtaError("Unexpected MTA response", true, response.status);
  if (parsed.data.fail_count > 0 || parsed.data.success_count !== 1) {
    throw new MtaError(
      `MTA did not accept the message: ${parsed.data.errors.join("; ").slice(0, 300)}`,
      false,
    );
  }
}

const suspendResponseSchema = z.object({ id: z.string().uuid() });

async function adminCall(
  config: MtaConfig,
  method: "POST" | "DELETE",
  body: unknown,
): Promise<string> {
  const response = await fetch(`${config.url.replace(/\/+$/, "")}/api/admin/suspend/v1`, {
    method,
    headers: {
      "content-type": "application/json",
      authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString("base64")}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
  });
  const text = await response.text();
  if (!response.ok)
    throw new MtaError(
      `MTA suspend call failed (${response.status}): ${text.slice(0, 200)}`,
      response.status >= 500,
      response.status,
    );
  return text;
}

/**
 * Pauses delivery of mail already queued in KumoMTA (ADR-0001). Omit campaign and tenant to
 * suspend everything (kill switch). Returns the suspension id, needed to lift it.
 */
export async function suspendInMta(
  config: MtaConfig,
  target: { campaign?: string; tenant?: string },
  reason: string,
  duration = "24h",
): Promise<string> {
  const text = await adminCall(config, "POST", { ...target, reason, duration });
  return suspendResponseSchema.parse(JSON.parse(text)).id;
}

export async function cancelMtaSuspension(config: MtaConfig, id: string): Promise<void> {
  await adminCall(config, "DELETE", { id });
}

/**
 * Makes KumoMTA reload its policy data (generated pairs, DKIM and listener files) now instead of
 * within 5 minutes (ADR-0008). Granted to the "ems-app" group in acl.toml.
 */
export async function bumpConfigEpoch(config: MtaConfig): Promise<void> {
  const response = await fetch(`${config.url.replace(/\/+$/, "")}/api/admin/bump-config-epoch`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString("base64")}`,
    },
    signal: AbortSignal.timeout(config.timeoutMs ?? 10_000),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new MtaError(
      `MTA config reload failed (${response.status}): ${text.slice(0, 200)}`,
      false,
      response.status,
    );
  }
}
