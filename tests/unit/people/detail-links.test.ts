/**
 * Slice 11.11: details links. The shared words and rules (what is missing, the sentence, the
 * status), the manager's input schemas (sections, delivery), the employee's form rules (the same
 * field rules as adding an employee, the personal-number check on free text, a bank all or
 * nothing, no role, name, phone or pay in the submission), and the submission sent to the database
 * (only the sections asked for, personal numbers only encrypted for the link's row).
 */
import { randomBytes, randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BANK_DISCARD_SENTENCE,
  BANK_STEP_WARNING,
  CHECK_LABELS,
  DETAIL_SECTIONS,
  DETAIL_SECTION_HINTS,
  bankChangeOriginSentences,
  bankStepPeople,
  detailLinkListStatus,
  detailsLinkPath,
  isDetailsToken,
  missingSections,
  payrollGaps,
  sectionsPhrase,
  sectionsSentence,
  type BankStepMember,
  type DetailsOnFile,
} from "@/lib/worker-details";
import { decryptPii } from "@/server/crypto/pii";
import { buildDetailsSubmission } from "@/server/people/detail-links-public";
import {
  detailLinkApplySchema,
  detailLinkCreateSchema,
  workerDetailsSchema,
} from "@/server/people/detail-links-schemas";

const TODAY = "2026-12-21";
const NOTHING: DetailsOnFile = {
  dateOfBirth: false,
  homeAddress: false,
  nextOfKin: false,
  nin: false,
  taxState: false,
  pfaName: false,
  rsaPin: false,
  bankAccount: false,
};
const EVERYTHING: DetailsOnFile = {
  dateOfBirth: true,
  homeAddress: true,
  nextOfKin: true,
  nin: true,
  taxState: true,
  pfaName: true,
  rsaPin: true,
  bankAccount: true,
};

describe("what is missing", () => {
  it("asks for every section when nothing is on file, in form order", () => {
    expect(missingSections(NOTHING)).toEqual(["personal", "tax", "pension", "bank"]);
  });

  it("asks for nothing when everything is on file", () => {
    expect(missingSections(EVERYTHING)).toEqual([]);
    expect(payrollGaps(EVERYTHING)).toEqual([]);
  });

  it("asks for only the sections with a gap", () => {
    expect(missingSections({ ...EVERYTHING, bankAccount: false })).toEqual(["bank"]);
    expect(missingSections({ ...EVERYTHING, rsaPin: false })).toEqual(["pension"]);
    expect(missingSections({ ...EVERYTHING, nin: false })).toEqual(["tax"]);
    expect(missingSections({ ...EVERYTHING, homeAddress: false })).toEqual(["personal"]);
  });

  it("names what payroll lacks: the bank account and the RSA PIN", () => {
    expect(payrollGaps({ ...EVERYTHING, bankAccount: false, rsaPin: false })).toEqual([
      "bank account",
      "RSA PIN",
    ]);
    expect(payrollGaps({ ...EVERYTHING, rsaPin: false })).toEqual(["RSA PIN"]);
  });
});

describe("shared helpers", () => {
  it("writes the sections as one plain sentence", () => {
    expect(sectionsSentence(["bank"])).toBe("Bank account");
    expect(sectionsSentence(["bank", "pension"])).toBe("Pension and bank account");
    expect(sectionsSentence(["personal", "tax", "pension", "bank"])).toBe(
      "About you, NIN and tax, pension and bank account",
    );
    expect(sectionsSentence([])).toBe("");
    expect(sectionsPhrase(["tax", "bank"])).toBe("NIN and tax and bank account");
  });

  it("shows an unused link past its date as expired, and leaves the other states alone", () => {
    const now = new Date("2026-12-21T12:00:00Z");
    expect(detailLinkListStatus("sent", "2026-12-21T11:00:00Z", now)).toBe("expired");
    expect(detailLinkListStatus("sent", "2026-12-22T11:00:00Z", now)).toBe("sent");
    expect(detailLinkListStatus("submitted", "2026-12-01T11:00:00Z", now)).toBe("submitted");
    expect(detailLinkListStatus("applied", "2026-12-01T11:00:00Z", now)).toBe("applied");
  });

  it("builds and recognises only 64-character hex tokens", () => {
    const token = "a".repeat(64);
    expect(detailsLinkPath(token)).toBe(`/onboard/details/${token}`);
    expect(isDetailsToken(token)).toBe(true);
    expect(isDetailsToken("a".repeat(63))).toBe(false);
    expect(isDetailsToken("A".repeat(64))).toBe(false);
    expect(isDetailsToken(undefined)).toBe(false);
  });
});

