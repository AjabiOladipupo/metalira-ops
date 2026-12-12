import { describe, expect, it } from "vitest";

import {
  SOLO_BLOCKED,
  SOLO_BANK_STATUSES,
  SOLO_HOLD_DAYS,
  parseSoloStatus,
  soloBannerText,
} from "@/lib/company-bank";
import { confirmSoloCompanyBankSchema, soloCancelTokenSchema } from "@/server/billing/schemas";
import {
  UNPAID_WARNING,
  confirmSoloCompanyBankSpec,
  parseSoloCancelToken,
  soloCancelPath,
} from "@/server/billing/solo-bank-change";
import { findCapability } from "@/server/capabilities/registry";

const ID = "0b9f5a7e-3c1d-4e2f-9a8b-7c6d5e4f3a2b";
const SECRET = "A".repeat(43);

describe("solo bank change (FP.3)", () => {
  it("holds for 7 days and explains every closed state", () => {
    expect(SOLO_HOLD_DAYS).toBe(7);
    for (const status of SOLO_BANK_STATUSES) {
      if (status !== "open") expect(SOLO_BLOCKED[status]).toMatch(/\.$/);
    }
  });

  it("reads the database's answer, closed when unknown", () => {
    expect(parseSoloStatus("open")).toBe("open");
    expect(parseSoloStatus("too_new")).toBe("too_new");
    expect(parseSoloStatus("something else")).toBe("not_owner");
    expect(parseSoloStatus(null)).toBe("not_owner");
  });

  it("words the banner with the masked number and the date", () => {
    expect(soloBannerText("1234", "2026-12-09T09:00:00Z")).toMatch(
      /^Your bank account on invoices changes to ••••1234 on 9 Dec 2026/,
    );
  });

  it("accepts only well-formed cancel tokens", () => {
    expect(parseSoloCancelToken(`${ID}.${SECRET}`)).toEqual({ id: ID, secret: SECRET });
    expect(parseSoloCancelToken(`${ID}.${SECRET}x`)).toBeNull();
    expect(parseSoloCancelToken(`${ID.toUpperCase()}.${SECRET}`)).toBeNull();
    expect(parseSoloCancelToken(`${ID}`)).toBeNull();
    expect(parseSoloCancelToken(`${ID}.${"A".repeat(42)}/`)).toBeNull();
    expect(parseSoloCancelToken(42)).toBeNull();
    expect(soloCancelTokenSchema.safeParse(`../${ID}.${SECRET}`).success).toBe(false);
    expect(soloCancelPath(`${ID}.${SECRET}`)).toBe(`/bank-change/cancel/${ID}.${SECRET}`);
  });

  it("is for owners only, never the agent, and the tick is a checkbox", () => {
    expect(confirmSoloCompanyBankSpec.roles).toEqual(["owner"]);
    expect(findCapability("company_bank.confirm_solo")?.agent).toBe(false);
    expect(findCapability("company_bank.cancel_solo_link")?.agent).toBe(false);
    expect(
      confirmSoloCompanyBankSchema.parse({ accountId: ID, unpaidAcknowledged: "on" })
        .unpaidAcknowledged,
    ).toBe(true);
    expect(confirmSoloCompanyBankSchema.parse({ accountId: ID }).unpaidAcknowledged).toBe(false);
    expect(UNPAID_WARNING(1, "10 Dec 2026")).toMatch(
      /^1 invoice from the last 30 days is still unpaid/,
    );
    expect(UNPAID_WARNING(3, "10 Dec 2026")).toMatch(
      /^3 invoices from the last 30 days are still unpaid/,
    );
    // Money review M2: no "tell your clients" during the hold; the old account stays on them.
    const text = UNPAID_WARNING(3, "10 Dec 2026");
    expect(text).toContain("keep showing the current account, so keep that account open");
    expect(text).toContain("New invoices from 10 Dec 2026 show the new account.");
    expect(text).not.toMatch(/tell them|tell those clients/i);
  });
});
