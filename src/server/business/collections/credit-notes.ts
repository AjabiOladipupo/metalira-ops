import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import {
  CreditNoteError,
  composeCreditNote,
  creditRelease,
  lineLeft,
  type ComposedCreditNote,
  type CreditPick,
} from "@/lib/billing/credit-notes";
import { settle, settlementLabel } from "@/lib/billing/settlement";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, parseNairaToKobo, type Kobo } from "@/lib/money";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";

import {
  namedPaymentShares,
  wholeInvoiceWhtBound,
  wholeInvoiceWhtShares,
} from "@/lib/billing/withholding-evidence";

import {
  loadCreditableInvoice,
  loadInvoiceWhtBasis,
  loadRefunds,
  loadWhtTracker,
  type CreditableInvoiceView,
} from "./credit-notes-data";
import { loadClientCredit } from "./payments-data";

/**
 * Credit notes, refunds of client credit and WHT credit notes (slice 6.7; docs/PHASE_6.md
 * decisions 10, 15 and 16, open questions 16, 20 and 21's defaults; RULES_NIGERIA "Accountant's
 * answers").
 *
 * - "Credit this invoice": whole lines or an amount on a line, with a reason, and "bill again" on
 *   lines credited in full. The preview shows the invoice before and after, the expected WHT
 *   worked out again, what goes to the client's credit and the Work Units freed. The database
 *   works the figures out itself (`post_credit_note`) and refuses a total other than the one the
 *   person saw. Owner or Finance; no second person (open question 16's default), audited.
 * - Refunds: the company's own transfer of a client's credit back to it, with the day and the
 *   bank's reference, later matched to the statement debit. Metalira moves no money (rule 6).
 * - WHT credit notes: the client's own WHT credit note for allocations with WHT, with an optional
 *   scan (PDF, PNG or JPEG, checked by its first bytes) in the private `billing-evidence` bucket.
 *
 * Every write is the owner's or Finance's, through mutate() and a SQL function that checks the
 * role again. Lira registers them as agent: false. Reasons and references never carry an account
 * number; scans, URLs and narrations are never logged.
 */

export const CREDIT_EDITORS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];
export const CREDIT_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export const WHT_EVIDENCE_BUCKET = "billing-evidence";
/** A scan is at most 1.5 MB: Server Actions take 2 MB with the form around it. */
export const WHT_SCAN_MAX_BYTES = 1_572_864;

const reload = "Reload the page and try again";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const textOf = (min: number, max: number, what: string) =>
  z
    .string()
    .transform((v) => v.trim().replace(/\s+/g, " "))
    .pipe(
      z
        .string()
        .min(min, min > 1 ? `${what} needs at least ${min} characters` : `Enter ${what}`)
        .max(max, `${what} is at most ${max} characters`)
        .refine((v) => !/[\u0000-\u001f\u007f-\u009f<>]/.test(v), "Use letters, numbers and spaces")
        .refine((v) => referenceSafe(v, max > 100), "Leave account numbers out"),
    );

/**
 * No account number, BVN or NIN (rule 9): never a run of 10 or 11 digits, nor 10 digits once
 * spaces, dots, dashes and slashes are removed. A reference may still be one unbroken run of 12 or
 * more digits (a bank session id); a reason may not. The SQL twin is private.credit_text.
 */
export function referenceSafe(v: string, strict: boolean): boolean {
  if (/(^|[^0-9])[0-9]{10,11}($|[^0-9])/.test(v)) return false;
  if (/[0-9]{10}/.test(v.replace(/[\s.\-/]/g, ""))) return !strict && /^[0-9]{12,40}$/.test(v);
  return true;
}

export const reasonText = textOf(3, 500, "The reason");
const optionalReason = z
  .string()
  .optional()
  .transform((v) => (v ? v.trim() : ""))
  .pipe(z.union([z.literal(""), textOf(1, 500, "The reason")]))
  .transform((v) => (v ? v : null));

/** Naira typed by a person: "22,187.50"; empty is null. */
const optionalNaira = z
  .string()
  .optional()
  .transform((v, ctx): Kobo | null => {
    if (v === undefined || v.trim() === "") return null;
    try {
      const k = parseNairaToKobo(v);
      if (k > 0n && k <= 100_000_000_000_000n) return k;
    } catch {
      // fall through
    }
    ctx.addIssue({ code: "custom", message: "Enter an amount in naira above ₦0." });
    return z.NEVER;
  });

