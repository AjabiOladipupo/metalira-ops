import "server-only";

import { createHash } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  BANK_VERIFICATION_APPROVERS,
  BANK_VERIFICATION_MEMBERS,
  BUSINESS_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_KINDS_FOR,
  MAX_VERIFICATION_FILES,
  REQUIRED_KIND,
  compareNames,
  namesAcceptable,
  verificationStatus,
  type BusinessType,
  type DecisionRow,
  type DocumentKind,
  type NameResult,
  type VerificationDecisionKind,
  type VerificationStatus,
} from "@/lib/bank-verification";
import {
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  SIGNED_URL_SECONDS,
  checkUploadedBytes,
  extensionOf,
  type DocumentExt,
} from "@/lib/contract-documents";
import { formatCompanyAccount } from "@/lib/company-bank";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import { BANK_APPROVAL_CONFIRMATION_MESSAGE } from "@/lib/pay-access";
import { PiiDecryptError, decryptPii } from "@/server/crypto/pii";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { lookupAccountNameForVerification } from "./bank-lookup";
import { companyBankContext } from "./company-bank";

/**
 * Slice 9.5: company bank-details verification (docs/PHASE_9.md "What 9.5 built"; migration
 * 20261212160000_bank_verification.sql; owner decision 3, 11 Dec 2026).
 *
 * - Documents: start gives a signed upload token for one path in the private `bank-verification`
 *   bucket ({organisation_id}/{upload_id}.{ext}); the browser uploads; submitting reads each
 *   object back with the secret key, checks its magic bytes and size (PDF, PNG, JPEG), and records
 *   the verification and its files in one call for the person it verified
 *   (`record_bank_verification`). A refused upload is deleted.
 * - The account name: the server decrypts the account's number (rule 9: never logged, never
 *   returned) and asks the bank network for its name (src/server/billing/bank-lookup.ts, the
 *   existing lookup), then compares it with the name on the documents and the company's names
 *   (src/lib/bank-verification.ts). Without provider keys: "Name check not available yet", and the
 *   names are compared with the account's own name, from when it was added.
 * - Decisions run as the signed-in person (RLS, the database's two-person rule, MLCR8), never
 *   through Lira (agent false; the database refuses the Lira channel, MLBV5).
 * - No document number is asked for or stored: the files and the typed name only.
 */

type Client = SupabaseClient<Database>;

export const BANK_VERIFICATION_BUCKET = "bank-verification";

/** Review fix L2: stored file names say what the document is, never what it was called. */
const GENERIC_NAME: Record<DocumentKind, string> = {
  registration_certificate: "cac-certificate",
  registration_status: "cac-document",
  identity_document: "identity-document",
  other: "supporting-document",
};

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, " "))
    .pipe(
      z
        .string()
        .min(min, `Type ${what}`)
        .max(max, `Keep it to ${max} characters`)
        .regex(NO_CONTROL, "Remove the special characters")
        .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
        .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE),
    );

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalNote = z.preprocess(blankToNull, plainText(3, 500, "a note").nullish());

/** Database refusals in plain English (the database's own sentences). */
export function fromVerificationDbError(error: PostgrestError): never {
  switch (error.code) {
    case "42501":
      throw new MutationError("forbidden", error.message || "Your role can't do this.");
    case "MLCR8":
      throw new MutationError("forbidden", BANK_APPROVAL_CONFIRMATION_MESSAGE);
    case "MLAR1":
      throw new MutationError("forbidden", error.message);
    case "MLBVB":
      throw new MutationError("invalid", error.message, { password: error.message });
    case "MLBV2":
    case "MLBV3":
    case "MLBV4":
    case "MLBV5":
    case "MLBV6":
    case "MLBV7":
    case "MLBV8":
    case "MLBV9":
    case "MLBVA":
    case "MLBVC":
    case "P0002":
    case "22023":
      throw new MutationError("invalid", error.message);
  }
  throw new Error(`Bank verification refused (${error.code})`);
}

// ---------------------------------------------------------------------------
// Starting an upload
// ---------------------------------------------------------------------------

export const startVerificationUploadSchema = z.object({
  fileName: z.string().trim().min(1, "Choose the file.").max(255, "Rename the file."),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_DOCUMENT_BYTES, "The file is larger than 10 MB. Upload a smaller copy."),
});

export interface StartedVerificationUpload {
  fileId: string;
  path: string;
  token: string;
  fileExt: DocumentExt;
  contentType: string;
}

