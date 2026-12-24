import { describe, expect, it } from "vitest";

import {
  claimStatusLine,
  decideClaimSchema,
  extraLine,
  noticeHoursSchema,
  shiftLine,
} from "@/lib/shift-swaps";
import { swapMessage } from "@/server/workforce/shift-swap-notify";

const facts = {
  offer_id: "0b7d8f4e-3f39-4a55-9d0c-0d7d9e2d7a11",
  kind: "give" as const,
  shift: {
    date: "2027-01-08",
    starts_at: "2027-01-08T17:00:00Z",
    ends_at: "2027-01-09T05:00:00Z",
    post_name: "Gate A",
    site_name: "Apapa Warehouse",
  },
  time_zone: "Africa/Lagos",
  company: "Coastline",
  from_worker_id: "11111111-1111-4111-8111-111111111111",
  from_name: "Ibrahim Sani",
  claim_worker_id: "22222222-2222-4222-8222-222222222222",
  claim_name: "Musa Bello",
  claim_status: "approved",
  reason: null,
  workers: [],
  managers: [],
  repeat: false,
  emails_left: 15,
};

describe("shift swap words", () => {
  it("shows a shift with its night times in the company's zone", () => {
    expect(shiftLine(facts.shift, "Africa/Lagos")).toContain("18:00");
    expect(shiftLine(facts.shift, "Africa/Lagos")).toContain("Gate A, Apapa Warehouse");
  });

  it("tells each person their own side of an approval", () => {
    expect(swapMessage("approved", facts, facts.claim_worker_id).title).toBe("The shift is yours");
    expect(swapMessage("approved", facts, facts.from_worker_id).body).toContain("Musa Bello");
    expect(swapMessage("approved", { ...facts, kind: "swap" }, facts.from_worker_id).title).toBe(
      "Your swap is approved",
    );
  });

  it("gives the manager's reason for a refusal", () => {
    expect(claimStatusLine({ status: "declined", reason: "Need you on Friday" })).toBe(
      "Declined: Need you on Friday",
    );
    expect(swapMessage("declined", { ...facts, reason: "Too many changes" }, "x").body).toContain(
      "Too many changes",
    );
  });

  it("says why it costs more, with naira only when given", () => {
    const paid = {
      kind: "paid_day" as const,
      w: facts.claim_worker_id,
      name: "Musa Bello",
      date: "2027-01-08",
      from_name: "Ibrahim Sani",
      minutes: 720,
      holiday: false,
    };
    expect(extraLine(paid, undefined)).toBe(
      "Costs more: Musa Bello is paid for this day and Ibrahim Sani's salary stays the same.",
    );
    expect(extraLine({ ...paid, holiday: true }, "₦5,000")).toContain("at least ₦5,000");
  });

  it("names nobody for someone who may not be told a pay type", () => {
    expect(extraLine({ neutral: true }, undefined)).toBe(
      "Costs more: this change adds pay that week.",
    );
  });

  it("keeps the notice and reason inputs to what the database takes", () => {
    expect(noticeHoursSchema.parse("12")).toBe(12);
    expect(noticeHoursSchema.safeParse("337").success).toBe(false);
    expect(noticeHoursSchema.safeParse("1.5").success).toBe(false);
    const base = { claimId: facts.offer_id, decision: "decline" };
    expect(decideClaimSchema.safeParse({ ...base, reason: "see www.pay.example" }).success).toBe(
      false,
    );
    expect(decideClaimSchema.safeParse({ ...base, reason: "0123456789" }).success).toBe(false);
  });
});
