import { describe, expect, it } from "vitest";
import {
  isRoleAccount,
  mappingSchema,
  normalizeEmail,
  normalizeRow,
  parseConsentDate,
  suggestMapping,
} from "./normalize";

const brands = new Set(["brand-a", "brand-b"]);
const mapping = {
  email: "Email",
  first_name: "First",
  country: "Country",
  brand: "Brand",
  consent_date: "Consent",
};
const now = new Date("2026-12-08T12:00:00Z");

describe("normalizeEmail", () => {
  it("trims and lowercases", () => {
    expect(normalizeEmail("  Alice@Example.COM ")).toBe("alice@example.com");
  });
  it.each(["", "nope", "a b@example.com", "a@example.com,b@example.com", "<a@example.com>"])(
    "rejects %j",
    (v) => expect(normalizeEmail(v)).toBeNull(),
  );
});

describe("normalizeRow", () => {
  it("normalizes a full row", () => {
    const result = normalizeRow(
      {
        Email: " Bob@Example.com",
        First: " Bob\u0000 ",
        Country: "mt",
        Brand: "Brand-B",
        Consent: "2026-01-01",
      },
      mapping,
      { rejectRoleAccounts: false, defaultSource: "import:file.csv" },
      brands,
      now,
    );
    expect(result).toEqual({
      ok: true,
      contact: {
        email: "bob@example.com",
        firstName: "Bob",
        lastName: null,
        country: "MT",
        brand: "brand-b",
        source: "import:file.csv",
        consentSource: null,
        consentAt: "2026-01-01T00:00:00.000Z",
      },
    });
  });

  it("uses the default brand and ignores a malformed country", () => {
    const r = normalizeRow(
      { Email: "a@example.com", Country: "Malta" },
      mapping,
      { rejectRoleAccounts: false, defaultBrand: "brand-a" },
      brands,
      now,
    );
    expect(r.ok && r.contact.brand).toBe("brand-a");
    expect(r.ok && r.contact.country).toBeNull();
  });

  it.each([
    [{ Email: "" }, "Missing email"],
    [{ Email: "not-an-email" }, "Invalid email address"],
    [{ Email: "a@example.com", Brand: "acme" }, 'Unknown brand "acme"'],
    [{ Email: "a@example.com", Consent: "01/02/2026" }, "Invalid consent_date (expected ISO date)"],
  ])("rejects %j", (record, reason) => {
    const r = normalizeRow(record, mapping, { rejectRoleAccounts: false }, brands, now);
    expect(r).toMatchObject({ ok: false, reason });
  });

  it("rejects role accounts only when asked", () => {
    const row = { Email: "info@example.com" };
    expect(normalizeRow(row, mapping, { rejectRoleAccounts: false }, brands, now).ok).toBe(true);
    expect(normalizeRow(row, mapping, { rejectRoleAccounts: true }, brands, now)).toMatchObject({
      ok: false,
      reason: "Role account (shared mailbox)",
    });
    expect(isRoleAccount("information@example.com")).toBe(false);
  });
});

describe("parseConsentDate", () => {
  it("accepts dates and datetimes, treating a zoneless datetime as UTC", () => {
    expect(parseConsentDate("2026-03-04", now)?.toISOString()).toBe("2026-03-04T00:00:00.000Z");
    expect(parseConsentDate("2026-03-04 10:30", now)?.toISOString()).toBe(
      "2026-03-04T10:30:00.000Z",
    );
    expect(parseConsentDate("2026-03-04T10:30:00+02:00", now)?.toISOString()).toBe(
      "2026-03-04T08:30:00.000Z",
    );
  });
  it.each(["2026-02-30", "2026-13-01", "04-03-2026", "2027-06-01", "yesterday"])(
    "rejects %s",
    (v) => expect(parseConsentDate(v, now)).toBeNull(),
  );
});

describe("mappingSchema / suggestMapping", () => {
  it("requires email and forbids mapping one column twice", () => {
    expect(mappingSchema.safeParse({ first_name: "A" }).success).toBe(false);
    expect(mappingSchema.safeParse({ email: "A", first_name: "A" }).success).toBe(false);
    expect(mappingSchema.safeParse({ email: "A", bogus: "B" }).success).toBe(false);
    expect(mappingSchema.safeParse({ email: "A", first_name: "B" }).success).toBe(true);
  });

  it("suggests a mapping from common header names", () => {
    expect(suggestMapping(["E-mail", "First Name", "Surname", "consent_date", "Other"])).toEqual({
      email: "E-mail",
      first_name: "First Name",
      last_name: "Surname",
      consent_date: "consent_date",
    });
  });
});