export const requiredNaira = optionalNaira.refine((v) => v !== null, "Enter an amount above ₦0.");

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");

/**
 * The credit form: `whole` credits every line in full; otherwise each ticked `line_<id>` is
 * credited, all of what is left or `amount_<id>` naira of it, and `again_<id>` frees its Work
 * Units. `expectedTotal` is the total the preview showed (kobo digits).
 */
export const postCreditNoteSchema = z
  .object({
    invoiceId: z.uuid(reload),
    reason: reasonText,
    whole: z.string().optional(),
    send: z.string().optional(),
    expectedTotal: z
      .string()
      .regex(/^\d{1,15}$/)
      .optional(),
    expectedOutstanding: z
      .string()
      .regex(/^\d{1,15}$/)
      .optional(),
  })
  .catchall(z.string())
  .transform((v, ctx) => {
    const picks: CreditPick[] = [];
    const ticked = new Set<string>();
    for (const [key, value] of Object.entries(v)) {
      const m = /^line_(.+)$/.exec(key);
      if (m && value === "on" && UUID_RE.test(m[1]!)) ticked.add(m[1]!.toLowerCase());
    }
    for (const lineId of ticked) {
      const raw = v[`amount_${lineId}`];
      let amountKobo: Kobo | undefined;
      if (typeof raw === "string" && raw.trim() !== "") {
        try {
          amountKobo = parseNairaToKobo(raw);
        } catch {
          ctx.addIssue({ code: "custom", message: "Enter amounts in naira.", path: ["reason"] });
          return z.NEVER;
        }
      }
      picks.push({
        lineId,
        ...(amountKobo !== undefined ? { amountKobo } : {}),
        billAgain: v[`again_${lineId}`] === "on",
      });
    }
    const againAll = new Set(
      Object.entries(v).flatMap(([key, value]) => {
        const m = /^again_(.+)$/.exec(key);
        return m && value === "on" && UUID_RE.test(m[1]!) ? [m[1]!.toLowerCase()] : [];
      }),
    );
    return {
      invoiceId: v.invoiceId,
      reason: v.reason,
      whole: v.whole === "on",
      send: v.send === "on",
      expectedTotal: v.expectedTotal ?? null,
      expectedOutstanding: v.expectedOutstanding ?? null,
      picks,
      againAll,
    };
  })
  .refine((v) => v.whole || v.picks.length > 0, {
    message: "Choose the lines to credit, or the whole invoice",
    path: ["whole"],
  });

export const sendCreditNoteSchema = z.object({ creditNoteId: z.uuid(reload) });

export const recordRefundSchema = z.object({
  clientId: z.uuid(reload),
  amount: requiredNaira,
  paidOn: isoDate,
  reference: textOf(1, 100, "the bank's reference"),
  reason: optionalReason,
});

export const matchRefundSchema = z.object({
  refundId: z.uuid(reload),
  lineId: z.uuid("Choose the debit"),
});

/**
 * One WHT credit note (AC.1): `split: "invoice"` covers an invoice, spread over its part payments
 * in proportion (the accountant's answer 2); `split: "payments"` covers the payments the client's
 * remittance schedule names.
 */
export const recordWhtCreditNoteSchema = z
  .object({
    clientId: z.uuid(reload),
    split: z.enum(["invoice", "payments"]).default("payments"),
    invoiceId: z
      .string()
      .optional()
      .transform((v) => (v ? v : null))
      .pipe(z.uuid("Choose the invoice it covers").nullable()),
    allocationIds: z
      .string()
      .optional()
      .transform((v) => [...new Set((v ?? "").split(/[\s,]+/).filter(Boolean))])
      .pipe(z.array(z.uuid("Choose the payments it covers")).max(200)),
    reference: textOf(1, 100, "the credit note's number"),
    issuedOn: isoDate,
    amount: requiredNaira,
  })
  .superRefine((v, ctx) => {
    if (v.split === "invoice" && !v.invoiceId) {
      ctx.addIssue({
        code: "custom",
        path: ["invoiceId"],
        message: "Choose the invoice it covers",
      });
    }
    if (v.split === "payments" && v.allocationIds.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["allocationIds"],
        message: "Choose the payments it covers",
      });
    }
  });

export const spreadWhtCreditNoteSchema = z.object({ whtCreditNoteId: z.uuid(reload) });