describe("asking (the manager's input)", () => {
  const workerId = randomUUID();

  it("takes sections as one value or several, in form order, without repeats", () => {
    expect(
      detailLinkCreateSchema.parse({ workerId, sections: "bank", delivery: "copy" }).sections,
    ).toEqual(["bank"]);
    expect(
      detailLinkCreateSchema.parse({
        workerId,
        sections: ["bank", "personal", "bank"],
        delivery: "email",
      }).sections,
    ).toEqual(["personal", "bank"]);
  });

  it("refuses no section, an unknown section, an unknown delivery and a bad id", () => {
    expect(
      detailLinkCreateSchema.safeParse({ workerId, sections: [], delivery: "copy" }).success,
    ).toBe(false);
    expect(
      detailLinkCreateSchema.safeParse({ workerId, sections: ["pay"], delivery: "copy" }).success,
    ).toBe(false);
    expect(
      detailLinkCreateSchema.safeParse({ workerId, sections: ["bank"], delivery: "sms" }).success,
    ).toBe(false);
    expect(
      detailLinkCreateSchema.safeParse({ workerId: "x", sections: ["bank"], delivery: "copy" })
        .success,
    ).toBe(false);
  });

  it("offers only the four sections (no pay, no role, no contact)", () => {
    expect([...DETAIL_SECTIONS]).toEqual(["personal", "tax", "pension", "bank"]);
  });
});

const FORM = {
  check: " 0803 123 4567 ",
  dateOfBirth: "1994-03-02",
  homeAddress: "12 Allen Avenue, Ikeja",
  nextOfKinName: "Aisha Ibrahim",
  nextOfKinPhone: "08091234567",
  nin: "12345678901",
  taxState: "Lagos",
  nhfOptIn: "true",
  pfaName: "Stanbic IBTC Pension",
  rsaPin: "pen100012344421",
  bankCode: "058",
  bankAccountNumber: "0123456789",
  accountName: "Musa Ibrahim",
};

