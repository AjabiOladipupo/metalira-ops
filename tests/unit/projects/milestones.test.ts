/**
 * Slice 8.5: phase sign-off helpers (src/lib/project-milestones.ts) and the overview parser
 * (src/server/projects/reviews.ts), the twins of the database's rules.
 */
import { describe, expect, it } from "vitest";

import {
  canDecideReview,
  defaultMilestoneServiceType,
  defaultMilestoneWhtBps,
  linkUsable,
  milestoneEditable,
  milestoneExpectedWht,
  milestoneServiceTypesFor,
  phaseReviewState,
} from "@/lib/project-milestones";
import {
  decideReviewSchema,
  parseReviewLinkToken,
  setMilestoneSchema,
  toPhaseReviewOverview,
} from "@/server/projects/reviews";

const P = "00000000-0000-4000-8000-000000000001";
const PH = "00000000-0000-4000-8000-000000000002";
const R = "00000000-0000-4000-8000-000000000003";

describe("milestone service types", () => {
  it("never offer a reimbursed cost; consultancy only to a services company", () => {
    expect(milestoneServiceTypesFor(false)).not.toContain("consultancy");
    expect(milestoneServiceTypesFor(true)).toContain("consultancy");
    for (const services of [true, false]) {
      expect(milestoneServiceTypesFor(services)).not.toContain("reimbursed_cost");
    }
    expect(defaultMilestoneServiceType(true)).toBe("consultancy");
    expect(defaultMilestoneServiceType(false)).toBe("services");
    expect(defaultMilestoneWhtBps("services")).toBe(200);
    expect(defaultMilestoneWhtBps("consultancy")).toBe(500);
  });

  it("expect WHT on the amount before VAT, half up", () => {
    expect(milestoneExpectedWht(150_000_000n, 500)).toBe(7_500_000n);
    expect(milestoneExpectedWht(30n, 500)).toBe(2n);
  });
});

describe("phase sign-off state", () => {
  it("is signed off once any review is approved, waiting while one has no decision", () => {
    expect(phaseReviewState([])).toBe("open");
    expect(phaseReviewState([{ decision: "returned" }, { decision: "withdrawn" }])).toBe("open");
    expect(phaseReviewState([{ decision: null }, { decision: "returned" }])).toBe("waiting");
    expect(phaseReviewState([{ decision: "approved" }, { decision: "returned" }])).toBe("approved");
  });

  it("lets the milestone change only while open on a project that bills", () => {
    expect(milestoneEditable(true, "open")).toBe(true);
    expect(milestoneEditable(true, "waiting")).toBe(false);
    expect(milestoneEditable(true, "approved")).toBe(false);
    expect(milestoneEditable(false, "open")).toBe(false);
  });

  it("never lets the requester decide", () => {
    expect(canDecideReview({ decision: null, requestedByYou: true, youDecide: true })).toBe(false);
    expect(canDecideReview({ decision: null, requestedByYou: false, youDecide: false })).toBe(
      false,
    );
    expect(canDecideReview({ decision: "approved", requestedByYou: false, youDecide: true })).toBe(
      false,
    );
    expect(canDecideReview({ decision: null, requestedByYou: false, youDecide: true })).toBe(true);
  });

  it("shows a link again only before it expires", () => {
    const now = Date.parse("2026-12-11T10:00:00Z");
    expect(linkUsable(null, now)).toBe(false);
    expect(linkUsable({ expiresAt: "2026-12-11T09:59:59Z" }, now)).toBe(false);
    expect(linkUsable({ expiresAt: "2026-12-25T10:00:00Z" }, now)).toBe(true);
  });
});

