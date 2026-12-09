import { describe, expect, it } from "vitest";
import { CONTACT_FIELDS } from "@/server/import/normalize";
import { fieldForColumn, MAPPABLE_FIELDS, mappingProblems } from "./import-mapping";

describe("import mapping (wizard)", () => {
  const columns = ["Email", "First", "Last"];

  it("covers every server-side contact field", () => {
    expect([...MAPPABLE_FIELDS].sort()).toEqual([...CONTACT_FIELDS].sort());
  });

  it("requires the email column", () => {
    expect(mappingProblems({ first_name: "First" }, columns)).toEqual([
      "Choose the column that holds the email address.",
    ]);
  });

  it("accepts a valid mapping", () => {
    expect(mappingProblems({ email: "Email", first_name: "First" }, columns)).toEqual([]);
  });

  it("rejects a column mapped twice and unknown columns", () => {
    const problems = mappingProblems(
      { email: "Email", first_name: "Email", last_name: "Nope" },
      columns,
    );
    expect(problems).toHaveLength(2);
    expect(problems.join(" ")).toContain("Nope");
    expect(problems.join(" ")).toContain("only be mapped once: Email");
  });

  it("finds the field a column is mapped to", () => {
    expect(fieldForColumn({ email: "Email" }, "Email")).toBe("email");
    expect(fieldForColumn({ email: "Email" }, "First")).toBeUndefined();
  });
});