export const voidWhtCreditNoteSchema = z.object({
  whtCreditNoteId: z.uuid(reload),
  reason: reasonText,
});

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

export function fromCreditDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Your role can't credit invoices or record refunds. The owner or Finance does.",
    );
  }
  if (error.code === "P0002") throw new MutationError("invalid", `${error.message} ${reload}.`);
  if (/^(MLCX[1-9A-E]|MLHE9)$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message, {}, { cause: { code: error.code } });
  }
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------
// Credit notes
// ---------------------------------------------------------------------------

export interface CreditNotePlan {
  view: CreditableInvoiceView;
  composed: ComposedCreditNote;
  picks: CreditPick[];
  /** Standing sources the "bill again" lines free. */
  freed: number;
  release: ReturnType<typeof creditRelease>;
}

/** Works the credit note out for the form's picks, as the database will. */
export async function planCreditNote(
  ctx: Ctx,
  data: z.output<typeof postCreditNoteSchema>,
): Promise<CreditNotePlan> {
  const today = lagosToday();
  const view = await loadCreditableInvoice(ctx.supabase, ctx.organisationId, data.invoiceId, today);
  if (!view) throw new MutationError("invalid", "Only a posted invoice is credited.");
  const picks: CreditPick[] = data.whole
    ? view.invoice.lines
        // FP.5: a whole credit also gives back the deposit deductions (negative lines).
        .filter((l) => lineLeft(l) !== 0n)
        .map((l) => ({
          lineId: l.id,
          billAgain:
            data.againAll.has(l.id) &&
            l.kind !== "manual" &&
            l.kind !== "deposit" &&
            l.kind !== "deposit_deduction",
        }))
    : data.picks;
  let composed: ComposedCreditNote;
  try {
    composed = composeCreditNote(view.invoice, picks);
  } catch (error) {
    if (error instanceof CreditNoteError) throw new MutationError("invalid", error.message);
    throw error;
  }
  const freed = composed.lines
    .filter((l) => l.billAgain)
    .reduce((n, l) => n + (view.standingSources.get(l.lineId) ?? 0), 0);
  const b = view.balance;
  if (!b) throw new MutationError("invalid", `That invoice's balance couldn't be read. ${reload}.`);
  const inv = view.invoice;
  const release = creditRelease({
    creditKobo: -composed.totalKobo,
    outstandingKobo: b.outstandingKobo,
    whtLeftExpectedKobo:
      inv.clientDeductsWht === "expected"
        ? inv.expectedWhtKobo - inv.creditedWhtKobo + composed.expectedWhtKobo
        : 0n,
    vatLeftExpectedKobo: inv.clientWithholdsVat
      ? inv.vatKobo - inv.creditedVatKobo + composed.vatKobo
      : 0n,
    whtRecordedKobo: b.whtRecordedKobo,
    whtKeptSoFarKobo: view.whtKeptKobo,
    vatWithheldKobo: b.vatWithheldKobo,
    vatKeptSoFarKobo: view.vatKeptKobo,
  });
  return { view, composed, picks, freed, release };
}

