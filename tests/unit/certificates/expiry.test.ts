import { describe, expect, it } from "vitest";

import {
  CERTIFICATE_NUMBER,
  certificateGaps,
  certificateState,
  daysBetween,
  endOfMonth,
  expiryLabel,
  gapNote,
  maskCertificateNumber,
  numberLast4,
  windowFrom,
} from "@/lib/certificates/expiry";
import { CERTIFICATE_PRESETS, findPreset, presetsFor } from "@/lib/certificates/presets";

const TODAY = "2026-12-04";

describe("certificateState", () => {
  it("is valid on its expiry date and expired from the day after", () => {
    expect(certificateState("2026-12-04", 30, TODAY)).toEqual({ state: "expiring", daysLeft: 0 });
    expect(certificateState("2026-12-03", 30, TODAY)).toEqual({ state: "expired", daysLeft: -1 });
  });

  it("warns from warnDays before expiry, inclusive", () => {
    expect(certificateState("2027-01-03", 30, TODAY).state).toBe("expiring");
    expect(certificateState("2027-01-04", 30, TODAY).state).toBe("valid");
    expect(certificateState(null, 30, TODAY)).toEqual({ state: "no_expiry", daysLeft: null });
  });

  it("counts days across months and years", () => {
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2027-03-01", "2027-02-28")).toBe(-1);
  });
});

describe("expiryLabel", () => {
  it("says expired, expires, valid to or no expiry date", () => {
    expect(expiryLabel("2026-12-02", 30, TODAY)).toBe("Expired 2 Dec");
    expect(expiryLabel("2026-12-12", 30, TODAY)).toBe("Expires 12 Dec");
    expect(expiryLabel("2028-06-30", 30, TODAY)).toBe("Valid to 30 Jun 2028");
    expect(expiryLabel(null, 30, TODAY)).toBe("No expiry date");
  });
});

describe("certificateGaps and the roster note", () => {
  const required = [
    { certificateTypeId: "t1", name: "Guard licence", warnDays: 30 },
    { certificateTypeId: "t2", name: "First aid", warnDays: 14 },
  ];

  it("checks the shift's date, not today's", () => {
    const held = [
      { certificateTypeId: "t1", expiresOn: "2026-12-20" },
      { certificateTypeId: "t2", expiresOn: "2027-12-01" },
    ];
    // Fine on a shift today, but expired by a shift on 21 Dec... and warning on 6 Dec (30 days).
    expect(certificateGaps(required, held, "2026-12-21")).toEqual([
      { certificateTypeId: "t1", name: "Guard licence", kind: "expired", expiresOn: "2026-12-20" },
    ]);
    expect(certificateGaps(required, held, "2026-12-06")[0]?.kind).toBe("expiring");
  });

  it("puts missing first, then expired, then expiring", () => {
    const gaps = certificateGaps(
      required,
      [{ certificateTypeId: "t1", expiresOn: "2026-11-01" }],
      TODAY,
    );
    expect(gaps.map((g) => g.kind)).toEqual(["missing", "expired"]);
    expect(gapNote(gaps, TODAY)).toBe("No First aid on file (+1 more)");
  });

  it("names an expired or expiring certificate, and is quiet when all is well", () => {
    expect(
      gapNote(
        [
          {
            certificateTypeId: "t1",
            name: "Guard licence",
            kind: "expired",
            expiresOn: "2026-11-30",
          },
        ],
        TODAY,
      ),
    ).toBe("Guard licence expired 30 Nov");
    expect(
      gapNote(
        [
          {
            certificateTypeId: "t1",
            name: "Guard licence",
            kind: "expired",
            expiresOn: "2026-12-20",
          },
        ],
        TODAY,
      ),
    ).toBe("Guard licence expires 20 Dec");
    expect(gapNote([], TODAY)).toBeNull();
    expect(certificateGaps(required, [], TODAY)).toHaveLength(2);
    expect(certificateGaps([], [], TODAY)).toEqual([]);
  });
});

describe("windowFrom", () => {
  it("reads the windows the list and Lira offer", () => {
    expect(windowFrom(undefined, TODAY)).toMatchObject({ to: "2026-12-31", expiredOnly: false });
    expect(windowFrom("next month", TODAY)).toMatchObject({ to: "2027-01-31" });
    expect(windowFrom("expired", TODAY)).toMatchObject({ to: "2026-12-03", expiredOnly: true });
    expect(windowFrom("this week", TODAY)).toMatchObject({ to: "2026-12-06" });
    expect(windowFrom("90 days", TODAY)).toMatchObject({ to: "2027-03-04" });
    expect(windowFrom("next 3 months", TODAY)).toMatchObject({ to: "2027-03-04" });
  });

  it("refuses words it doesn't understand, and out-of-range numbers", () => {
    expect(windowFrom("soon", TODAY)).toBeNull();
    expect(windowFrom("0 days", TODAY)).toBeNull();
    expect(windowFrom("400 days", TODAY)).toBeNull();
    expect(windowFrom("13 months", TODAY)).toBeNull();
  });

  it("knows the end of every month, leap years included", () => {
    expect(endOfMonth("2028-02-10")).toBe("2028-02-29");
    expect(endOfMonth("2027-02-10")).toBe("2027-02-28");
    expect(endOfMonth("2026-12-04")).toBe("2026-12-31");
  });
});

describe("certificate numbers", () => {
  it("accepts numbers as printed and refuses anything else", () => {
    expect(CERTIFICATE_NUMBER.test("NSCDC/PG/2026/0442")).toBe(true);
    expect(CERTIFICATE_NUMBER.test("ab")).toBe(false);
    expect(CERTIFICATE_NUMBER.test("<script>")).toBe(false);
  });

  it("keeps only the last four, upper case, for the masked display", () => {
    expect(numberLast4("nscdc/pg/2026/04-4b")).toBe("044B");
    expect(maskCertificateNumber("044B")).toBe("••••044B");
    expect(maskCertificateNumber(null)).toBe("");
  });
});

describe("starter lists", () => {
  // The "confirm with an adviser" line is on the form (Settings > Certificates) and in
  // docs/RULES_NIGERIA.md, with the sources.
  it("has three security options, each with types and a note", () => {
    const security = CERTIFICATE_PRESETS.filter((p) => p.id.startsWith("security_"));
    expect(security.map((p) => p.id)).toEqual(["security_a", "security_b", "security_c"]);
    for (const preset of CERTIFICATE_PRESETS) {
      expect(preset.types.length, preset.id).toBeGreaterThan(0);
      expect(preset.note.length, preset.id).toBeGreaterThan(10);
    }
    expect(findPreset("nope")).toBeUndefined();
  });

  it("shows a charity, a shop and a factory their own list first, and claims no law (12.8)", () => {
    for (const kind of ["charity", "retail", "factory"]) {
      const lists = presetsFor(kind);
      expect(lists[0]!.id).toBe(kind);
      expect(lists).toHaveLength(CERTIFICATE_PRESETS.length);
      expect(new Set(lists).size).toBe(lists.length);
      const text = JSON.stringify(lists[0]);
      expect(text).not.toMatch(/\b(law|legal|legally|must|required|regulation|act|compulsory)\b/i);
    }
    expect(presetsFor("cleaning")[0]!.id).toBe("facility");
    for (const kind of [null, undefined, "other", "security_facility"]) {
      expect(presetsFor(kind)).toEqual(CERTIFICATE_PRESETS);
    }
  });
});