export const startVerificationUploadSpec: MutationSpec<
  typeof startVerificationUploadSchema,
  StartedVerificationUpload
> = {
  area: ["settings", "billing"],
  schema: startVerificationUploadSchema,
  roles: BANK_VERIFICATION_MEMBERS,
  run: async ({ supabase, organisationId, data }) => {
    const fileExt = extensionOf(data.fileName);
    if (!fileExt) throw new MutationError("invalid", "Upload a PDF, PNG or JPEG file.");
    const { data: started, error } = await supabase.rpc("start_bank_verification_upload", {
      p_organisation_id: organisationId,
      p_file_ext: fileExt,
    });
    if (error) fromVerificationDbError(error);
    const { id: fileId, path } = (started ?? {}) as { id?: string; path?: string };
    if (!fileId || !path) throw new Error("Could not start the upload");
    const { data: signed, error: signError } = await createAdminSupabase()
      .storage.from(BANK_VERIFICATION_BUCKET)
      .createSignedUploadUrl(path);
    if (signError || !signed) throw new Error("Could not prepare the upload");
    return {
      fileId,
      path,
      token: signed.token,
      fileExt,
      contentType: DOCUMENT_TYPES[fileExt].mime,
    };
  },
};

// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

const fileInput = z.object({
  fileId: z.uuid("Choose the documents again."),
  fileExt: z.enum(["pdf", "png", "jpg"]),
  fileName: z.string().trim().min(1).max(255),
  kind: z.enum(DOCUMENT_KINDS, "Choose what each document is."),
});

export const submitVerificationSchema = z
  .object({
    accountId: z.uuid("Choose the account."),
    businessType: z.enum(BUSINESS_TYPES, "Choose registered or not registered."),
    documentName: plainText(2, 200, "the name exactly as the documents show it"),
    note: optionalNote,
    files: z
      .array(fileInput)
      .min(1, "Add the documents.")
      .max(MAX_VERIFICATION_FILES, `Add at most ${MAX_VERIFICATION_FILES} documents.`),
  })
  .superRefine((v, ctx) => {
    if (v.files.some((f) => !DOCUMENT_KINDS_FOR[v.businessType].includes(f.kind))) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "Choose what each document is." });
    }
    if (!v.files.some((f) => f.kind === REQUIRED_KIND[v.businessType])) {
      ctx.addIssue({
        code: "custom",
        path: ["files"],
        message:
          v.businessType === "registered"
            ? "Add the CAC certificate of registration."
            : "Add the identity document.",
      });
    }
    if (new Set(v.files.map((f) => f.fileId)).size !== v.files.length) {
      ctx.addIssue({ code: "custom", path: ["files"], message: "Each document once." });
    }
  });

export interface SubmittedVerification {
  id: string;
  organisationId: string;
  lookup: "checked" | "not_available" | "failed";
  documentMatch: NameResult;
}

/** Deletes refused uploads, never one a bank_verification_files row names. */
async function deleteRefusedFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    const admin = createAdminSupabase();
    const { data: recorded, error } = await admin
      .from("bank_verification_files")
      .select("storage_path")
      .in("storage_path", paths);
    if (error) throw error;
    const kept = new Set((recorded ?? []).map((r) => r.storage_path));
    const gone = paths.filter((p) => !kept.has(p));
    if (gone.length === 0) return;
    const { error: removeError } = await admin.storage.from(BANK_VERIFICATION_BUCKET).remove(gone);
    if (removeError) throw removeError;
  } catch (cause) {
    console.error(
      "billing.verification_cleanup_failed:",
      cause instanceof Error ? cause.name : "unknown error",
    );
  }
}

const accountRow = z.object({
  id: z.uuid(),
  status: z.string(),
  bank_code: z.string().nullable(),
  account_name: z.string(),
  bank_account_enc: z.string().nullable(),
});

export const submitVerificationSpec: MutationSpec<
  typeof submitVerificationSchema,
  SubmittedVerification
