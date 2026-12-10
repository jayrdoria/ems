import { describe, expect, it } from "vitest";
import { isStaleActionError } from "./stale-action";

describe("isStaleActionError", () => {
  it("recognises Next's unknown server action errors", () => {
    const named = Object.assign(new Error("x"), { name: "UnrecognizedActionError" });
    expect(isStaleActionError(named)).toBe(true);
    expect(
      isStaleActionError(new Error('Server Action "6015…" was not found on the server.')),
    ).toBe(true);
  });
  it("ignores everything else", () => {
    expect(isStaleActionError(new Error("NEXT_REDIRECT"))).toBe(false);
    expect(isStaleActionError("Server Action was not found on the server")).toBe(false);
  });
});