export async function previewPostCreditNote(
  ctx: Ctx,
  data: z.output<typeof postCreditNoteSchema>,
): Promise<CapabilityPreview & { expectedTotal: string; expectedOutstanding: string }> {
  const today = lagosToday();
  const { view, composed, freed, release } = await planCreditNote(ctx, data);
  const b = view.balance;
  const changes: CapabilityPreview["changes"] = [];
  for (const l of composed.lines) {
    changes.push({
      label: `Line ${l.position}`,
      after: `${formatNaira(l.amountKobo)}${l.clearsLine ? " (all of it)" : ""}${l.billAgain ? " · bill again" : ""}`,
    });
  }
  if (view.invoice.vatTreatment === "standard") {
    changes.push({ label: "VAT", after: formatNaira(composed.vatKobo) });
  }
  changes.push({ label: "Credit note total", after: formatNaira(composed.totalKobo) });
  if (b) {
    const credited = b.creditedKobo - composed.totalKobo;
    const released = b.releasedKobo + release.releasedKobo;
    const after = settle(
      {
        totalKobo: b.totalKobo,
        paidKobo: b.paidKobo,
        whtRecordedKobo: b.whtRecordedKobo,
        vatWithheldKobo: b.vatWithheldKobo,
        creditedKobo: credited,
        releasedKobo: released,
        expectedWhtKobo: b.expectedWhtKobo + composed.expectedWhtKobo + release.whtKeptKobo,
        clientDeductsWht: b.clientDeductsWht,
        dueDate: b.dueDate,
      },
      today,
    );
    changes.push({
      label: `${view.number} still owes`,
      before: `${settlementLabel(b.settlement)} · ${formatNaira(b.outstandingKobo)}`,
      after: `${settlementLabel(after)} · ${formatNaira(after.outstandingKobo)}`,
    });
    if (composed.expectedWhtKobo !== 0n) {
      changes.push({
        label: "Expected WHT",
        before: formatNaira(b.expectedWhtKobo),
        after: formatNaira(b.expectedWhtKobo + composed.expectedWhtKobo + release.whtKeptKobo),
      });
    }
  }
  if (release.whtKeptKobo > 0n) {
    changes.push({
      label: "WHT already deducted",
      after: `${formatNaira(release.whtKeptKobo)} kept: the WHT credit stays with you`,
    });
  }
  if (release.vatKeptKobo > 0n) {
    changes.push({
      label: "VAT already withheld",
      after: `${formatNaira(release.vatKeptKobo)} kept`,
    });
  }
  if (release.toCreditKobo > 0n) {
    changes.push({
      label: "Client credit",
      after: `+${formatNaira(release.toCreditKobo)} to apply or refund`,
    });
  }
  if (freed > 0) {
    changes.push({
      label: "Billed again",
      after: `${freed} ${freed === 1 ? "approved day or period goes" : "approved days and periods go"} back to Ready to bill`,
    });
  }
  return {
    summary: `Issues a credit note today for ${formatNaira(-composed.totalKobo)} against ${view.number} (${view.clientName}), numbered when it posts.${data.send ? " It is then emailed to the client's billing contacts." : ""}`,
    changes,
    expectedTotal: (-composed.totalKobo).toString(),
    expectedOutstanding: (b?.outstandingKobo ?? 0n).toString(),
  };
}

export const postCreditNoteSpec: MutationSpec<
  typeof postCreditNoteSchema,
  {
    creditNoteId: string;
    invoiceId: string;
    send: boolean;
    organisationId: string;
    actorId: string;
  }
> = {
  area: "collections",
  schema: postCreditNoteSchema,
  roles: CREDIT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    // Posted only as previewed: the total and what the invoice owed (money review M1).
    if (!data.expectedTotal || !data.expectedOutstanding) {
      throw new MutationError("invalid", "Preview the credit note first.");
    }
    const plan = await planCreditNote(ctx, data);
    const { data: id, error } = await supabase.rpc("post_credit_note", {
      p_organisation_id: organisationId,
      p_invoice_id: data.invoiceId,
      p_lines: plan.composed.lines.map((l) => ({
        line_id: l.lineId,
        // A credit line is negative, except a deposit deduction given back (FP.5), which is
        // positive; the database takes each as its size.
        amount_kobo: (l.amountKobo < 0n ? -l.amountKobo : l.amountKobo).toString(),
        bill_again: l.billAgain,
      })),
      p_reason: data.reason,
      p_expected_total_kobo: data.expectedTotal,
      p_expected_outstanding_kobo: data.expectedOutstanding,
    });
    if (error) fromCreditDbError(error);
    return {
      creditNoteId: id!,
      invoiceId: data.invoiceId,
      send: data.send,
      organisationId,
      actorId: ctx.userId,
    };
  },
};

export const postCreditNotePreview: PreviewFn<typeof postCreditNoteSchema> = (ctx) =>
  previewPostCreditNote(ctx, ctx.data);

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

async function creditOf(ctx: Ctx, clientId: string): Promise<Kobo> {
  return (await loadClientCredit(ctx.supabase, ctx.organisationId, clientId)).get(clientId) ?? 0n;
}

export async function previewRecordRefund(
  ctx: Ctx,
  data: z.output<typeof recordRefundSchema>,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  if (data.paidOn > today || data.paidOn < addDays(today, -366)) {
    throw new MutationError("invalid", "The day you paid it is today or in the last year.");
  }
  const credit = await creditOf(ctx, data.clientId);
  const amount = data.amount!;
  if (amount > credit) {
    throw new MutationError("invalid", `The client has ${formatNaira(credit)} of credit.`);
  }
  return {
    summary: `Records that you refunded ${formatNaira(amount)} of the client's credit by your own transfer on ${formatDate(data.paidOn)}. Metalira moves no money.`,
    changes: [
      { label: "Client credit", before: formatNaira(credit), after: formatNaira(credit - amount) },
      { label: "Bank reference", after: data.reference },
    ],
  };
}