> = {
  area: ["settings", "billing"],
  schema: submitVerificationSchema,
  roles: BANK_VERIFICATION_MEMBERS,
  run: async ({ supabase, organisationId, userId, data }) => {
    const admin = createAdminSupabase();

    // Review fix L3: what the record would refuse (the account, one open verification, the
    // daily cap) is refused before a name lookup is spent.
    const { error: checkError } = await supabase.rpc("bank_verification_send_check", {
      p_organisation_id: organisationId,
      p_account_id: data.accountId,
    });
    if (checkError) fromVerificationDbError(checkError);

    // The account (ops managers don't read the account table, so the server does, for a member
    // mutate() has checked; the database checks the role again on record).
    const { data: raw, error: accountError } = await admin
      .from("organisation_bank_accounts")
      .select("id, status, bank_code, account_name, bank_account_enc")
      .eq("organisation_id", organisationId)
      .eq("id", data.accountId)
      .maybeSingle();
    if (accountError) throw new Error(`Could not read the account (${accountError.code})`);
    const account = accountRow.safeParse(raw);
    if (!account.success || !["approved", "active"].includes(account.data.status)) {
      throw new MutationError(
        "invalid",
        "Only an approved account, or the one in use, can be verified.",
      );
    }

    const { data: org, error: orgError } = await admin
      .from("organisations")
      .select("legal_name, trading_name")
      .eq("id", organisationId)
      .maybeSingle();
    if (orgError) throw new Error(`Could not read the company (${orgError.code})`);
    const companyNames = [org?.legal_name ?? null, org?.trading_name ?? null];

    // The bank's name for the account, never logged.
    let lookup: Awaited<ReturnType<typeof lookupAccountNameForVerification>> = {
      status: "not_available",
    };
    if (account.data.bank_code && account.data.bank_account_enc) {
      let number: string | null = null;
      try {
        number = decryptPii(
          account.data.bank_account_enc,
          companyBankContext(organisationId, account.data.id),
        );
      } catch (error) {
        // Unreadable (or no key here): the name check can't run; the approver decides on the
        // documents and the account's own name. Logged by kind only.
        console.error(
          "billing.verification_number_unreadable:",
          error instanceof PiiDecryptError
            ? "decrypt"
            : error instanceof Error
              ? error.name
              : "unknown",
        );
      }
      if (number && /^\d{10}$/.test(number)) {
        lookup = await lookupAccountNameForVerification({
          organisationId,
          userId,
          bankCode: account.data.bank_code,
          accountNumber: number,
          names: [data.documentName],
        });
      } else {
        lookup = { status: "failed" };
      }
    }
    if (lookup.status === "limited") throw new MutationError("invalid", lookup.message);
    const compared = lookup.status === "checked" ? lookup.accountName : account.data.account_name;
    const names = compareNames({
      businessType: data.businessType,
      documentName: data.documentName,
      accountName: compared,
      companyNames,
    });
    if (!namesAcceptable(data.businessType, names.documentMatch)) {
      const who =
        lookup.status === "checked" ? "The bank's name for this account" : "The account name";
      const message =
        data.businessType === "unregistered"
          ? `${who}, ${compared}, isn't the same as the name on the identity document. For a business that isn't registered, they must be the same.`
          : `${who}, ${compared}, doesn't match the name on the documents. Use the business's own account.`;
      throw new MutationError("invalid", message, { documentName: message });
    }

    // Each document: this person's own upload, its bytes what it says it is.
    const checked: {
      id: string;
      kind: DocumentKind;
      file_ext: DocumentExt;
      file_name: string;
      size_bytes: number;
      sha256: string;
    }[] = [];
    const paths: string[] = [];
    for (const file of data.files) {
      const { data: upload, error } = await admin
        .from("bank_verification_uploads")
        .select("storage_path, file_ext")
        .eq("id", file.fileId)
        .eq("organisation_id", organisationId)
        .eq("uploaded_by", userId)
        .maybeSingle();
      if (error) throw new Error(`Could not read the upload (${error.code})`);
      if (!upload || upload.file_ext !== file.fileExt) {
        throw new MutationError("invalid", "Choose the documents again.");
      }
      paths.push(upload.storage_path);
      const download = await admin.storage
        .from(BANK_VERIFICATION_BUCKET)
        .download(upload.storage_path);
      if (download.error || !download.data) {
        throw new MutationError("invalid", `${file.fileName} didn't arrive. Choose it again.`);
      }
      const bytes = new Uint8Array(await download.data.arrayBuffer());
      const check = checkUploadedBytes(bytes, file.fileExt);
      if (!check.ok) {
        await deleteRefusedFiles([upload.storage_path]);
        throw new MutationError("invalid", `${file.fileName}: ${check.message}`);
      }
      checked.push({
        id: file.fileId,
        kind: file.kind,
        file_ext: file.fileExt,
        // Review fix L2: a generic name, never the uploaded one (it may hold a document number).
        file_name: `${GENERIC_NAME[file.kind]}-${checked.length + 1}.${file.fileExt}`,
        size_bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }

    const { data: id, error } = await admin.rpc("record_bank_verification", {
      p_actor: userId,
      p_organisation_id: organisationId,
      p_account_id: data.accountId,
      p_business_type: data.businessType,
      p_document_name: data.documentName,
      p_note: data.note ?? (null as unknown as string),
      p_lookup_status: lookup.status,
      p_lookup_source: (lookup.status === "checked" ? lookup.source : null) as unknown as string,
      p_lookup_account_name: (lookup.status === "checked"
        ? lookup.accountName
        : null) as unknown as string,
      p_document_match: names.documentMatch,
      p_company_match: names.companyMatch as unknown as string,
      p_document_company_match: names.documentCompanyMatch as unknown as string,
      p_files: checked,
    });
    if (error) {
      // Nothing was recorded (one transaction): the uploads go at once.
      await deleteRefusedFiles(paths);
      fromVerificationDbError(error);
    }
    if (!id) throw new Error("The verification was not saved");
    return { id, organisationId, lookup: lookup.status, documentMatch: names.documentMatch };
  },
};

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

export const decideVerificationSchema = z.object({
  verificationId: z.uuid("Choose a verification."),
  decision: z.enum(["approve", "reject"], "Choose approve or reject."),
  note: optionalNote,
});

export interface DecidedVerification {
  verificationId: string;
  organisationId: string;
  decisionId: string;
  decision: VerificationDecisionKind;
  /** Set when the approval waits 7 days because someone new was involved (rule 10, M4). */
  holdEndsAt?: string | null;
}

export const decideVerificationSpec: MutationSpec<
  typeof decideVerificationSchema,
  DecidedVerification
> = {
  area: ["settings", "billing"],
  schema: decideVerificationSchema,
  roles: BANK_VERIFICATION_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase.rpc("decide_bank_verification", {
      p_organisation_id: organisationId,
      p_verification_id: data.verificationId,
      p_decision: data.decision,
      p_note: data.note ?? undefined,
    });
    if (error) fromVerificationDbError(error);
    if (!row) throw new Error("The decision was not saved");
    return {
      verificationId: data.verificationId,
      organisationId,
      decisionId: row.id,
      decision: row.decision as VerificationDecisionKind,
      holdEndsAt: row.hold_ends_at,
    };
  },
};

export const withdrawVerificationSchema = z.object({
  verificationId: z.uuid("Choose a verification."),
});

export const withdrawVerificationSpec: MutationSpec<
  typeof withdrawVerificationSchema,
  { verificationId: string }
> = {
  area: ["settings", "billing"],
  schema: withdrawVerificationSchema,
  roles: BANK_VERIFICATION_MEMBERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("withdraw_bank_verification", {
      p_organisation_id: organisationId,
      p_verification_id: data.verificationId,
    });
    if (error) fromVerificationDbError(error);
    return { verificationId: data.verificationId };
  },
};

