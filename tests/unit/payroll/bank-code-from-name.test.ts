/**
 * Slice BK.1 (owner, 13 Dec 2026, option B): a bank file works out a missing bank code from the
 * bank name only when the name names exactly one bank in src/lib/banks.ts; the people import
 * stores the code (and the list's name) and holds a row whose bank name it doesn't recognise.
 */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  BANK_NAME_KEYS,
  NIGERIAN_BANKS,
  bankCodeFromName,
  bankFromNameExact,
  bankNameKey,
} from "@/lib/banks";
import {
  decidePayout,
  hasUsableBankCode,
  planRefusal,
  resolvePayoutBankCode,
  summarisePlan,
  type PayoutPlanRow,
} from "@/lib/payroll/payout";
import { waitingReason, type SupplementRow } from "@/lib/payroll/supplement";
import {
  TEMPLATE_COLUMNS,
  validateImportTable,
  type ColumnKey,
  type ImportResult,
  type RowResult,
} from "@/server/people/import";
import { buildCommitPayload } from "@/server/people/imports/rows";

const MIGRATIONS = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url));

/** Review L4: the latest migration that defines private.bank_code_from_name. */
const MIGRATION = (() => {
  const files = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) =>
      /function private\.bank_code_from_name\(/.test(readFileSync(`${MIGRATIONS}${f}`, "utf8")),
    );
  const last = files[files.length - 1];
  if (!last) throw new Error("no migration defines private.bank_code_from_name");
  return `${MIGRATIONS}${last}`;
})();

describe("bankCodeFromName: exactly one bank", () => {
  it.each([
    ["GTBank", "058"],
    ["GTB", "058"],
    ["gtbank", "058"],
    ["G.T. Bank", "058"],
    ["GT Bank Plc", "058"],
    ["Guaranty Trust Bank", "058"],
    ["Guaranty Trust Bank Plc", "058"],
    ["  GTBank  ", "058"],
    ["Access Bank Plc", "044"],
    ["Access", "044"],
    ["First Bank", "011"],
    ["Zenith Bank", "057"],
  ])("%s means %s", (name, code) => {
    expect(bankCodeFromName(name)).toBe(code);
    expect(bankFromNameExact(name)?.code).toBe(code);
  });

  it.each([null, undefined, "", "   ", "Hijack Bank", "Bank", "Plc", "My cousin's bank"])(
    "%s names no bank",
    (name) => {
      expect(bankCodeFromName(name)).toBeUndefined();
      expect(bankFromNameExact(name)).toBeUndefined();
    },
  );

  it.each([
    "Union MFB",
    "Union Microfinance Bank",
    "Hope Microfinance Bank",
    "GTBank MFB",
    "Access PSB",
    "Zenith Microfinance",
  ])("%s doesn't match a bank of another kind (review M2)", (name) => {
    expect(bankCodeFromName(name)).toBeUndefined();
  });

  it.each([
    ["Moniepoint MFB", "50515"],
    ["Moniepoint Microfinance Bank", "50515"],
    ["9PSB", "120001"],
    ["Hope PSB", "120002"],
    ["Union Bank", "032"],
  ])("%s keeps its own kind: %s", (name, code) => {
    expect(bankCodeFromName(name)).toBe(code);
  });

  it("refuses a name two banks share", () => {
    // No key is shared today; the rule holds should the list ever gain one.
    const shared = new Map<string, Set<string>>();
    for (const [key, code] of BANK_NAME_KEYS) {
      shared.set(key, (shared.get(key) ?? new Set()).add(code));
    }
    for (const [key, codes] of shared) {
      if (codes.size > 1) expect(bankCodeFromName(key)).toBeUndefined();
      else expect(bankCodeFromName(key)).toBe([...codes][0]);
    }
  });

  it("gives every bank's own name and aliases back to that bank", () => {
    for (const bank of NIGERIAN_BANKS) {
      for (const name of [bank.name, ...(bank.aliases ?? [])]) {
        expect(bankCodeFromName(name), name).toBe(bank.code);
      }
    }
  });

  it("the database's list is BANK_NAME_KEYS exactly (SQL twin)", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const start = sql.indexOf("create function private.bank_code_from_name");
    const end = sql.indexOf(") as k(key, code, kind)", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = sql.slice(start, end);
    // Review L4: count every tuple loosely, so a row the strict pattern misses still fails.
    const loose = body.match(/\(\s*'[^']*'\s*,\s*'[^']*'\s*,\s*'[^']*'\s*\)/g) ?? [];
    const rows = [...body.matchAll(/\('([a-z0-9]+)', '([0-9]{3,6})', '([a-z_]+)'\)/g)].map((m) => [
      m[1],
      m[2],
      m[3],
    ]);
    expect(loose).toHaveLength(BANK_NAME_KEYS.length);
    expect(rows).toHaveLength(loose.length);
    expect(rows).toEqual(BANK_NAME_KEYS.map(([k, c, kind]) => [k, c, kind]));
  });

  it("the database's key function strips the same noise words", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).toContain(
      "'(plc|limited|ltd|nigeria|nig|bank|mfb|microfinancebank|microfinance)$'",
    );
    expect(bankNameKey("Moniepoint MFB")).toBe("moniepoint");
    expect(bankNameKey("Access Bank Plc")).toBe("access");
  });
});