describe("the employee's form", () => {
  it("accepts complete details with the create-employee rules", () => {
    const parsed = workerDetailsSchema(TODAY).parse(FORM);
    expect(parsed.check).toBe("0803 123 4567");
    expect(parsed.rsaPin).toBe("PEN100012344421");
    expect(parsed.nextOfKinPhone).toBe("08091234567");
    expect(parsed.nhfOptIn).toBe(true);
  });

  it("accepts a form with only what was filled in", () => {
    const parsed = workerDetailsSchema(TODAY).parse({
      check: "EMP-0001",
      rsaPin: "PEN100012344421",
    });
    expect(parsed.rsaPin).toBe("PEN100012344421");
    expect(parsed.bankAccountNumber).toBeNull();
    expect(parsed.homeAddress).toBeNull();
  });

  it("needs the check (the phone number or staff ID typed to show the link is theirs)", () => {
    const result = workerDetailsSchema(TODAY).safeParse({ ...FORM, check: "  " });
    expect(result.success).toBe(false);
    expect(result.error!.issues[0]!.path[0]).toBe("check");
  });

  it("drops a role, a name, a phone, an email or pay: a link can't change them", () => {
    const parsed = workerDetailsSchema(TODAY).parse({
      ...FORM,
      role: "owner",
      firstName: "Someone",
      phone: "08000000000",
      email: "x@example.com",
      payType: "monthly",
      basic: "999,999",
    });
    for (const key of ["role", "firstName", "phone", "email", "payType", "basic"]) {
      expect(parsed).not.toHaveProperty(key);
    }
  });

  it("refuses a bank that is only partly given, saying what is missing", () => {
    const result = workerDetailsSchema(TODAY).safeParse({
      ...FORM,
      bankCode: "",
      accountName: "",
    });
    expect(result.success).toBe(false);
    const paths = result.error!.issues.map((i) => i.path[0]);
    expect(paths).toContain("bankCode");
    expect(paths).toContain("accountName");
    expect(paths).not.toContain("bankAccountNumber");
  });

  it("refuses a bad NIN, account number and a date of birth that isn't in the past", () => {
    const result = workerDetailsSchema(TODAY).safeParse({
      ...FORM,
      nin: "123",
      bankAccountNumber: "123",
      dateOfBirth: TODAY,
    });
    expect(result.success).toBe(false);
    const paths = result.error!.issues.map((i) => i.path[0]);
    expect(paths).toEqual(expect.arrayContaining(["nin", "bankAccountNumber", "dateOfBirth"]));
  });

  it("refuses a personal number hidden in free text", () => {
    for (const field of ["homeAddress", "nextOfKinName", "accountName", "pfaName", "taxState"]) {
      const result = workerDetailsSchema(TODAY).safeParse({ ...FORM, [field]: "ref 12345678901" });
      expect(result.success, field).toBe(false);
    }
  });
});

