import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { ONBOARDING_STAFF } from "@/lib/self-onboarding";
import {
  detailLinkListStatus,
  type BankStepMember,
  isCheckKind,
  isDetailSection,
  type DetailCheckKind,
  type DetailLinkListStatus,
  type DetailLinkStatus,
  type DetailSection,
  type DetailsOnFile,
} from "@/lib/worker-details";
import {
  bankAccountDigest,
  loadWorkerNames,
  runBankLookup,
  takeCheckedName,
  type BankLookupView,
} from "@/server/billing/bank-lookup";
import { decryptPii, encryptPiiForDb, last4, type PiiContext } from "@/server/crypto/pii";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { bankAccountContext } from "./bank-changes";
import {
  detailLinkApplySchema,
  detailLinkCreateSchema,
  detailLinkIdSchema,
} from "./detail-links-schemas";

/**
 * Details links, the manager side (slice 11.11; docs/PHASE_11.md "What 11.11 built"). The owner,
 * a super admin or HR asks an existing employee for some sections of their details, cancels a
 * link, and applies what came back. Each change is one SQL function called with the user's own
 * client through mutate(), so the database checks the role, the People area and the link's state
 * again and writes the `onboarding.details_*` audit rows (ids and sections only).
 *
 * The raw token exists only in the result of the create function, returned to the action once: it
 * is emailed to the address on file, or shown to the person who asked for it, once, so they can
 * paste it into their own message. It is never stored, never logged and never put in a URL the
 * manager's browser keeps. The person's personal numbers are encrypted for the link's own row;
 * applying decrypts them here and encrypts them again for the employee's row (and the bank change)
 * so the database never sees them in the clear. Nothing personal is logged.
 */

type Client = SupabaseClient<Database>;

const LINK_TABLE = "worker_detail_links";

/** Roles that ask for, cancel and apply details: the owner, a super admin or HR. */
export const DETAIL_LINK_STAFF = ONBOARDING_STAFF;