/**
 * The owner confirms their own submission alone (FP.3's rules). Run with the client that has just
 * signed in again (bank-verification-actions.ts), so the database sees a fresh password sign-in.
 */
export const confirmSoloVerificationSchema = z.object({
  verificationId: z.uuid("Choose a verification."),
  note: optionalNote,
});

export const confirmSoloVerificationSpec: MutationSpec<
  typeof confirmSoloVerificationSchema,
  DecidedVerification & { holdEndsAt: string }
> = {
  area: ["settings", "billing"],
  schema: confirmSoloVerificationSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase.rpc("confirm_bank_verification_solo", {
      p_organisation_id: organisationId,
      p_verification_id: data.verificationId,
      p_note: data.note ?? undefined,
    });
    if (error) fromVerificationDbError(error);
    if (!row?.hold_ends_at) throw new Error("The confirmation was not saved");
    return {
      verificationId: data.verificationId,
      organisationId,
      decisionId: row.id,
      decision: "solo_approved",
      holdEndsAt: row.hold_ends_at,
    };
  },
};

// ---------------------------------------------------------------------------
// Opening a document
// ---------------------------------------------------------------------------

export const verificationFileSchema = z.object({ fileId: z.uuid() });

/**
 * "Open": the file row read under the person's own RLS (members of the company who see Settings),
 * the audit row written by mutate(), then a 60-second link signed with the secret key.
 */