const row = (over: Partial<PayoutPlanRow> = {}): PayoutPlanRow => ({
  payslipId: "p1",
  workerId: "w1",
  workerName: "Bola Pilot-Cleaner6",
  staffId: "PLT-0006",
  netKobo: 8_000_000n,
  bankName: "GTBank",
  bankCode: "058",
  accountName: "BOLA PILOT",
  bankAccountLast4: "1234",
  bankDetailChangeId: null,
  onFile: true,
  inHold: false,
  acknowledgedCode: null,
  bankCodeFromName: false,
  ...over,
});

describe("the bank file (payout plan)", () => {
  it("resolves like the database: stored code first, else the name's one code", () => {
    expect(resolvePayoutBankCode("058", "Zenith Bank")).toEqual({ code: "058", fromName: false });
    expect(resolvePayoutBankCode(null, "GTBank")).toEqual({ code: "058", fromName: true });
    expect(resolvePayoutBankCode(null, "GTB")).toEqual({ code: "058", fromName: true });
    expect(resolvePayoutBankCode(null, "Hijack Bank")).toEqual({ code: null, fromName: false });
    expect(resolvePayoutBankCode(null, null)).toEqual({ code: null, fromName: false });
  });

  it("pays a row whose code came from the bank name", () => {
    expect(decidePayout(row({ bankCodeFromName: true }))).toEqual({ kind: "pay" });
    const summary = summarisePlan([row({ bankCodeFromName: true })]);
    expect(summary.paid).toHaveLength(1);
    expect(planRefusal(summary)).toBeNull();
  });

  it("refuses a name matching no bank, as before", () => {
    const r = row({ bankName: "Hijack Bank", bankCode: null });
    expect(decidePayout(r)).toEqual({ kind: "refuse", reason: "no_code" });
    expect(planRefusal(summarisePlan([r]))).toMatch(/^No bank code for Bola Pilot-Cleaner6\./);
  });

  it("refuses when the database's derived code isn't what the name means", () => {
    expect(hasUsableBankCode({ bankName: "GTBank", bankCode: "044", bankCodeFromName: true })).toBe(
      false,
    );
    expect(
      decidePayout(row({ bankName: "Hijack Bank", bankCode: "058", bankCodeFromName: true })),
    ).toEqual({ kind: "refuse", reason: "no_code" });
  });

  it("keeps a stored code as it is", () => {
    expect(
      hasUsableBankCode({ bankName: "Hijack Bank", bankCode: "058", bankCodeFromName: false }),
    ).toBe(true);
  });
});

describe("the supplementary file", () => {
  const supplement = (over: Partial<SupplementRow> = {}): SupplementRow => ({
    ...row(),
    originalItemId: "i1",
    leftOutReason: "no_bank_details",
    ready: true,
    ...over,
  });

  it("counts a code from the bank name as a code", () => {
    expect(waitingReason(supplement({ bankCodeFromName: true }))).toBeNull();
  });

  it("still waits for a name matching no bank", () => {
    expect(waitingReason(supplement({ bankName: "Hijack Bank", bankCode: null }))).toBe(
      "no_bank_code",
    );
    expect(
      waitingReason(
        supplement({ bankName: "Hijack Bank", bankCode: "058", bankCodeFromName: true }),
      ),
    ).toBe("no_bank_code");
  });
});

// ---------------------------------------------------------------------------------------------
// The people import (scope added by the owner, 13 Dec 2026)
// ---------------------------------------------------------------------------------------------

