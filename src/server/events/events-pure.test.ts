import { describe, expect, it } from "vitest";
import { mapKumoRecord, type MappedRecord } from "./kumo-records";
import { isBotClick, isMachineOpen } from "./machine";

const EMS_ID = "01a255f8-5ccb-7781-910f-4e5799f5c5fe";
const base = {
  id: "e22f4c3df31511f1bd772a2680a9b975",
  timestamp: 1_796_741_073,
  recipient: "Ok@Example.com",
};

const map = (r: Record<string, unknown>) => mapKumoRecord(r) as MappedRecord;

describe("mapKumoRecord", () => {
  it("maps a delivery with the EMS id from meta.extra", () => {
    const m = map({ ...base, type: "Delivery", meta: { extra: { ems_id: EMS_ID } } });
    expect(m).toMatchObject({ type: "DELIVERED", emsId: EMS_ID, recipient: "ok@example.com" });
    expect(m.occurredAt.toISOString()).toBe("2026-12-08T14:44:33.000Z");
  });

  it("falls back to the X-EMS-ID header (any case)", () => {
    expect(map({ ...base, type: "Delivery", headers: { "X-Ems-ID": EMS_ID } }).emsId).toBe(EMS_ID);
  });

  it.each([
    ["InvalidRecipient", "BOUNCE_HARD"],
    ["BadDomain", "BOUNCE_HARD"],
    ["InactiveMailbox", "BOUNCE_HARD"],
    ["QuotaIssues", "BOUNCE_SOFT"],
    ["Uncategorized", "BOUNCE_SOFT"],
  ])("Bounce %s → %s", (classification, type) => {
    expect(map({ ...base, type: "Bounce", bounce_classification: classification }).type).toBe(type);
  });

  it("maps OOB by classification and keeps the bounce domain for matching", () => {
    const m = map({
      ...base,
      type: "OOB",
      queue: "bounce.sender1.test",
      bounce_classification: "InvalidRecipient",
    });
    expect(m).toMatchObject({
      type: "BOUNCE_HARD",
      emsId: null,
      bounceDomain: "bounce.sender1.test",
    });
  });

  it("takes the complainer and EMS id from the ARF supplemental trace", () => {
    const m = map({
      ...base,
      type: "Feedback",
      recipient: "bounces@bounce.sender1.test",
      feedback_report: {
        supplemental_trace: { recipient: "c@example.com", extra: { ems_id: EMS_ID } },
      },
    });
    expect(m).toMatchObject({ type: "COMPLAINT", recipient: "c@example.com", emsId: EMS_ID });
  });

  it("deferrals, expirations and admin bounces", () => {
    expect(map({ ...base, type: "TransientFailure" }).type).toBe("DEFERRED");
    expect(map({ ...base, type: "Expiration" }).type).toBe("BOUNCE_SOFT");
    expect(map({ ...base, type: "AdminBounce" }).type).toBeNull();
  });

  it("gives the same record the same dedupe key, and a retry attempt a new one", () => {
    const a = map({ ...base, type: "TransientFailure", num_attempts: 1 });
    expect(map({ ...base, type: "TransientFailure", num_attempts: 1 }).dedupeKey).toBe(a.dedupeKey);
    expect(map({ ...base, type: "TransientFailure", num_attempts: 2 }).dedupeKey).not.toBe(
      a.dedupeKey,
    );
  });

  it("rejects records without the required fields", () => {
    expect(mapKumoRecord({ type: "Delivery" })).toHaveProperty("error");
    expect(
      mapKumoRecord({ ...base, type: "Delivery", meta: { extra: { ems_id: "not-a-uuid" } } }),
    ).toMatchObject({
      emsId: null,
    });
  });
});

describe("machine opens and bot clicks", () => {
  const human = {
    ip: "203.0.113.5",
    userAgent: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131",
    method: "GET",
  };

  it("treats Apple MPP, scanners and instant opens as machine opens", () => {
    expect(isMachineOpen(human, 3600)).toBe(false);
    expect(isMachineOpen({ ...human, ip: "17.58.1.2" }, 3600)).toBe(true);
    expect(isMachineOpen({ ...human, userAgent: "Mozilla/5.0" }, 3600)).toBe(true);
    expect(isMachineOpen({ ...human, userAgent: "Barracuda Sentinel" }, 3600)).toBe(true);
    expect(isMachineOpen({ ...human, userAgent: null }, 3600)).toBe(true);
    expect(isMachineOpen(human, 2)).toBe(true);
  });

  it("flags HEAD requests, scanners, instant clicks and multi-link bursts", () => {
    expect(isBotClick(human, 3600, 0)).toBe(false);
    expect(isBotClick({ ...human, method: "HEAD" }, 3600, 0)).toBe(true);
    expect(isBotClick({ ...human, userAgent: "Microsoft Office/16.0 SafeLinks" }, 3600, 0)).toBe(
      true,
    );
    expect(isBotClick(human, 4, 0)).toBe(true);
    expect(isBotClick(human, 3600, 2)).toBe(true);
  });
});