describe("forms", () => {
  it("read the amount as kobo, never through a float, and the WHT rate as basis points", () => {
    const v = setMilestoneSchema.parse({
      projectId: P,
      phaseId: PH,
      amount: "1,500,000.07",
      serviceType: "services",
      whtRate: "2.5",
    });
    expect(v.amount).toBe(150_000_007n);
    expect(v.whtRate).toBe(250);
    expect(
      setMilestoneSchema.parse({
        projectId: P,
        phaseId: PH,
        amount: "1",
        serviceType: "goods",
        whtRate: "",
      }).whtRate,
    ).toBeNull();
    for (const amount of ["0", "-1", "abc", "10000000001"]) {
      expect(
        setMilestoneSchema.safeParse({ projectId: P, phaseId: PH, amount, serviceType: "services" })
          .success,
        amount,
      ).toBe(false);
    }
    expect(
      setMilestoneSchema.safeParse({
        projectId: P,
        phaseId: PH,
        amount: "1",
        serviceType: "reimbursed_cost",
      }).success,
    ).toBe(false);
    expect(
      setMilestoneSchema.safeParse({
        projectId: P,
        phaseId: PH,
        amount: "1",
        serviceType: "services",
        whtRate: "21",
      }).success,
    ).toBe(false);
    // A change needs a reason.
    expect(
      setMilestoneSchema.safeParse({
        projectId: P,
        phaseId: PH,
        baseVersion: "1",
        amount: "1",
        serviceType: "services",
      }).success,
    ).toBe(false);
  });

  it("need a reason to return a review", () => {
    expect(
      decideReviewSchema.safeParse({ projectId: P, reviewId: R, decision: "returned" }).success,
    ).toBe(false);
    expect(
      decideReviewSchema.safeParse({
        projectId: P,
        reviewId: R,
        decision: "returned",
        reason: "Two doors missing",
      }).success,
    ).toBe(true);
    expect(
      decideReviewSchema.safeParse({ projectId: P, reviewId: R, decision: "approved" }).success,
    ).toBe(true);
  });
});

describe("the accept link token", () => {
  it("is a uuid and a 43-character secret, nothing else", () => {
    const secret = "A".repeat(43);
    expect(parseReviewLinkToken(`${R}.${secret}`)).toEqual({ id: R, secret });
    expect(parseReviewLinkToken(`${R}.${secret}x`)).toBeNull();
    expect(parseReviewLinkToken(`${R}`)).toBeNull();
    expect(parseReviewLinkToken(42)).toBeNull();
  });
});

describe("the overview parser", () => {
  it("reads amounts as kobo and keeps decisions, links and invoices", () => {
    const view = toPhaseReviewOverview({
      bills: true,
      contract_id: P,
      you_run: true,
      services_company: false,
      phases: [
        {
          phase_id: PH,
          name: "Phase 1",
          position: 1,
          status: "done",
          milestone: {
            id: R,
            version: 2,
            amount_kobo: "150000001",
            currency: "NGN",
            service_type: "services",
            wht_rate_bps: 200,
            created_at: "2026-12-11T09:00:00Z",
          },
          milestone_versions: [],
          reviews: [
            {
              id: R,
              note: "Done",
              milestone_id: R,
              amount_kobo: "150000001",
              requested_at: "2026-12-11T09:00:00Z",
              requested_by_name: "Ada",
              requested_by_you: false,
              you_decide: true,
              decision: "approved",
              route: "client_link",
              reason: null,
              decided_on: "2026-12-11",
              decided_at: "2026-12-11T10:00:00Z",
              decided_by_name: null,
              link: { id: P, expires_at: "2026-12-25T09:00:00Z", count: 1 },
              invoice: { id: P, number: "INV-0412", lifecycle: "posted" },
            },
          ],
        },
      ],
    });
    expect(view.phases[0]!.milestone?.amountKobo).toBe(150_000_001n);
    expect(view.phases[0]!.reviews[0]).toMatchObject({
      decision: "approved",
      route: "client_link",
      amountKobo: 150_000_001n,
      link: { id: P, count: 1 },
      invoice: { number: "INV-0412", lifecycle: "posted" },
    });
    expect(toPhaseReviewOverview(null).phases).toEqual([]);
  });
});