export const verificationFileLinkSpec: MutationSpec<
  typeof verificationFileSchema,
  { path: string; fileName: string }
> = {
  area: ["settings", "billing"],
  schema: verificationFileSchema,
  roles: BANK_VERIFICATION_MEMBERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("bank_verification_files")
      .select("storage_path, file_name")
      .eq("organisation_id", organisationId)
      .eq("id", data.fileId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the document (${error.code})`);
    if (!row || !row.storage_path.startsWith(`${organisationId}/`)) {
      throw new MutationError("invalid", "That document wasn't found.");
    }
    return { path: row.storage_path, fileName: row.file_name };
  },
  event: ({ data }) => ({
    action: "bank_verification.document_opened",
    entity: "bank_verification_files",
    entityId: data.fileId,
  }),
};

export async function signVerificationFile(file: {
  path: string;
  fileName: string;
}): Promise<string | null> {
  const signed = await createAdminSupabase()
    .storage.from(BANK_VERIFICATION_BUCKET)
    .createSignedUrl(file.path, SIGNED_URL_SECONDS, { download: file.fileName });
  if (signed.error || !signed.data) return null;
  return signed.data.signedUrl;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface VerificationFileView {
  id: string;
  kind: DocumentKind;
  fileName: string;
  sizeBytes: number;
}

export interface VerificationDecisionView {
  id: string;
  decision: VerificationDecisionKind;
  byName: string | null;
  note: string | null;
  at: string;
  holdEndsAt: string | null;
}

export interface VerificationView {
  id: string;
  accountId: string;
  version: number;
  businessType: BusinessType;
  documentName: string;
  companyNames: string[];
  /** "GTBank ••••4410 · ADEBAYO FACILITY SERVICES LTD", as it was when sent. */
  accountLabel: string;
  accountName: string;
  lookupStatus: "checked" | "not_available" | "failed";
  lookupTest: boolean;
  lookupAccountName: string | null;
  documentMatch: NameResult;
  companyMatch: NameResult | null;
  documentCompanyMatch: NameResult | null;
  note: string | null;
  submittedBy: string;
  submittedByName: string;
  submittedAt: string;
  status: VerificationStatus;
  verifiedAt: string | null;
  /** The decision the status comes from (a hold's id, for its cancel link). */
  decisionId: string | null;
  holdEndsAt: string | null;
  files: VerificationFileView[];
  decisions: VerificationDecisionView[];
}

export interface AccountVerificationState {
  accountId: string;
  /** The account's latest verification, or null: "Needs verification". */
  latest: VerificationView | null;
  history: VerificationView[];
}

const FORMER_USER = "A former user";

async function namesOf(supabase: Client, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const { data, error } = await supabase
    .from("profiles")
    .select("user_id, full_name")
    .in("user_id", unique);
  if (error) throw new Error(`Could not read names: ${error.code}`);
  return new Map(
    (data ?? []).flatMap((p) => (p.full_name?.trim() ? [[p.user_id, p.full_name.trim()]] : [])),
  );
}

/**
 * Every verification of the company, newest first, grouped by account, read under the person's
 * own RLS (the members who see Settings). Statuses are worked out as the database does.
 */
export async function loadVerifications(
  supabase: Client,
  organisationId: string,
  now: Date = new Date(),
): Promise<Map<string, AccountVerificationState>> {
  const [verifications, files, decisions] = await Promise.all([
    supabase
      .from("bank_verifications")
      .select(
        "id, account_id, version, business_type, document_name, company_legal_name, company_trading_name, bank_name, account_name, account_last4, lookup_status, lookup_source, lookup_account_name, document_match, company_match, document_company_match, note, submitted_by, created_at",
      )
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("bank_verification_files")
      .select("id, verification_id, document_kind, file_name, size_bytes::text")
      .eq("organisation_id", organisationId)
      .limit(500),
    supabase
      .from("bank_verification_decisions")
      .select(
        "id, verification_id, decision, decided_by, note, hold_ends_at, notified_at, created_at",
      )
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: true })
      .limit(1000),
  ]);
  for (const r of [verifications, files, decisions]) {
    if (r.error) throw new Error(`Could not read the verification: ${r.error.code}`);
  }
  const vRows = verifications.data ?? [];
  const dRows = decisions.data ?? [];
  const names = await namesOf(supabase, [
    ...vRows.map((v) => v.submitted_by),
    ...dRows.flatMap((d) => (d.decided_by ? [d.decided_by] : [])),
  ]);
  const out = new Map<string, AccountVerificationState>();
  for (const v of vRows) {
    const mine = dRows.filter((d) => d.verification_id === v.id);
    const rows: DecisionRow[] = mine.map((d) => ({
      id: d.id,
      decision: d.decision as VerificationDecisionKind,
      createdAt: d.created_at,
      holdEndsAt: d.hold_ends_at,
      notifiedAt: d.notified_at,
    }));
    const state = verificationStatus(rows, now);
    const holding = mine.find((d) => d.id === state.decisionId);
    const view: VerificationView = {
      id: v.id,
      accountId: v.account_id,
      version: v.version,
      businessType: v.business_type as BusinessType,
      documentName: v.document_name,
      companyNames: [v.company_legal_name, v.company_trading_name].filter(
        (n): n is string => typeof n === "string" && n !== "",
      ),
      accountLabel: formatCompanyAccount({
        bankName: v.bank_name,
        accountName: v.account_name,
        last4: v.account_last4,
      }),
      accountName: v.account_name,
      lookupStatus: v.lookup_status as VerificationView["lookupStatus"],
      lookupTest: v.lookup_status === "checked" && v.lookup_source !== "bank",
      lookupAccountName: v.lookup_account_name,
      documentMatch: v.document_match as NameResult,
      companyMatch: v.company_match as NameResult | null,
      documentCompanyMatch: v.document_company_match as NameResult | null,
      note: v.note,
      submittedBy: v.submitted_by,
      submittedByName: names.get(v.submitted_by) ?? FORMER_USER,
      submittedAt: v.created_at,
      status: state.status,
      verifiedAt: state.verifiedAt,
      decisionId: state.decisionId,
      holdEndsAt: holding?.hold_ends_at ?? null,
      files: (files.data ?? [])
        .filter((f) => f.verification_id === v.id)
        .map((f) => ({
          id: f.id,
          kind: f.document_kind as DocumentKind,
          fileName: f.file_name,
          sizeBytes: Number(f.size_bytes),
        })),
      decisions: mine
        .map((d) => ({
          id: d.id,
          decision: d.decision as VerificationDecisionKind,
          byName: d.decided_by ? (names.get(d.decided_by) ?? FORMER_USER) : null,
          note: d.note,
          at: d.created_at,
          holdEndsAt: d.hold_ends_at,
        }))
        .reverse(),
    };
    const entry = out.get(v.account_id) ?? { accountId: v.account_id, latest: null, history: [] };
    entry.history.push(view);
    if (!entry.latest || entry.latest.version < view.version) entry.latest = view;
    out.set(v.account_id, entry);
  }
  return out;
}

/** The solo path for the signed-in caller: 'open', or why not (the database decides). */
export async function loadVerificationSoloStatus(
  supabase: Client,
  organisationId: string,
): Promise<string> {
  const { data, error } = await supabase.rpc("bank_verification_solo_status", {
    p_organisation_id: organisationId,
  });
  if (error) return "not_owner";
  return typeof data === "string" ? data : "not_owner";
}

/**
 * The accounts a company can verify (approved on hold, or in use), read with the secret key for a
 * member the page has checked: ops managers don't read the account table. Masked: bank, last
 * four digits and account name.
 */
export interface VerifiableAccount {
  id: string;
  status: "approved" | "active";
  label: string;
  bankName: string;
  accountName: string;
  last4: string;
  appliesAfter: string | null;
}

export async function loadVerifiableAccounts(organisationId: string): Promise<VerifiableAccount[]> {
  const { data, error } = await createAdminSupabase()
    .from("organisation_bank_accounts")
    .select("id, status, bank_name, account_name, bank_account_last4, applies_after")
    .eq("organisation_id", organisationId)
    .in("status", ["approved", "active"])
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Could not read the accounts (${error.code})`);
  return (data ?? []).map((a) => ({
    id: a.id,
    status: a.status as "approved" | "active",
    label: formatCompanyAccount({
      bankName: a.bank_name,
      accountName: a.account_name,
      last4: a.bank_account_last4,
    }),
    bankName: a.bank_name,
    accountName: a.account_name,
    last4: a.bank_account_last4,
    appliesAfter: a.applies_after,
  }));
}
