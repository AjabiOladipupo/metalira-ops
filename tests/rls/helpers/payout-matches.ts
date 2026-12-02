/**
 * Slice 6.9 seeding: a released October run with its bank file (through the real functions:
 * helpers/payout.ts), and bank statements written on the fly in the October fixture's layout, so
 * a salary debit can fall on today's date (a bank file is stamped when it is made, and an exact
 * match needs the debit within 10 days after that).
 */
import { lagosToday } from "@/lib/dates";

import { approveRun, releaseThroughBankFile, seedSubmittedRun } from "./payout";
import type { Client, TenantUser, TestUser } from "./supabase";

export interface StatementRow {
  /** `YYYY-MM-DD`; today in Lagos by default. */
  date?: string;
  narration: string;
  debitKobo?: bigint;
  creditKobo?: bigint;
  reference?: string;
}

const naira = (kobo: bigint) => {
  const whole = (kobo / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${whole}.${(kobo % 100n).toString().padStart(2, "0")}`;
};

const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** A statement for GTBank ••••4410 in the October fixture's column layout (OCTOBER_MAP). */
export function statementCsv(rows: readonly StatementRow[], openingKobo = 5_000_000_000n): Buffer {
  let balance = openingKobo;
  const today = lagosToday();
  const lines = rows.map((r, i) => {
    balance = balance - (r.debitKobo ?? 0n) + (r.creditKobo ?? 0n);
    const date = dmy(r.date ?? today);
    const ref = r.reference ?? `FT${Date.now().toString().slice(-6)}${i}`;
    return [
      date,
      date,
      ref,
      r.narration,
      r.debitKobo ? `"${naira(r.debitKobo)}"` : "",
      r.creditKobo ? `"${naira(r.creditKobo)}"` : "",
      `"${naira(balance)}"`,
    ].join(",");
  });
  return Buffer.from(
    [
      "Account Name,ADEBAYO FACILITY SERVICES LTD",
      "Account Number,0123454410",
      "Currency,NGN",
      "Period,statement",
      "",
      "Trans Date,Value Date,Reference,Narration,Debit,Credit,Balance",
      ...lines,
      "",
    ].join("\r\n"),
    "utf8",
  );
}

/**
 * An October run for `owner`'s company with `count` workers, approved by `finance` and released
 * through its bank file (made today). Returns the run, its workers and the batch.
 */
export async function releasedRun(
  admin: Client,
  owner: TenantUser,
  finance: TestUser,
  options: Parameters<typeof seedSubmittedRun>[2] = {},
) {
  const run = await seedSubmittedRun(admin, owner, options);
  await approveRun(admin, owner.orgId, run.runId, finance);
  const { batchId } = await releaseThroughBankFile(admin, owner, run.runId, finance);
  return { ...run, batchId };
}