/** Refusals raised as an ML code say their own plain words (src/lib/refusals.ts); the rest are ours. */
function dbError(error: PostgrestError, what: string): never {
  if (error.code === "22023" || error.code === "P0002") {
    throw new MutationError("invalid", error.message);
  }
  if (
    error.code === "23505" &&
    `${error.message} ${error.details ?? ""}`.includes("bank_detail_changes_one_open_key")
  ) {
    throw new MutationError(
      "invalid",
      "A bank change for this employee is already waiting. Approve, reject or withdraw it in People, Approvals first, then apply these details.",
    );
  }
  if (/^ML[A-Z0-9]{3}$/.test(error.code)) throw error;
  throw new Error(`${what} failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Ask, cancel
// ---------------------------------------------------------------------------

export interface IssuedDetailLink {
  linkId: string;
  workerId: string;
  /** The token. Only here, once. */
  token: string;
  expiresAt: Date;
  replaced: boolean;
  checkKind: DetailCheckKind;
  sections: DetailSection[];
  delivery: "email" | "copy";
}

export const createDetailLinkSpec: MutationSpec<typeof detailLinkCreateSchema, IssuedDetailLink> = {
  area: "people",
  module: "people",
  schema: detailLinkCreateSchema,
  roles: DETAIL_LINK_STAFF,
  run: async ({ supabase, organisationId, data }) => {
    const { data: rows, error } = await supabase.rpc("create_worker_details_link", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_sections: data.sections,
      p_delivery: data.delivery,
    });
    if (error) dbError(error, "create_worker_details_link");
    const row = rows?.[0];
    if (!row || !isCheckKind(row.link_check_kind)) {
      throw new Error("create_worker_details_link returned no link");
    }
    return {
      linkId: row.link_id,
      workerId: data.workerId,
      token: row.token,
      expiresAt: new Date(row.link_expires_at),
      replaced: row.replaced,
      checkKind: row.link_check_kind,
      sections: data.sections,
      delivery: data.delivery,
    };
  },
};

export const cancelDetailLinkSpec: MutationSpec<typeof detailLinkIdSchema, { linkId: string }> = {
  area: "people",
  module: "people",
  schema: detailLinkIdSchema,
  roles: DETAIL_LINK_STAFF,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_worker_details_link", {
      p_organisation_id: organisationId,
      p_link_id: data.linkId,
    });
    if (error) dbError(error, "cancel_worker_details_link");
    return { linkId: data.linkId };
  },
};

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

export interface AppliedDetails {
  linkId: string;
  workerId: string;
  bankPending: boolean;
  /** The reviewer applied everything but the bank account, which was dropped. */
  bankLeftOut: boolean;
}

function linkContext(organisationId: string, linkId: string, column: string): PiiContext {
  return { organisationId, table: LINK_TABLE, column, rowId: linkId };
}

function workerContext(organisationId: string, workerId: string, column: string): PiiContext {
  return { organisationId, table: "workers", column, rowId: workerId };
}

/** What the sender's numbers said they were: the last four characters must match the number. */
const SENT_CHANGED = "The details sent can't be checked. Cancel this link and ask for them again.";

/** Said when the bank section is applied without the reviewer's check with the bank (MLWDC). */
export const CHECK_BANK_FIRST =
  "Check the account name with the bank before applying. Choose Check the account name, or apply the rest without the bank account.";

/**
 * A refusal from the bank check says its words in the form's own sentence: the apply form shows
 * one message, not field errors.
 */
function plainRefusal(error: unknown): never {
  if (error instanceof MutationError) throw new MutationError("invalid", error.message);
  throw error;
}

/**
 * Applies what the person sent to the employee's record. The owner, a super admin or HR (the
 * database checks again, and refuses their own record). The numbers are decrypted from the link's
 * row and encrypted for the employee's row; the database sees only bytes and checks they match
 * what was sent. Bank details become a pending bank-detail request raised by the person who
 * applies, for a second person to approve (rule 10), after three checks (security review of
 * PR #257):
 *   - the person who asked for the details never applies the bank section, and never approves
 *     the change it led to (the database refuses both, MLWDA and MLWDB), so the issuer, the
 *     reviewer and the approver are three people;
 *   - the reviewer checks the account name with the bank first (the same lookup an ordinary bank
 *     change needs, `checkDetailsBankAction`), and the request carries that lookup and its result,
 *     `match` or `near` with a reason (`takeCheckedName`, which also refuses a no-match);
 *   - `skipBank` applies everything else and keeps no bank details at all, for a reviewer who
 *     can't check the account (the check is off, or the bank didn't answer).
 */
export const applyDetailsSpec: MutationSpec<typeof detailLinkApplySchema, AppliedDetails> = {
  area: "people",
  module: "people",
  schema: detailLinkApplySchema,
  roles: DETAIL_LINK_STAFF,
  run: async ({ supabase, organisationId, data }) => {
    const { data: link, error: readError } = await supabase
      .from("worker_detail_links")
      .select(
        "id, worker_id, status, nin_enc, nin_last4, rsa_pin_enc, rsa_pin_last4, bank_code, bank_account_enc, bank_account_last4, bank_account_digest",
      )
      .eq("organisation_id", organisationId)
      .eq("id", data.linkId)
      .maybeSingle();
    if (readError) throw new Error(`Could not read the link: ${readError.code}`);
    if (!link) throw new MutationError("invalid", "That link wasn't found. Refresh and try again.");
    if (link.status !== "submitted") {
      throw new MutationError(
        "invalid",
        "Nothing is waiting for review on this link. Refresh the page.",
      );
    }
    const from = (column: string) => linkContext(organisationId, link.id, column);
    const to = (column: string) => workerContext(organisationId, link.worker_id, column);

    let ninEnc: string | null = null;
    if (link.nin_enc) {
      const nin = decryptPii(link.nin_enc, from("nin_enc"));
      if (nin.slice(-4) !== link.nin_last4) throw new MutationError("invalid", SENT_CHANGED);
      ninEnc = encryptPiiForDb(nin, to("nin_enc"));
    }
    let rsaEnc: string | null = null;
    if (link.rsa_pin_enc) {
      const rsa = decryptPii(link.rsa_pin_enc, from("rsa_pin_enc"));
      if (rsa.slice(-4) !== link.rsa_pin_last4) throw new MutationError("invalid", SENT_CHANGED);
      rsaEnc = encryptPiiForDb(rsa, to("rsa_pin_enc"));
    }
    let bankEnc: string | null = null;
    let digest: string | null = null;
    let nameCheck: "match" | "near" | null = null;
    let nameCheckReason: string | null = null;
    const withBank = link.bank_account_enc !== null && !data.skipBank;
    if (withBank && link.bank_account_enc) {
      const number = decryptPii(link.bank_account_enc, from("bank_account_enc"));
      digest = link.bank_code ? bankAccountDigest(organisationId, link.bank_code, number) : null;
      // The reviewer saw the last four: they must belong to the number that will wait for approval.
      if (last4(number) !== link.bank_account_last4 || digest !== link.bank_account_digest) {
        throw new MutationError("invalid", SENT_CHANGED);
      }
      if (!data.bankLookupId || !link.bank_code) {
        throw new MutationError("invalid", CHECK_BANK_FIRST);
      }
      const expected = await loadWorkerNames(supabase, organisationId, link.worker_id);
      if (!expected) throw new MutationError("invalid", "That employee wasn't found.");
      try {
        const checked = await takeCheckedName(supabase, {
          organisationId,
          lookupId: data.bankLookupId,
          purpose: "worker_bank",
          workerId: link.worker_id,
          bankCode: link.bank_code,
          accountNumber: number,
          expected,
          reason: data.nameCheckReason,
        });
        nameCheck = checked.nameCheck;
        nameCheckReason = checked.reason;
      } catch (error) {
        plainRefusal(error);
      }
      bankEnc = encryptPiiForDb(number, bankAccountContext(organisationId, link.worker_id));
    }

    const { data: rows, error } = await supabase.rpc("apply_worker_details", {
      p_organisation_id: organisationId,
      p_link_id: link.id,
      p_nin_enc: ninEnc ?? undefined,
      p_rsa_pin_enc: rsaEnc ?? undefined,
      p_bank_account_enc: bankEnc ?? undefined,
      p_bank_account_digest: digest ?? undefined,
      p_bank_lookup_id: withBank ? (data.bankLookupId ?? undefined) : undefined,
      p_name_check: nameCheck ?? undefined,
      p_name_check_reason: nameCheckReason ?? undefined,
      p_skip_bank: data.skipBank,
    });
    if (error) dbError(error, "apply_worker_details");
    const row = rows?.[0];
    return {
      linkId: link.id,
      workerId: row?.applied_worker_id ?? link.worker_id,
      bankPending: row?.bank_pending ?? bankEnc !== null,
      bankLeftOut: link.bank_account_enc !== null && data.skipBank,
    };
  },
};

/**
 * "Check the account name" for the bank section of a link waiting for review (review M2): decrypts
 * the number on the server, looks it up with the bank as the reviewer, and returns the bank's name
 * and how it compares with the employee's, never the number. The lookup belongs to the reviewer,
 * the employee, the bank and the number, and backs one apply within 30 minutes.
 */
export async function lookupDetailsBank(
  supabase: Client,
  args: { organisationId: string; userId: string; linkId: string },
): Promise<BankLookupView> {
  const fail = (message: string): BankLookupView => ({ ok: false, message });
  const { data: link, error } = await supabase
    .from("worker_detail_links")
    .select("id, worker_id, status, issued_by, bank_code, bank_account_enc")
    .eq("organisation_id", args.organisationId)
    .eq("id", args.linkId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the link: ${error.code}`);
  if (!link || link.status !== "submitted") {
    return fail("Nothing is waiting for review on this link. Refresh the page.");
  }
  if (!link.bank_account_enc || !link.bank_code) {
    return fail("This link has no bank account to check.");
  }
  if (link.issued_by === args.userId) {
    return fail(
      "You asked for these details, so someone else applies the bank account. Ask another owner, super admin or HR.",
    );
  }
  const expected = await loadWorkerNames(supabase, args.organisationId, link.worker_id);
  if (!expected) return fail("That employee wasn't found.");
  const number = decryptPii(
    link.bank_account_enc,
    linkContext(args.organisationId, link.id, "bank_account_enc"),
  );
  return runBankLookup({
    organisationId: args.organisationId,
    userId: args.userId,
    purpose: "worker_bank",
    workerId: link.worker_id,
    bankCode: link.bank_code,
    accountNumber: number,
    expected,
  });
}