describe("the submission sent to the database", () => {
  beforeEach(() => {
    vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const ctx = (org: string, link: string, column: string) => ({
    organisationId: org,
    table: "worker_detail_links",
    column,
    rowId: link,
  });
  const details = () => {
    const { check: _check, ...rest } = workerDetailsSchema(TODAY).parse(FORM);
    void _check;
    return rest;
  };

  it("carries personal numbers only encrypted for the link's row, with no role or contact", () => {
    const org = randomUUID();
    const link = randomUUID();
    const sent = buildDetailsSubmission(
      org,
      link,
      ["personal", "tax", "pension", "bank"],
      details(),
    );
    const text = JSON.stringify(sent);
    for (const secret of ["12345678901", "0123456789", "PEN100012344421"]) {
      expect(text).not.toContain(secret);
    }
    for (const key of ["role", "first_name", "last_name", "phone", "email", "pay_type"]) {
      expect(sent).not.toHaveProperty(key);
    }
    expect(sent.nin_last4).toBe("8901");
    expect(sent.rsa_pin_last4).toBe("4421");
    expect(sent.bank_account_last4).toBe("6789");
    expect(sent.bank_account_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(sent.bank_code).toBe("058");
    expect(sent.bank_name).toBe("GTBank (Guaranty Trust Bank)");
    expect(decryptPii(sent.nin_enc as string, ctx(org, link, "nin_enc"))).toBe("12345678901");
    expect(decryptPii(sent.rsa_pin_enc as string, ctx(org, link, "rsa_pin_enc"))).toBe(
      "PEN100012344421",
    );
    expect(decryptPii(sent.bank_account_enc as string, ctx(org, link, "bank_account_enc"))).toBe(
      "0123456789",
    );
  });

  it("doesn't open for another link: the context binds each value to its own row", () => {
    const org = randomUUID();
    const sent = buildDetailsSubmission(org, randomUUID(), ["tax"], details());
    expect(() => decryptPii(sent.nin_enc as string, ctx(org, randomUUID(), "nin_enc"))).toThrow();
  });

  it("sends only the sections that were asked for", () => {
    const sent = buildDetailsSubmission(randomUUID(), randomUUID(), ["pension"], details());
    expect(sent.pfa_name).toBe("Stanbic IBTC Pension");
    expect(sent.rsa_pin_enc).not.toBeNull();
    for (const key of [
      "date_of_birth",
      "home_address",
      "next_of_kin_name",
      "next_of_kin_phone",
      "nin_enc",
      "nin_last4",
      "tax_state",
      "nhf_opt_in",
      "bank_code",
      "bank_name",
      "account_name",
      "bank_account_enc",
      "bank_account_last4",
      "bank_account_digest",
    ]) {
      expect(sent[key], key).toBeNull();
    }
  });

  it("sends a bank only whole: the bank, the name on the account and the number together", () => {
    const org = randomUUID();
    const link = randomUUID();
    const partial = { ...details(), accountName: null };
    const sent = buildDetailsSubmission(org, link, ["bank"], partial);
    for (const key of [
      "bank_code",
      "bank_name",
      "account_name",
      "bank_account_enc",
      "bank_account_last4",
      "bank_account_digest",
    ]) {
      expect(sent[key], key).toBeNull();
    }
  });

  it("sends the NHF choice only when ticked, and only with the tax section", () => {
    expect(buildDetailsSubmission(randomUUID(), randomUUID(), ["tax"], details()).nhf_opt_in).toBe(
      true,
    );
    expect(
      buildDetailsSubmission(randomUUID(), randomUUID(), ["tax"], {
        ...details(),
        nhfOptIn: false,
      }).nhf_opt_in,
    ).toBeNull();
    expect(
      buildDetailsSubmission(randomUUID(), randomUUID(), ["bank"], details()).nhf_opt_in,
    ).toBeNull();
  });
});

describe("the bank account from a link (security review of PR #257)", () => {
  it("L1: the staff ID hint gives no example of what a staff ID looks like", () => {
    expect(CHECK_LABELS.staff_id.hint).not.toMatch(/EMP|[A-Z]{2,}-?\d/);
    expect(CHECK_LABELS.staff_id.hint).toBe("The staff ID your employer gave you.");
  });

  it("says the bank account is applied by someone other than the person who asked for it", () => {
    expect(DETAIL_SECTION_HINTS.bank).toContain("Someone other than you applies it");
    expect(DETAIL_SECTION_HINTS.bank).toContain("a third person approves it");
  });

  it("M1: shows the approver who asked, who applied and the names side by side", () => {
    const [who, names] = bankChangeOriginSentences(
      { issuedByName: "Tolu Bello", reviewedByName: "Hauwa Musa", typedAccountName: "Ada Okafor" },
      "Ada Okafor-Eze",
      "OKAFOR ADA",
    );
    expect(who).toBe(
      "Asked for by Tolu Bello; applied by Hauwa Musa. Neither of them can approve it.",
    );
    expect(names).toBe(
      "The employee typed the account name Ada Okafor. The bank says OKAFOR ADA. The employee is Ada Okafor-Eze.",
    );
  });

  it("M1: still shows the bank's name when nothing was typed", () => {
    const [, names] = bankChangeOriginSentences(
      { issuedByName: "A", reviewedByName: "B", typedAccountName: null },
      "Ada Okafor",
      "OKAFOR ADA",
    );
    expect(names).toBe("The bank says the account name is OKAFOR ADA. The employee is Ada Okafor.");
  });
});

describe("applying (the reviewer's input)", () => {
  const linkId = randomUUID();

  it("takes just a link by default: nothing is chosen, nothing is skipped", () => {
    const parsed = detailLinkApplySchema.parse({ linkId });
    expect(parsed).toEqual({ linkId, bankLookupId: null, nameCheckReason: null, skipBank: false });
  });

  it("takes the reviewer's bank check, a reason for a close match and the skip choice", () => {
    const lookup = randomUUID();
    const parsed = detailLinkApplySchema.parse({
      linkId,
      bankLookupId: lookup,
      nameCheckReason: "  She uses her married name  ",
      skipBank: "true",
    });
    expect(parsed).toEqual({
      linkId,
      bankLookupId: lookup,
      nameCheckReason: "She uses her married name",
      skipBank: true,
    });
    // A form sends empty strings for fields that weren't filled in.
    expect(
      detailLinkApplySchema.parse({ linkId, bankLookupId: "", nameCheckReason: "" }),
    ).toMatchObject({
      bankLookupId: null,
      nameCheckReason: null,
    });
  });

  it("refuses a lookup that isn't an id, and an account number written in the reason", () => {
    expect(detailLinkApplySchema.safeParse({ linkId, bankLookupId: "not-an-id" }).success).toBe(
      false,
    );
    expect(
      detailLinkApplySchema.safeParse({ linkId, nameCheckReason: "The number is 0123456789" })
        .success,
    ).toBe(false);
  });
});

describe("who can fill a bank account's three steps (review L1)", () => {
  const member = (userId: string, packs: string[], extra: Partial<BankStepMember> = {}) =>
    ({
      userId,
      packs,
      confirmed: true,
      areas: null,
      workerId: null,
      ...extra,
    }) satisfies BankStepMember;
  const worker = "worker-1";

  it("owner and HR only: the asker plus one other is not enough", () => {
    const count = bankStepPeople("owner-1", worker, [
      member("owner-1", ["owner"]),
      member("hr-1", ["hr"]),
    ]);
    expect(count).toMatchObject({ others: 1, enough: false });
  });

  it("owner, HR and unconfirmed Finance: Finance can't approve, so it is not enough", () => {
    const count = bankStepPeople("owner-1", worker, [
      member("owner-1", ["owner"]),
      member("hr-1", ["hr"], { confirmed: false }),
      member("fin-1", ["finance"], { confirmed: false }),
    ]);
    expect(count.approvers).toBe(0);
    expect(count.enough).toBe(false);
  });

  it("owner and two HR (confirmed): enough", () => {
    const count = bankStepPeople("owner-1", worker, [
      member("owner-1", ["owner"]),
      member("hr-1", ["hr"]),
      member("hr-2", ["hr"]),
    ]);
    expect(count).toMatchObject({ appliers: 2, approvers: 2, others: 2, enough: true });
  });

  it("owner, one HR and one confirmed Finance: enough (Finance approves, HR applies)", () => {
    expect(
      bankStepPeople("owner-1", worker, [
        member("owner-1", ["owner"]),
        member("hr-1", ["hr"]),
        member("fin-1", ["finance"]),
      ]).enough,
    ).toBe(true);
  });

  it("two Finance and the asker: nobody but the asker could apply", () => {
    const count = bankStepPeople("owner-1", worker, [
      member("owner-1", ["owner"]),
      member("fin-1", ["finance"]),
      member("fin-2", ["finance"]),
    ]);
    expect(count).toMatchObject({ appliers: 0, others: 2, enough: false });
  });

  it("a single person who could both apply and approve is one person, not two", () => {
    expect(
      bankStepPeople("hr-1", worker, [member("hr-1", ["hr"]), member("owner-1", ["owner"])]).enough,
    ).toBe(false);
  });

  it("the employee's own login, and a role hiding People, don't count", () => {
    const count = bankStepPeople("owner-1", worker, [
      member("owner-1", ["owner"]),
      member("hr-1", ["hr"], { workerId: worker }),
      member("hr-2", ["hr"], { areas: ["payroll"] }),
      member("hr-3", ["hr"], { areas: ["people"] }),
    ]);
    expect(count.others).toBe(1);
    expect(count.enough).toBe(false);
  });

  it("owners and super admins count even when nobody has confirmed anything", () => {
    expect(
      bankStepPeople("hr-1", worker, [
        member("hr-1", ["hr"], { confirmed: false }),
        member("owner-1", ["owner"], { confirmed: false }),
        member("sa-1", ["super_admin"], { confirmed: false }),
      ]).enough,
    ).toBe(true);
  });

  it("the warning and the discard sentence say what to do, in plain words", () => {
    expect(BANK_STEP_WARNING).toBe(
      "Your company has fewer than three people who could ask, apply and approve a bank account. Ask for everything except the bank account here, then add the bank account in People, Change bank details, where two people are enough.",
    );
    expect(BANK_DISCARD_SENTENCE).toContain("discarded");
    expect(BANK_DISCARD_SENTENCE).toContain("type them again");
  });
});
