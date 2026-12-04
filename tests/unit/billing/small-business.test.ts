/**
 * Slice AC.2: the NTA 2025 small-business VAT test (docs/RULES_NIGERIA.md "Accountant's follow-up
 * answers (4 Dec 2026)", answer 1; src/lib/billing/small-business.ts).
 * - The footer prints only for a not_registered invoice whose company's latest declaration says
 *   yes to all three conditions; nothing otherwise.
 * - The draft carries the footer, pins it in its hash (only when the declaration is read, so the
 *   fixtures keep their hashes) and shows checks, never blockers.
 * - What was invoiced in the last 12 months is summed exactly in kobo over the right window, and
 *   warns only above ₦100m.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { computeDraft, draftCanonicalText, type DraftInputs } from "@/lib/billing/drafts";
import {
  SMALL_BUSINESS_NOT_MET,
  SMALL_BUSINESS_TURNOVER_LIMIT_KOBO,
  SMALL_BUSINESS_UNCONFIRMED,
  declarationQualifies,
  smallBusinessChecks,
  smallBusinessFooterFor,
  sumTurnover,
  turnoverAboveLimit,
  turnoverWarning,
  turnoverWindow,
  type SmallBusinessDeclaration,
} from "@/lib/billing/small-business";
import { SMALL_BUSINESS_FOOTER } from "@/lib/billing/vat";
import { parseNairaToKobo } from "@/lib/money";

import { goldenInputs, IDS } from "./golden-unbilled";

const YES: SmallBusinessDeclaration = {
  id: "00000000-0000-4000-8000-000000000001",
  turnoverWithinLimit: true,
  fixedAssetsWithinLimit: true,
  noProfessionalServices: true,
  declaredAt: "2026-12-04T09:00:00Z",
};

describe("the footer", () => {
  it("prints for a not_registered invoice when all three conditions are met", () => {
    expect(declarationQualifies(YES)).toBe(true);
    expect(smallBusinessFooterFor("not_registered", YES)).toBe(
      "VAT Exempt – Small Business (NTA 2025)",
    );
  });

  it("prints nothing when any answer is no, or with no declaration", () => {
    for (const no of [
      { turnoverWithinLimit: false },
      { fixedAssetsWithinLimit: false },
      { noProfessionalServices: false },
    ]) {
      const d = { ...YES, ...no };
      expect(declarationQualifies(d)).toBe(false);
      expect(smallBusinessFooterFor("not_registered", d)).toBeNull();
    }
    expect(declarationQualifies(null)).toBe(false);
    expect(smallBusinessFooterFor("not_registered", null)).toBeNull();
  });

  it("never prints for a registered company's invoice", () => {
    for (const t of ["standard", "exempt", "zero_rated", "not_charged"]) {
      expect(smallBusinessFooterFor(t, YES)).toBeNull();
    }
  });
});

describe("what was invoiced in the last 12 months", () => {
  it("runs from the day after the same date a year before to today", () => {
    expect(turnoverWindow("2026-12-04")).toEqual({ from: "2025-12-05", to: "2026-12-04" });
    expect(turnoverWindow("2026-01-01")).toEqual({ from: "2025-01-02", to: "2026-01-01" });
    // 29 Feb goes to 28 Feb a year before, so the window starts 1 Mar.
    expect(turnoverWindow("2028-02-29")).toEqual({ from: "2027-03-01", to: "2028-02-29" });
  });

  it("sums the days inside the window exactly, credit notes taking off", () => {
    const window = turnoverWindow("2026-12-04");
    const days = [
      { day: "2025-12-04", netKobo: 999_999_999n }, // the day before the window
      { day: "2025-12-05", netKobo: 5_000_000_000n },
      { day: "2026-06-30", netKobo: 4_000_000_001n },
      { day: "2026-07-01", netKobo: -1_000_000_000n }, // a credit note's day
      { day: "2026-12-04", netKobo: 1n },
      { day: "2026-12-05", netKobo: 7n }, // after today
    ];
    expect(sumTurnover(days, window)).toBe(8_000_000_002n);
    expect(sumTurnover([], window)).toBe(0n);
  });

  it("stays exact beyond what a number holds", () => {
    const window = turnoverWindow("2026-12-04");
    const big = 9_007_199_254_740_993n; // 2^53 + 1
    expect(
      sumTurnover(
        [
          { day: "2026-05-01", netKobo: big },
          { day: "2026-05-02", netKobo: big },
        ],
        window,
      ),
    ).toBe(18_014_398_509_481_986n);
  });

  it("warns only above ₦100m", () => {
    expect(SMALL_BUSINESS_TURNOVER_LIMIT_KOBO).toBe(parseNairaToKobo("100000000"));
    expect(turnoverAboveLimit(SMALL_BUSINESS_TURNOVER_LIMIT_KOBO)).toBe(false);
    expect(turnoverAboveLimit(SMALL_BUSINESS_TURNOVER_LIMIT_KOBO + 1n)).toBe(true);
    expect(turnoverWarning(parseNairaToKobo("123456789.5"))).toBe(
      "Invoiced in the last 12 months: ₦123,456,789.50, above the ₦100m small-business limit.",
    );
  });
});

describe("the checks", () => {
  it("say nothing for a registered company", () => {
    expect(
      smallBusinessChecks({
        registered: true,
        declaration: null,
        invoicedLast12MonthsKobo: SMALL_BUSINESS_TURNOVER_LIMIT_KOBO * 2n,
      }),
    ).toEqual([]);
  });

  it("ask for the declaration, or say registration appears needed, and add the turnover", () => {
    expect(
      smallBusinessChecks({ registered: false, declaration: null, invoicedLast12MonthsKobo: 0n }),
    ).toEqual([{ code: "small_business_unconfirmed", message: SMALL_BUSINESS_UNCONFIRMED }]);
    expect(SMALL_BUSINESS_UNCONFIRMED).toBe(
      "Not VAT registered: confirm the small-business conditions in Settings, or register for VAT.",
    );
    expect(
      smallBusinessChecks({
        registered: false,
        declaration: { ...YES, noProfessionalServices: false },
        invoicedLast12MonthsKobo: null,
      }),
    ).toEqual([{ code: "small_business_not_met", message: SMALL_BUSINESS_NOT_MET }]);
    expect(SMALL_BUSINESS_NOT_MET).toContain("appears to need VAT registration under NTA 2025");
    expect(SMALL_BUSINESS_NOT_MET).toContain("accountant");
    expect(
      smallBusinessChecks({
        registered: false,
        declaration: YES,
        invoicedLast12MonthsKobo: SMALL_BUSINESS_TURNOVER_LIMIT_KOBO + 1n,
      }).map((c) => c.code),
    ).toEqual(["small_business_turnover"]);
    expect(
      smallBusinessChecks({
        registered: false,
        declaration: YES,
        invoicedLast12MonthsKobo: SMALL_BUSINESS_TURNOVER_LIMIT_KOBO,
      }),
    ).toEqual([]);
  });
});

describe("the draft", () => {
  const OCTOBER = { from: "2026-10-01", to: "2026-10-31" };

  function notRegistered(smallBusiness?: DraftInputs["smallBusiness"]): DraftInputs {
    const golden = goldenInputs();
    return {
      ...golden,
      vat: { ...golden.vat, registered: false, registeredFrom: null },
      vatRateFound: true,
      vatReference: null,
      ...(smallBusiness !== undefined ? { smallBusiness } : {}),
      posting: {
        hasTin: true,
        supplierName: "Adebayo Facility Services Ltd",
        billingContacts: 1,
        opsContacts: 0,
        termsDays: 30,
        bankKnown: true,
        bankName: "GTBank",
        bankLast4: "4410",
        latestIssueDate: null,
        nextNumber: 412,
      },
    };
  }

  const draft = (inputs: DraftInputs) =>
    computeDraft(inputs, { contractId: IDS.cContract, period: OCTOBER, issueDate: "2026-10-31" });
  const sha = (canonical: unknown) =>
    createHash("sha256").update(draftCanonicalText(canonical)).digest("hex");

  it("carries the footer when the declaration qualifies, with no check", () => {
    const d = draft(notRegistered({ declaration: YES, invoicedLast12MonthsKobo: 0n }));
    expect(d.vatTreatment).toBe("not_registered");
    expect(d.smallBusinessFooter).toBe(SMALL_BUSINESS_FOOTER);
    expect(d.warnings.filter((w) => w.code.startsWith("small_business"))).toEqual([]);
  });

  it("carries no footer and a check (never a blocker) without a qualifying declaration", () => {
    const none = draft(notRegistered({ declaration: null, invoicedLast12MonthsKobo: null }));
    expect(none.smallBusinessFooter).toBeNull();
    expect(none.warnings.find((w) => w.code === "small_business_unconfirmed")).toEqual({
      code: "small_business_unconfirmed",
      blocksPosting: false,
      message: SMALL_BUSINESS_UNCONFIRMED,
    });
    const no = draft(
      notRegistered({
        declaration: { ...YES, turnoverWithinLimit: false },
        invoicedLast12MonthsKobo: SMALL_BUSINESS_TURNOVER_LIMIT_KOBO + 100n,
      }),
    );
    expect(no.smallBusinessFooter).toBeNull();
    expect(no.warnings.map((w) => [w.code, w.blocksPosting])).toEqual(
      expect.arrayContaining([
        ["small_business_not_met", false],
        ["small_business_turnover", false],
      ]),
    );
  });

  it("pins the footer in the hash: a change that flips it makes the draft stale", () => {
    const yes = draft(notRegistered({ declaration: YES, invoicedLast12MonthsKobo: 0n }));
    const no = draft(
      notRegistered({
        declaration: { ...YES, fixedAssetsWithinLimit: false },
        invoicedLast12MonthsKobo: 0n,
      }),
    );
    const none = draft(notRegistered({ declaration: null, invoicedLast12MonthsKobo: 0n }));
    expect(sha(yes.canonical)).not.toBe(sha(no.canonical));
    // No footer either way: the same hash, whatever the reason.
    expect(sha(no.canonical)).toBe(sha(none.canonical));
    // A later declaration with the same outcome, or a new turnover figure, keeps it.
    const again = draft(
      notRegistered({
        declaration: { ...YES, id: "00000000-0000-4000-8000-000000000002" },
        invoicedLast12MonthsKobo: SMALL_BUSINESS_TURNOVER_LIMIT_KOBO * 3n,
      }),
    );
    expect(sha(again.canonical)).toBe(sha(yes.canonical));
  });

  it("leaves the hash as before when the declaration isn't read (fixtures)", () => {
    const plain = draft(notRegistered());
    expect(plain.smallBusinessFooter).toBeNull();
    expect(plain.canonical).not.toHaveProperty("smallBusinessFooter");
    expect(plain.warnings.filter((w) => w.code.startsWith("small_business"))).toEqual([]);
  });

  it("never touches a registered company's draft", () => {
    const golden = goldenInputs();
    const inputs: DraftInputs = {
      ...notRegistered({ declaration: null, invoicedLast12MonthsKobo: null }),
      vat: { ...golden.vat, registered: true, registeredFrom: "2026-01-01" },
    };
    const d = draft(inputs);
    expect(d.vatTreatment).toBe("standard");
    expect(d.smallBusinessFooter).toBeNull();
    expect(d.canonical).not.toHaveProperty("smallBusinessFooter");
    expect(d.warnings.filter((w) => w.code.startsWith("small_business"))).toEqual([]);
  });
});