// ---------------------------------------------------------------------------
// Reads (the caller's own client; owner, super admin and HR read the table under RLS)
// ---------------------------------------------------------------------------

export interface DetailLinkListItem {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string;
  sections: DetailSection[];
  status: DetailLinkListStatus;
  delivery: "email" | "copy";
  issuedAt: string;
  expiresAt: string;
  submittedAt: string | null;
}

function sectionsOf(value: readonly string[] | null): DetailSection[] {
  return (value ?? []).filter(isDetailSection);
}

async function workerNames(
  supabase: Client,
  organisationId: string,
  ids: string[],
): Promise<Map<string, { name: string; staffId: string }>> {
  const out = new Map<string, { name: string; staffId: string }>();
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id")
    .eq("organisation_id", organisationId)
    .in("id", ids);
  if (error) throw new Error(`Could not load the employees: ${error.code}`);
  for (const w of data ?? []) {
    out.set(w.id, { name: `${w.first_name} ${w.last_name}`.trim(), staffId: w.staff_id });
  }
  return out;
}

/** The company's links, newest first. */
export async function loadDetailLinks(
  supabase: Client,
  organisationId: string,
): Promise<DetailLinkListItem[]> {
  const { data, error } = await supabase
    .from("worker_detail_links")
    .select("id, worker_id, sections, status, delivery, issued_at, expires_at, submitted_at")
    .eq("organisation_id", organisationId)
    .order("issued_at", { ascending: false })
    .limit(300);
  if (error) throw new Error(`Could not load the details links: ${error.code}`);
  const names = await workerNames(supabase, organisationId, [
    ...new Set((data ?? []).map((l) => l.worker_id)),
  ]);
  const now = new Date();
  return (data ?? []).map((l) => ({
    id: l.id,
    workerId: l.worker_id,
    workerName: names.get(l.worker_id)?.name ?? "Employee",
    staffId: names.get(l.worker_id)?.staffId ?? "",
    sections: sectionsOf(l.sections),
    status: detailLinkListStatus(l.status as DetailLinkStatus, l.expires_at, now),
    delivery: l.delivery === "email" ? "email" : "copy",
    issuedAt: l.issued_at,
    expiresAt: l.expires_at,
    submittedAt: l.submitted_at,
  }));
}