const BASE: Record<ColumnKey, string> = {
  employee_id: "AFS-0001",
  first_name: "Kola",
  last_name: "Adebayo",
  phone: "08031110001",
  email: "",
  job_title: "Guard",
  department: "Security services",
  employment_type: "Permanent",
  start_date: "2023-05-02",
  line_manager_employee_id: "",
  client_company: "",
  project: "",
  site: "",
  shift_pattern: "",
  pay_type: "Monthly",
  basic_monthly: "105000",
  housing_monthly: "0",
  transport_monthly: "0",
  other_allowances_monthly: "0",
  daily_rate: "",
  bank_name: "GTBank",
  bank_account_number: "0123456789",
  account_name: "Kola Adebayo",
  nin: "",
  tin: "",
  tax_state: "Lagos",
  pfa_name: "",
  rsa_pin: "",
  nhf_opt_in: "N",
  annual_rent_declared: "",
  next_of_kin_name: "",
  next_of_kin_phone: "",
  staff_category: "",
};

function checkOne(bankName: string): RowResult {
  const record = { ...BASE, bank_name: bankName };
  const result = validateImportTable(
    [[...TEMPLATE_COLUMNS], TEMPLATE_COLUMNS.map((key) => record[key])],
    {},
  );
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return (result as Extract<ImportResult, { ok: true }>).rows[0] as RowResult;
}

describe("people import: the bank name", () => {
  it.each([
    ["GTBank", "GTBank (Guaranty Trust Bank)", "058"],
    ["gtb", "GTBank (Guaranty Trust Bank)", "058"],
    ["Guaranty Trust Bank Plc", "GTBank (Guaranty Trust Bank)", "058"],
    ["Access Bank Plc", "Access Bank", "044"],
  ])("%s is stored as %s, code %s", (typed, name, code) => {
    const r = checkOne(typed);
    expect(r.problems).toEqual([]);
    expect(r.normalised?.worker.bankName).toBe(name);
    expect(r.normalised?.worker.bankCode).toBe(code);
  });

  it("holds a name matching no bank, with Mark for HR to fix", () => {
    const r = checkOne("Hijack Bank");
    expect(r.status).toBe("held");
    expect(r.problems).toEqual([
      {
        code: "bank_name_unknown",
        column: "bank_name",
        message: "Bank name not recognised. Pick the bank from the list.",
        fix: { label: "Mark for HR to fix", patch: { bank_name: "" } },
      },
    ]);
  });

  it("holds a microfinance name that only matches a commercial bank (review M2)", () => {
    const r = checkOne("Union MFB");
    expect(r.status).toBe("held");
    expect(r.problems[0]?.code).toBe("bank_name_unknown");
    expect(resolvePayoutBankCode(null, "Union MFB")).toEqual({ code: null, fromName: false });
  });

  it("offers the one bank a near name points to, for a person to click", () => {
    const r = checkOne("Zenit");
    expect(r.status).toBe("held");
    expect(r.problems[0]?.code).toBe("bank_name_unknown");
    expect(r.problems[0]?.fix).toEqual({
      label: "Set bank to Zenith Bank",
      patch: { bank_name: "Zenith Bank" },
    });
  });

  it("never guesses when a name points to several banks", () => {
    // "Firs" starts both "First Bank of Nigeria" and "First City Monument Bank".
    const r = checkOne("Firs");
    expect(r.status).toBe("held");
    expect(r.problems[0]?.code).toBe("bank_name_unknown");
    expect(r.problems[0]?.fix).toEqual({ label: "Mark for HR to fix", patch: { bank_name: "" } });
    expect(r.normalised).toBeNull();
  });

  it("a blank bank name imports without bank details, as before", () => {
    const r = checkOne("");
    expect(r.problems).toEqual([]);
    expect(r.normalised?.worker.bankCode).toBeNull();
    expect(r.normalised?.worker.needsPayDetails).toBe(true);
  });

  it("sends the code with the bank name at commit", () => {
    // A throwaway key: never a real one.
    vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    const r = checkOne("gtb");
    const [item] = buildCommitPayload(
      "6f0c1f51-3c2b-4c5e-9d38-0d6a3b2f4a11",
      [{ rowId: "00000000-0000-4000-8000-000000000001", result: r }],
      () => "10000000-0000-4000-8000-000000000001",
    );
    expect(item?.worker.bank_name).toBe("GTBank (Guaranty Trust Bank)");
    expect(item?.worker.bank_code).toBe("058");
    vi.unstubAllEnvs();
  });
});