export const recordRefundSpec: MutationSpec<typeof recordRefundSchema, { refundId: string }> = {
  area: "collections",
  schema: recordRefundSchema,
  roles: CREDIT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: id, error } = await supabase.rpc("record_credit_refund", {
      p_organisation_id: organisationId,
      p_client_id: data.clientId,
      p_amount_kobo: data.amount!.toString(),
      p_paid_on: data.paidOn,
      p_reference: data.reference,
      ...(data.reason ? { p_reason: data.reason } : {}),
    });
    if (error) fromCreditDbError(error);
    return { refundId: id! };
  },
};

export const recordRefundPreview: PreviewFn<typeof recordRefundSchema> = (ctx) =>
  previewRecordRefund(ctx, ctx.data);

export async function previewMatchRefund(
  ctx: Ctx,
  data: z.output<typeof matchRefundSchema>,
): Promise<CapabilityPreview> {
  const [refund] = await loadRefunds(ctx.supabase, ctx.organisationId, {
    refundIds: [data.refundId],
  });
  if (!refund) throw new MutationError("invalid", `That refund wasn't found. ${reload}.`);
  if (refund.matchedLineId) {
    throw new MutationError("invalid", `That refund is matched already. ${reload}.`);
  }
  const { data: line, error } = await ctx.supabase
    .from("bank_statement_lines")
    .select("id, direction, status, value_date, amount_kobo::text")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.lineId)
    .maybeSingle();
  if (error || !line) throw new MutationError("invalid", `That debit wasn't found. ${reload}.`);
  if (
    line.direction !== "debit" ||
    line.status !== "new" ||
    BigInt(line.amount_kobo) !== refund.amountKobo ||
    line.value_date < refund.paidOn ||
    line.value_date > addDays(refund.paidOn, 10)
  ) {
    throw new MutationError(
      "invalid",
      "That debit doesn't match the refund: the same amount, money out, from the day paid to 10 days after.",
    );
  }
  return {
    summary: `Matches the ${formatNaira(refund.amountKobo)} debit of ${formatDate(line.value_date)} to the refund paid on ${formatDate(refund.paidOn)}.`,
    changes: [
      { label: "Statement debit", before: "Waiting", after: "Matched: client credit refund" },
    ],
  };
}

export const matchRefundSpec: MutationSpec<typeof matchRefundSchema, { matchId: string }> = {
  area: "collections",
  schema: matchRefundSchema,
  roles: CREDIT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: id, error } = await supabase.rpc("match_credit_refund", {
      p_organisation_id: organisationId,
      p_refund_id: data.refundId,
      p_line_id: data.lineId,
    });
    if (error) fromCreditDbError(error);
    return { matchId: id! };
  },
};

export const matchRefundPreview: PreviewFn<typeof matchRefundSchema> = (ctx) =>
  previewMatchRefund(ctx, ctx.data);

// ---------------------------------------------------------------------------
// WHT credit notes
// ---------------------------------------------------------------------------

export interface WhtScan {
  bytes: Uint8Array;
  type: "pdf" | "png" | "jpg";
}

/** The scan's kind from its first bytes (never its name or the browser's type), or null. */
export function scanType(bytes: Uint8Array): WhtScan["type"] | null {
  const starts = (sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts([0x25, 0x50, 0x44, 0x46, 0x2d])) return "pdf";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts([0xff, 0xd8, 0xff])) return "jpg";
  return null;
}

export const SCAN_MIME = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg" } as const;