/** What the reviewer sees: what was sent (numbers as their last four) and what is on file now. */
export interface DetailsReview {
  id: string;
  /** The person who asked for the details (they never apply the bank account). */
  issuedBy: string;
  issuedByName: string;
  workerId: string;
  workerName: string;
  staffId: string;
  workerActive: boolean;
  sections: DetailSection[];
  status: DetailLinkListStatus;
  submittedAt: string | null;
  dateOfBirth: string | null;
  homeAddress: string | null;
  nextOfKinName: string | null;
  nextOfKinPhone: string | null;
  ninLast4: string | null;
  taxState: string | null;
  nhfOptIn: boolean;
  pfaName: string | null;
  rsaPinLast4: string | null;
  bankName: string | null;
  accountName: string | null;
  bankAccountLast4: string | null;
  onFile: DetailsOnFile;
}

export async function loadDetailsReview(
  supabase: Client,
  organisationId: string,
  linkId: string,
): Promise<DetailsReview | null> {
  const { data: l, error } = await supabase
    .from("worker_detail_links")
    .select(
      "id, worker_id, issued_by, sections, status, expires_at, submitted_at, date_of_birth, home_address, next_of_kin_name, next_of_kin_phone, nin_last4, tax_state, nhf_opt_in, pfa_name, rsa_pin_last4, bank_name, account_name, bank_account_last4",
    )
    .eq("organisation_id", organisationId)
    .eq("id", linkId)
    .maybeSingle();
  if (error) throw new Error(`Could not load the link: ${error.code}`);
  if (!l) return null;
  const [names, onFile, worker, issuer] = await Promise.all([
    workerNames(supabase, organisationId, [l.worker_id]),
    loadDetailsOnFile(supabase, organisationId, l.worker_id),
    supabase
      .from("workers")
      .select("status")
      .eq("organisation_id", organisationId)
      .eq("id", l.worker_id)
      .maybeSingle(),
    supabase.from("profiles").select("full_name").eq("user_id", l.issued_by).maybeSingle(),
  ]);
  return {
    id: l.id,
    issuedBy: l.issued_by,
    issuedByName: issuer.data?.full_name?.trim() || "A former user",
    workerId: l.worker_id,
    workerName: names.get(l.worker_id)?.name ?? "Employee",
    staffId: names.get(l.worker_id)?.staffId ?? "",
    workerActive: worker.data?.status === "active",
    sections: sectionsOf(l.sections),
    status: detailLinkListStatus(l.status as DetailLinkStatus, l.expires_at),
    submittedAt: l.submitted_at,
    dateOfBirth: l.date_of_birth,
    homeAddress: l.home_address,
    nextOfKinName: l.next_of_kin_name,
    nextOfKinPhone: l.next_of_kin_phone,
    ninLast4: l.nin_last4,
    taxState: l.tax_state,
    nhfOptIn: l.nhf_opt_in === true,
    pfaName: l.pfa_name,
    rsaPinLast4: l.rsa_pin_last4,
    bankName: l.bank_name,
    accountName: l.account_name,
    bankAccountLast4: l.bank_account_last4,
    onFile: onFile ?? EMPTY_ON_FILE,
  };
}

const EMPTY_ON_FILE: DetailsOnFile = {
  dateOfBirth: false,
  homeAddress: false,
  nextOfKin: false,
  nin: false,
  taxState: false,
  pfaName: false,
  rsaPin: false,
  bankAccount: false,
};

