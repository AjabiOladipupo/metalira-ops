/**
 * Slice PDF.1, security review L1: a document's moment for its PDF style is never "now". A row with
 * no posting or release time (a legacy row) falls back to its issue date, then to when it was made.
 */
import { describe, expect, it } from "vitest";

import { documentMoment } from "@/server/pdf/document-style";

describe("documentMoment", () => {
  it("takes the most exact moment that is set", () => {
    expect(documentMoment("2026-10-31T10:00:00Z", "2026-10-31", "2026-10-30T09:00:00Z")).toBe(
      "2026-10-31T10:00:00Z",
    );
  });

  it("falls back to the issue date, as the end of that day in Lagos, when there's no posting time", () => {
    expect(documentMoment(null, "2026-10-31", "2026-10-30T09:00:00Z")).toBe(
      "2026-10-31T23:59:59.999+01:00",
    );
    expect(documentMoment(undefined, null, "2026-10-30T09:00:00Z")).toBe("2026-10-30T09:00:00Z");
  });

  it("never means 'now': with nothing set it throws", () => {
    expect(() => documentMoment(null, undefined, null)).toThrow();
  });
});
