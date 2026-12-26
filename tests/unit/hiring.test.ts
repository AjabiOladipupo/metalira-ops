import { describe, expect, it } from "vitest";

import { countWords, deletedOn, noCounts } from "@/lib/hiring";
import { canAccessHref } from "@/lib/nav";
import { addApplicantSpec } from "@/server/people/hiring";

describe("hiring (slice 5.4a)", () => {
  it("is deleted 6 months from the decision, month ends held back", () => {
    expect(deletedOn("2027-01-15T10:00:00Z")).toBe("2027-07-15");
    expect(deletedOn("2027-08-31T10:00:00Z")).toBe("2028-02-29");
    expect(deletedOn("2026-12-26T23:30:00Z")).toBe("2027-06-26");
  });

  it("counts who is still in the running", () => {
    expect(countWords({ ...noCounts(), new: 2, offer: 1, hired: 1, not_successful: 3 })).toBe(
      "7 applicants, 3 still in the running, 1 hired",
    );
  });

  it("keeps only what is needed to shortlist", () => {
    expect(Object.keys(addApplicantSpec.schema.shape).sort()).toEqual(
      ["email", "firstName", "lastName", "openingId", "phone", "summary"].sort(),
    );
  });

  it("opens for owner, super admin and HR only", () => {
    for (const role of ["owner", "super_admin", "hr"] as const) {
      expect(canAccessHref(role, "/app/people/hiring")).toBe(true);
    }
    for (const role of ["admin", "ops_manager", "finance", "line_manager"] as const) {
      expect(canAccessHref(role, "/app/people/hiring")).toBe(false);
    }
  });
});