export async function previewRecordWhtCreditNote(
  ctx: Ctx,
  data: z.output<typeof recordWhtCreditNoteSchema>,
  hasScan = false,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  if (data.issuedOn > today) {
    throw new MutationError("invalid", "A credit note's date isn't in the future.");
  }
  const amount = data.amount!;
  const scanText = hasScan ? ", with the scan" : "";
  if (data.split === "invoice") {
    const basis = await loadInvoiceWhtBasis(
      ctx.supabase,
      ctx.organisationId,
      data.invoiceId!,
      today,
    );
    if (!basis || basis.clientId !== data.clientId) {
      throw new MutationError(
        "invalid",
        `That invoice isn't this client's posted invoice. ${reload}.`,
      );
    }
    if (basis.coveredByAnother) {
      throw new MutationError(
        "invalid",
        "Another WHT credit note covers a payment on this invoice. Name the payments this one covers instead.",
      );
    }
    if (basis.newPayments.length === 0) {
      throw new MutationError(
        "invalid",
        "No payment on this invoice is waiting for this WHT credit note.",
      );
    }
    const bound = wholeInvoiceWhtBound(basis.expectedWhtKobo, basis.recordedWhtKobo);
    if (amount > bound) {
      throw new MutationError(
        "invalid",
        `The credit note is more than the ${formatNaira(bound)} WHT expected or recorded on ${basis.invoiceNumber}.`,
      );
    }
    const spread = wholeInvoiceWhtShares({
      noteLeftKobo: amount,
      basisKobo: basis.basisKobo,
      settledAllKobo: basis.settledAllKobo,
      newPayments: basis.newPayments,
    });
    const dateOf = new Map(basis.newPayments.map((p) => [p.allocationId, p]));
    return {
      summary: `Records the client's WHT credit note ${data.reference} of ${formatDate(data.issuedOn)} for ${formatNaira(amount)} on ${basis.invoiceNumber}, spread over its ${spread.shares.length} ${spread.shares.length === 1 ? "payment" : "payments"} in proportion to what each paid${scanText}.`,
      changes: [
        ...spread.shares.map((sh) => {
          const p = dateOf.get(sh.allocationId)!;
          return {
            label: `${basis.invoiceNumber} · paid ${formatDate(p.date)}`,
            before: `WHT recorded ${formatNaira(p.whtKobo)}`,
            after: `Share ${formatNaira(sh.shareKobo)} · received`,
          };
        }),
        ...(spread.awaitingPaymentKobo > 0n
          ? [
              {
                label: "Not paid yet",
                after: `${formatNaira(spread.awaitingPaymentKobo)} waits on the note for the next payment`,
              },
            ]
          : []),
      ],
    };
  }
  const tracker = await loadWhtTracker(ctx.supabase, ctx.organisationId, today, {
    clientId: data.clientId,
  });
  const rows = data.allocationIds.map((id) => tracker.rows.find((r) => r.allocationId === id));
  // Money review M1: a payment whose invoice has a standing whole-invoice note with a share still
  // to spread takes that note's share; naming it on another note would count its WHT twice.
  const waiting = rows.find((r) => r?.state === "waiting_on_note");
  if (waiting) {
    throw new MutationError(
      "invalid",
      `The client's WHT credit note for ${waiting.invoiceNumber} still has a share for this payment. Use "Spread over new payments" on that note instead.`,
    );
  }
  if (rows.some((r) => !r || r.state !== "awaited")) {
    throw new MutationError(
      "invalid",
      `Each payment must be this client's, with WHT recorded and still awaiting a credit note. ${reload}.`,
    );
  }
  const recorded = rows.reduce((s, r) => s + r!.whtKobo, 0n);
  if (amount > recorded) {
    throw new MutationError(
      "invalid",
      `The credit note is more than the ${formatNaira(recorded)} WHT recorded on the payments it covers. Add the payments it covers, or spread it over the invoice.`,
    );
  }
  const shares = new Map(
    namedPaymentShares(
      amount,
      rows.map((r) => ({ allocationId: r!.allocationId, recordedKobo: r!.whtKobo })),
    ).map((sh) => [sh.allocationId, sh.shareKobo]),
  );
  return {
    summary: `Records the client's WHT credit note ${data.reference} of ${formatDate(data.issuedOn)} for ${formatNaira(amount)}, covering ${rows.length} ${rows.length === 1 ? "payment" : "payments"}${scanText}.${amount < recorded ? ` It is ${formatNaira(recorded - amount)} less than the WHT recorded on them: follow it up with the client.` : ""}`,
    changes: [
      ...rows.map((r) => ({
        label: `${r!.invoiceNumber} · ${formatDate(r!.date)}`,
        before: `Awaiting · ${formatNaira(r!.whtKobo)}`,
        after:
          shares.get(r!.allocationId) === r!.whtKobo
            ? "Received"
            : `Received · share ${formatNaira(shares.get(r!.allocationId) ?? 0n)}`,
      })),
    ],
  };
}