/** Whether the company holds each detail, as presence only. Null when the employee isn't found. */
export async function loadDetailsOnFile(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<DetailsOnFile | null> {
  const { data, error } = await supabase
    .from("workers")
    .select(
      "date_of_birth, home_address, next_of_kin_name, nin_enc, tax_state, pfa_name, rsa_pin_last4, rsa_pin_enc, bank_account_last4",
    )
    .eq("organisation_id", organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the employee: ${error.code}`);
  if (!data) return null;
  return {
    dateOfBirth: data.date_of_birth !== null,
    homeAddress: data.home_address !== null,
    nextOfKin: data.next_of_kin_name !== null,
    nin: data.nin_enc !== null,
    taxState: data.tax_state !== null,
    pfaName: data.pfa_name !== null,
    rsaPin: data.rsa_pin_enc !== null,
    bankAccount: data.bank_account_last4 !== null,
  };
}

/** The one open link for an employee, if there is one (waiting for them, or for a review). */
export interface OpenDetailLink {
  id: string;
  status: DetailLinkListStatus;
  sections: DetailSection[];
  expiresAt: string;
  submittedAt: string | null;
}

export async function loadOpenDetailLink(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<OpenDetailLink | null> {
  const { data, error } = await supabase
    .from("worker_detail_links")
    .select("id, status, sections, expires_at, submitted_at")
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .in("status", ["sent", "submitted"])
    .maybeSingle();
  if (error) throw new Error(`Could not read the details link: ${error.code}`);
  if (!data) return null;
  return {
    id: data.id,
    status: detailLinkListStatus(data.status as DetailLinkStatus, data.expires_at),
    sections: sectionsOf(data.sections),
    expiresAt: data.expires_at,
    submittedAt: data.submitted_at,
  };
}

/** An active employee missing a bank account or an RSA PIN, for "Ask for missing details". */
export interface MissingDetailsRow {
  workerId: string;
  name: string;
  staffId: string;
  missingBank: boolean;
  missingRsaPin: boolean;
  hasEmail: boolean;
  /** The open link, when one exists, so the list shows it instead of the button. */
  link: { id: string; status: DetailLinkListStatus } | null;
}

export async function loadWorkersMissingDetails(
  supabase: Client,
  organisationId: string,
  links: readonly DetailLinkListItem[],
): Promise<{ rows: MissingDetailsRow[]; total: number }> {
  const { data, error, count } = await supabase
    .from("workers")
    .select("id, first_name, last_name, staff_id, email, bank_account_last4, rsa_pin_enc", {
      count: "exact",
    })
    .eq("organisation_id", organisationId)
    .eq("status", "active")
    .or("bank_account_last4.is.null,rsa_pin_enc.is.null")
    .order("last_name")
    .order("first_name")
    .limit(200);
  if (error) throw new Error(`Could not load the employees: ${error.code}`);
  const open = new Map<string, { id: string; status: DetailLinkListStatus }>();
  for (const l of links) {
    if (l.status === "sent" || l.status === "submitted") open.set(l.workerId, l);
  }
  return {
    total: count ?? data?.length ?? 0,
    rows: (data ?? []).map((w) => ({
      workerId: w.id,
      name: `${w.first_name} ${w.last_name}`.trim(),
      staffId: w.staff_id,
      missingBank: w.bank_account_last4 === null,
      missingRsaPin: w.rsa_pin_enc === null,
      hasEmail: Boolean(w.email),
      link: open.get(w.id) ? { id: open.get(w.id)!.id, status: open.get(w.id)!.status } : null,
    })),
  };
}

/**
 * The company's managers as far as a bank account's three steps go (review L1), read under the
 * signed-in person's own RLS. Null when the read fails: the form then shows no warning and the
 * database still refuses what can't be done. Counted in `bankStepPeople`; nothing here returns a
 * name.
 */
export async function loadBankStepMembers(
  supabase: Client,
  organisationId: string,
): Promise<BankStepMember[] | null> {
  const [members, roles] = await Promise.all([
    supabase
      .from("memberships")
      .select("user_id, custom_role_id, packs, payroll_approver_confirmed_at, worker_id")
      .eq("organisation_id", organisationId),
    supabase.from("custom_roles").select("id, areas").eq("organisation_id", organisationId),
  ]);
  if (members.error || roles.error) return null;
  const areasOf = new Map((roles.data ?? []).map((r) => [r.id, r.areas]));
  return (members.data ?? []).map((m) => ({
    userId: m.user_id,
    packs: m.packs ?? [],
    confirmed: m.payroll_approver_confirmed_at !== null,
    areas: m.custom_role_id ? (areasOf.get(m.custom_role_id) ?? []) : null,
    workerId: m.worker_id,
  }));
}
