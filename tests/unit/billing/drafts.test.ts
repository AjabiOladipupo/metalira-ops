/**
 * Slice 6.2: invoice drafts from the engine (src/lib/billing/drafts.ts).
 * - The golden Coastline October draft is INV-0412's figures: ₦597,500 + ₦44,812.50 VAT =
 *   ₦642,312.50, WHT ₦11,950, and its lines are the queue's lines.
 * - The canonical inputs hash the same whatever the key order, and change with what matters
 *   (a unit's minutes, the VAT treatment, a manual line) but not with a later rate card version
 *   scheduled after the period.
 * - Manual lines round once (WHT half up on the line), a disbursement has no VAT and no WHT, and
 *   VAT on the invoice is worked out once on the VAT-able lines.
 * - VAT is worked out for the issue date: not registered yet, not charged (warned), standard.
 * - The payload for the database carries kobo as digits and every Work Unit part.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  computeDraft,
  draftCanonicalText,
  draftPayload,
  type DraftInputs,
  type ManualLineRecord,
} from "@/lib/billing/drafts";
import { canonicalJson } from "@/lib/payroll/run";

import { goldenInputs, IDS } from "./golden-unbilled";

const OCTOBER = { from: "2026-10-01", to: "2026-10-31" };
const ISSUE = "2026-10-31";

function draftInputs(over: Partial<DraftInputs> = {}): DraftInputs {
  const golden = goldenInputs();
  return {
    ...golden,
    vat: { ...golden.vat, registered: true, registeredFrom: "2026-01-01" },
    vatRateFound: true,
    vatReference: null,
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
    ...over,
  };
}

const sha = (canonical: unknown) =>
  createHash("sha256").update(draftCanonicalText(canonical)).digest("hex");

describe("the golden Coastline draft", () => {
  it("is INV-0412 to the kobo", () => {
    const d = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(d.totals.subtotalKobo).toBe(59_750_000n);
    expect(d.totals.vatKobo).toBe(4_481_250n);
    expect(d.totals.totalKobo).toBe(64_231_250n);
    expect(d.totals.expectedWhtKobo).toBe(1_195_000n);
    expect(d.vatTreatment).toBe("standard");
    expect(d.lines.map((l) => [l.kind, l.amountKobo])).toEqual([
      ["work", 27_500_000n],
      ["work", 30_000_000n],
      ["overtime", 2_250_000n],
    ]);
    expect(d.lines.map((l) => l.position)).toEqual([1, 2, 3]);
    expect(d.dueDate).toBe("2026-11-30");
    expect(d.warnings).toEqual([]);
  });

  it("repeats overtime Work Units with minutes 0 on the overtime line", () => {
    const d = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    const ot = d.lines.find((l) => l.kind === "overtime")!;
    expect(ot.sources).toHaveLength(6);
    for (const s of ot.sources)
      expect(s).toMatchObject({ kind: "work_unit", minutes: 0, otMinutes: 120 });
    const payload = draftPayload(d, draftInputs(), "a".repeat(64), null);
    expect(payload.totals.total_kobo).toBe("64231250");
    expect(payload.lines[2]!.sources[0]).toMatchObject({
      kind: "work_unit",
      minutes: "0",
      ot_minutes: "120",
    });
  });
});

describe("the canonical inputs", () => {
  it("hash the same whatever the key order", () => {
    const a = { b: 1, a: { d: [1, 2], c: "x" } };
    const b = { a: { c: "x", d: [1, 2] }, b: 1 };
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    const d1 = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    const shuffled = draftInputs();
    shuffled.units = [...shuffled.units].reverse();
    const d2 = computeDraft(shuffled, {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(sha(d1.canonical)).toBe(sha(d2.canonical));
  });

  it("change when a unit's minutes, the VAT treatment or a manual line change", () => {
    const base = sha(
      computeDraft(draftInputs(), { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE })
        .canonical,
    );
    const moreOt = draftInputs();
    const unit = moreOt.units.find((u) => u.contractId === IDS.cContract && u.otMinutes > 0)!;
    unit.otMinutes = 180;
    expect(
      sha(
        computeDraft(moreOt, { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE })
          .canonical,
      ),
    ).not.toBe(base);
    const noVat = draftInputs();
    noVat.contracts = noVat.contracts.map((c) => ({ ...c, vatApplies: false }));
    expect(
      sha(
        computeDraft(noVat, { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE })
          .canonical,
      ),
    ).not.toBe(base);
    const withManual = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
      manualLines: [manual()],
    });
    expect(sha(withManual.canonical)).not.toBe(base);
  });

  it("change when the payment terms change, so the due date can't move after the preview", () => {
    const base = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    const inputs14 = draftInputs();
    inputs14.posting = { ...inputs14.posting, termsDays: 14 };
    const d14 = computeDraft(inputs14, {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(d14.dueDate).not.toBe(base.dueDate);
    expect(sha(d14.canonical)).not.toBe(sha(base.canonical));
  });

  it("don't change when a later rate card version is scheduled after the period", () => {
    const base = sha(
      computeDraft(draftInputs(), { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE })
        .canonical,
    );
    const later = draftInputs();
    later.rateCards = later.rateCards.flatMap((c) =>
      c.contractId === IDS.cContract
        ? [
            { ...c, effectiveTo: "2026-12-31" },
            {
              ...c,
              id: "00000000-0000-4000-8000-000000009999",
              effectiveFrom: "2027-01-01",
              effectiveTo: null,
            },
          ]
        : [c],
    );
    expect(
      sha(
        computeDraft(later, { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE })
          .canonical,
      ),
    ).toBe(base);
  });
});

function manual(over: Partial<ManualLineRecord> = {}): ManualLineRecord {
  return {
    description: "Extra night patrol, 27 Oct",
    quantity: 3,
    unitRateKobo: 333_333n,
    serviceType: "services",
    whtRateBps: 200,
    reason: "Client asked for extra patrols",
    disbursement: false,
    ...over,
  };
}

describe("manual lines", () => {
  it("round WHT once on the line and carry VAT with the contract", () => {
    const d = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
      manualLines: [manual()],
    });
    const line = d.lines[3]!;
    expect(line.kind).toBe("manual");
    expect(line.position).toBe(4);
    expect(line.amountKobo).toBe(999_999n);
    // 999,999 × 2% = 19,999.98 kobo: half up to 20,000.
    expect(line.expectedWhtKobo).toBe(20_000n);
    expect(line.vatable).toBe(true);
    // VAT once on the invoice: (59,750,000 + 999,999) × 7.5% = 4,556,249.925 → 4,556,250.
    expect(d.totals.vatKobo).toBe(4_556_250n);
    expect(d.totals.totalKobo).toBe(59_750_000n + 999_999n + 4_556_250n);
  });

  it("a disbursement has no VAT and no WHT", () => {
    const d = computeDraft(draftInputs(), {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
      manualLines: [manual({ disbursement: true, serviceType: "reimbursed_cost", whtRateBps: 0 })],
    });
    const line = d.lines[3]!;
    expect(line.vatable).toBe(false);
    expect(line.expectedWhtKobo).toBe(0n);
    expect(line.serviceType).toBe("reimbursed_cost");
    expect(d.totals.vatKobo).toBe(4_481_250n);
    const payload = draftPayload(d, draftInputs(), "b".repeat(64), null);
    expect(payload.lines[3]).toMatchObject({
      kind: "manual",
      manual_quantity: "3",
      disbursement: true,
    });
  });
});

describe("VAT on the issue date", () => {
  it("is not charged before the company registered", () => {
    const inputs = draftInputs();
    inputs.vat = { ...inputs.vat, registered: true, registeredFrom: "2026-11-01" };
    const d = computeDraft(inputs, {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(d.vatTreatment).toBe("not_registered");
    expect(d.totals.vatKobo).toBe(0n);
    const after = computeDraft(inputs, {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: "2026-11-02",
    });
    expect(after.vatTreatment).toBe("standard");
  });

  it("warns when a standard contract is set not to charge VAT, or registration has no date", () => {
    const inputs = draftInputs();
    inputs.contracts = inputs.contracts.map((c) => ({ ...c, vatApplies: false }));
    inputs.vat = { ...inputs.vat, registered: true, registeredFrom: null };
    const d = computeDraft(inputs, {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(d.vatTreatment).toBe("not_charged");
    expect(d.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["vat_not_charged", "vat_registered_no_date"]),
    );
    expect(d.warnings.find((w) => w.code === "vat_not_charged")!.blocksPosting).toBe(false);
  });

  it("blocks posting without a TIN, a contact or a bank account", () => {
    const inputs = draftInputs({
      posting: {
        hasTin: false,
        supplierName: "X",
        billingContacts: 0,
        opsContacts: 0,
        termsDays: 30,
        bankKnown: false,
        bankName: null,
        bankLast4: null,
        latestIssueDate: null,
        nextNumber: 1,
      },
    });
    const d = computeDraft(inputs, {
      contractId: IDS.cContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(
      d.warnings
        .filter((w) => w.blocksPosting)
        .map((w) => w.code)
        .sort(),
    ).toEqual(["no_bank_account", "no_billing_contact", "no_tin"]);
  });
});

describe("the bank account a draft prints (FP.3 money review L2, M3)", () => {
  const ACCOUNT_A = "aaaaaaaa-0000-4000-8000-00000000000a";
  const ACCOUNT_B = "bbbbbbbb-0000-4000-8000-00000000000b";
  const withBank = (bankAccountId: string | null, bankReplacedOn: string | null = null) => {
    const base = draftInputs();
    return { ...base, posting: { ...base.posting, bankAccountId, bankReplacedOn } };
  };
  const draftWith = (inputs: DraftInputs) =>
    computeDraft(inputs, { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE });

  it("puts the account id in the hash, so another account makes the draft stale", () => {
    const a = draftWith(withBank(ACCOUNT_A));
    const b = draftWith(withBank(ACCOUNT_B));
    expect(sha(a.canonical)).not.toBe(sha(b.canonical));
    expect(sha(a.canonical)).toBe(sha(draftWith(withBank(ACCOUNT_A)).canonical));
    // Inputs that don't carry it (older fixtures) hash as before.
    expect(sha(draftWith(draftInputs()).canonical)).not.toBe(sha(a.canonical));
  });

  it("blocks posting when the issue day's account has been replaced since", () => {
    const d = draftWith(withBank(ACCOUNT_A, "2026-12-01T09:00:00+01:00"));
    const warning = d.warnings.find((w) => w.code === "bank_account_replaced");
    expect(warning).toMatchObject({ blocksPosting: true });
    expect(warning!.message).toBe(
      "Your company bank account changed on 1 Dec 2026, after this issue date. Use today's date, or 1 Dec 2026 or later, so the invoice shows the account in use.",
    );
    expect(draftWith(withBank(ACCOUNT_A)).warnings.map((w) => w.code)).not.toContain(
      "bank_account_replaced",
    );
  });
});

describe("held-out work", () => {
  it("leaves Greenfield's night shifts with no rate line off the draft", () => {
    const d = computeDraft(draftInputs(), {
      contractId: IDS.gContract,
      period: OCTOBER,
      issueDate: ISSUE,
    });
    expect(d.totals.subtotalKobo).toBe(39_600_000n);
    expect(d.totals.totalKobo).toBe(42_570_000n);
    expect(d.heldOut).toHaveLength(1);
    expect(d.heldOut[0]).toMatchObject({ reason: "no_rate_line", count: 2 });
  });
});

describe("the VAT-off reason a draft prints (AC.1 security review M1(c))", () => {
  const off = (vatOff: DraftInputs["vatOff"]) => {
    const inputs = draftInputs({ vatOff });
    inputs.contracts = inputs.contracts.map((c) => ({ ...c, vatApplies: false }));
    return computeDraft(inputs, { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE });
  };

  it("puts the reason in a not_charged draft's hash, so a change after review makes it stale", () => {
    const exempt = off({ basis: "exempt_supply", note: null });
    const other = off({ basis: "other", note: "Supply made outside Nigeria" });
    expect(exempt.vatTreatment).toBe("not_charged");
    expect(sha(exempt.canonical)).not.toBe(sha(other.canonical));
    expect(sha(off(null).canonical)).not.toBe(sha(exempt.canonical));
    // No reason hashes as before the reason existed.
    expect(sha(off(null).canonical)).toBe(sha(off(undefined).canonical));
    expect(exempt.warnings.find((w) => w.code === "vat_not_charged")?.message).toContain(
      "the contract's reason",
    );
  });

  it("leaves a draft that charges VAT as it was", () => {
    const charged = (vatOff: DraftInputs["vatOff"]) =>
      computeDraft(draftInputs({ vatOff }), {
        contractId: IDS.cContract,
        period: OCTOBER,
        issueDate: ISSUE,
      });
    expect(sha(charged({ basis: "exempt_supply", note: null }).canonical)).toBe(
      sha(charged(undefined).canonical),
    );
  });
});