export async function previewSpreadWhtCreditNote(
  ctx: Ctx,
  data: z.output<typeof spreadWhtCreditNoteSchema>,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  const tracker = await loadWhtTracker(ctx.supabase, ctx.organisationId, today);
  const note = tracker.notes.find((n) => n.id === data.whtCreditNoteId);
  if (!note || note.voided || !note.invoiceId) {
    throw new MutationError(
      "invalid",
      `That WHT credit note isn't standing on an invoice. ${reload}.`,
    );
  }
  const basis = await loadInvoiceWhtBasis(
    ctx.supabase,
    ctx.organisationId,
    note.invoiceId,
    today,
    note.id,
  );
  if (!basis || basis.newPayments.length === 0) {
    throw new MutationError(
      "invalid",
      "No payment on this invoice is waiting for this WHT credit note.",
    );
  }
  if (basis.coveredByAnother) {
    throw new MutationError(
      "invalid",
      "Another WHT credit note covers a payment on this invoice, so this one can't be spread further.",
    );
  }
  const spread = wholeInvoiceWhtShares({
    noteLeftKobo: note.amountKobo - basis.givenKobo,
    basisKobo: basis.basisKobo,
    settledAllKobo: basis.settledAllKobo,
    newPayments: basis.newPayments,
  });
  const dateOf = new Map(basis.newPayments.map((p) => [p.allocationId, p]));
  return {
    summary: `Gives ${note.reference}'s ${formatNaira(note.amountKobo - basis.givenKobo)} still waiting to ${spread.shares.length} new ${spread.shares.length === 1 ? "payment" : "payments"} on ${basis.invoiceNumber}, in proportion to what each paid.`,
    changes: [
      ...spread.shares.map((sh) => {
        const p = dateOf.get(sh.allocationId)!;
        return {
          label: `${basis.invoiceNumber} · paid ${formatDate(p.date)}`,
          before: `WHT recorded ${formatNaira(p.whtKobo)}`,
          after: `Share ${formatNaira(sh.shareKobo)} · received`,
        };
      }),
      ...(spread.awaitingPaymentKobo > 0n
        ? [
            {
              label: "Not paid yet",
              after: `${formatNaira(spread.awaitingPaymentKobo)} still waits on the note`,
            },
          ]
        : []),
    ],
  };
}

export const spreadWhtCreditNoteSpec: MutationSpec<
  typeof spreadWhtCreditNoteSchema,
  { payments: number }
> = {
  area: "collections",
  schema: spreadWhtCreditNoteSchema,
  roles: CREDIT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: count, error } = await supabase.rpc("spread_wht_credit_note", {
      p_organisation_id: organisationId,
      p_id: data.whtCreditNoteId,
    });
    if (error) fromCreditDbError(error);
    return { payments: count ?? 0 };
  },
};

export const spreadWhtCreditNotePreview: PreviewFn<typeof spreadWhtCreditNoteSchema> = (ctx) =>
  previewSpreadWhtCreditNote(ctx, ctx.data);

/** The spec for one WHT credit note; the scan (checked bytes) rides along when there is one. */
export function recordWhtCreditNoteSpec(
  scan: WhtScan | null = null,
): MutationSpec<typeof recordWhtCreditNoteSchema, { whtCreditNoteId: string }> {
  return {
    schema: recordWhtCreditNoteSchema,
    area: "collections",
    roles: CREDIT_EDITORS,
    run: async (ctx) => {
      const { supabase, organisationId, data } = ctx;
      const id = randomUUID();
      let path: string | null = null;
      const admin = createAdminSupabase({ channel: "web" });
      if (scan) {
        path = `${organisationId}/wht/${id}.${scan.type}`;
        const upload = await admin.storage.from(WHT_EVIDENCE_BUCKET).upload(path, scan.bytes, {
          contentType: SCAN_MIME[scan.type],
          upsert: false,
        });
        if (upload.error) {
          console.error("wht_scan.upload_failed:", upload.error.name);
          throw new MutationError("failed", "The scan didn't upload. Try again in a minute.");
        }
      }
      const { data: saved, error } = await supabase.rpc("record_wht_credit_note", {
        p_organisation_id: organisationId,
        p_id: id,
        p_client_id: data.clientId,
        p_reference: data.reference,
        p_issued_on: data.issuedOn,
        p_amount_kobo: data.amount!.toString(),
        ...(data.split === "invoice"
          ? { p_invoice_id: data.invoiceId! }
          : { p_allocation_ids: data.allocationIds }),
        ...(scan
          ? {
              p_scan_type: scan.type,
              p_scan_sha256: createHash("sha256").update(scan.bytes).digest("hex"),
              p_scan_size_bytes: scan.bytes.length,
            }
          : {}),
      });
      if (error) {
        // A refused record leaves no file behind.
        if (path) {
          const { error: removeError } = await admin.storage
            .from(WHT_EVIDENCE_BUCKET)
            .remove([path]);
          if (removeError) console.error("wht_scan.remove_failed:", removeError.name);
        }
        fromCreditDbError(error);
      }
      return { whtCreditNoteId: saved! };
    },
  };
}

export const recordWhtCreditNotePreview: PreviewFn<typeof recordWhtCreditNoteSchema> = (ctx) =>
  previewRecordWhtCreditNote(ctx, ctx.data);

export async function previewVoidWhtCreditNote(
  ctx: Ctx,
  data: z.output<typeof voidWhtCreditNoteSchema>,
): Promise<CapabilityPreview> {
  const tracker = await loadWhtTracker(ctx.supabase, ctx.organisationId, lagosToday());
  const note = tracker.notes.find((n) => n.id === data.whtCreditNoteId);
  if (!note || note.voided) {
    throw new MutationError("invalid", `That WHT credit note isn't standing. ${reload}.`);
  }
  return {
    summary: `Voids the WHT credit note ${note.reference} (${formatNaira(note.amountKobo)}). Its ${note.allocations} ${note.allocations === 1 ? "payment is" : "payments are"} awaited again.`,
    changes: [{ label: note.reference, before: "Received", after: "Voided" }],
  };
}

export const voidWhtCreditNoteSpec: MutationSpec<
  typeof voidWhtCreditNoteSchema,
  { voidId: string }
> = {
  area: "collections",
  schema: voidWhtCreditNoteSchema,
  roles: CREDIT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: id, error } = await supabase.rpc("void_wht_credit_note", {
      p_organisation_id: organisationId,
      p_id: data.whtCreditNoteId,
      p_reason: data.reason,
    });
    if (error) fromCreditDbError(error);
    return { voidId: id! };
  },
};

export const voidWhtCreditNotePreview: PreviewFn<typeof voidWhtCreditNoteSchema> = (ctx) =>
  previewVoidWhtCreditNote(ctx, ctx.data);

export type ScanLink = { ok: true; url: string } | { ok: false; message: string };

/** A 60-second signed URL for a WHT credit note's scan; open_wht_credit_note_scan decides. */
export async function whtScanLink(
  supabase: Ctx["supabase"],
  organisationId: string,
  id: string,
): Promise<ScanLink> {
  if (!UUID_RE.test(id)) return { ok: false, message: "That scan wasn't found." };
  const { data, error } = await supabase.rpc("open_wht_credit_note_scan", {
    p_organisation_id: organisationId,
    p_id: id,
  });
  if (error) {
    return {
      ok: false,
      message:
        error.code === "42501" ? "The owner or Finance opens scans." : "That scan wasn't found.",
    };
  }
  const parsed = z
    .object({
      storage_path: z.string().regex(/^[0-9a-f-]{36}\/wht\/[0-9a-f-]{36}\.(pdf|png|jpg)$/),
      scan_type: z.enum(["pdf", "png", "jpg"]),
    })
    .parse(data);
  // The path the database gave must be this company's and this record's (security review L3).
  if (!parsed.storage_path.startsWith(`${organisationId}/wht/${id.toLowerCase()}.`)) {
    return { ok: false, message: "That scan wasn't found." };
  }
  const { data: signed, error: signError } = await createAdminSupabase()
    .storage.from(WHT_EVIDENCE_BUCKET)
    .createSignedUrl(parsed.storage_path, 60, { download: `wht-credit-note.${parsed.scan_type}` });
  if (signError || !signed?.signedUrl) {
    console.error("wht_scan.sign_failed:", signError?.name ?? "no url");
    return { ok: false, message: "The scan can't be opened now. Try again in a minute." };
  }
  return { ok: true, url: signed.signedUrl };
}

export const whtScanSchema = z.object({ whtCreditNoteId: z.uuid(reload) });

export const openWhtScanSpec: MutationSpec<typeof whtScanSchema, ScanLink> = {
  area: "collections",
  schema: whtScanSchema,
  roles: CREDIT_EDITORS,
  run: async ({ supabase, organisationId, data }) =>
    whtScanLink(supabase, organisationId, data.whtCreditNoteId),
};
