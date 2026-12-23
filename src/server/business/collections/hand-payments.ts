import "server-only";

import { z } from "zod";

import {
  byHandText,
  entryText,
  HAND_DAYS_BACK,
  HAND_METHODS,
  near,
  type HandMethod,
} from "@/lib/billing/hand-payments";
import { settle } from "@/lib/billing/settlement";
import { addDays, formatDate } from "@/lib/dates";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";

import {
  afterDecision,
  allocationsJson,
  balanceChanges,
  creditLineOrRefuse,
  fromPaymentDbError,
  optionalReason,
  optionalUuid,
  PAYMENT_EDITORS,
  requiredReason,
  rowShape,
  rowsOf,
  type AllocationInput,
} from "./payments";
import {
  loadInvoiceBalances,
  loadPayments,
  type InvoiceBalance,
  type PaymentView,
} from "./payments-data";

/**
 * Slice 13.8: an invoice marked paid by hand, before the bank statement shows the money. The entry is a
 * payment of kind `hand` (migration 20270111110000_paid_by_hand): it settles the invoice, reminders
 * stop, and Received leaves it out until a bank line is linked to it. The people who confirm payments
 * do this, on screen only (never Lira); an owner alone may do all of it. The database checks every rule
 * again and makes sure no money is counted twice.
 */

type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

const reload = "Reload the page and try again";

/** `uuid,uuid` from a hidden field. */
const idList = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",") : []))
  .pipe(z.array(z.uuid(reload)).max(200));

export const recordHandSchema = z
  .object({
    method: z.enum(HAND_METHODS, "Choose how the client paid"),
    paidOn: z.iso.date("Choose the day the client paid"),
    /** What each invoice owed when the person looked, "id:kobo,id:kobo", from the preview. */
    owes: z
      .string()
      .regex(/^([0-9a-f-]{36}:[0-9]{1,15}(,|$))*$/i, reload)
      .optional(),
    /** Money of the same amount the person ticked as other payments: "line:<id>,payment:<id>". */
    different: z
      .string()
      .optional()
      .transform((v) => (v ? v.split(",") : []))
      .pipe(z.array(z.string().regex(/^(line|payment):[0-9a-f-]{36}$/, reload)).max(400)),
    note: optionalReason,
    ...rowShape,
  })
  .transform((v) => ({
    method: v.method,
    paidOn: v.paidOn,
    owes: v.owes ?? "",
    different: v.different,
    note: v.note,
    allocations: rowsOf(v),
  }))
  .refine((v) => v.allocations.length > 0, {
    message: "Choose the invoice the client paid",
    path: ["invoice1"],
  })
  .refine((v) => new Set(v.allocations.map((a) => a.invoiceId)).size === v.allocations.length, {
    message: "Choose each invoice once",
    path: ["invoice2"],
  })
  .superRefine((v, ctx) => {
    v.allocations.forEach((a, i) => {
      if (a.amountKobo <= 0n) {
        ctx.addIssue({
          code: "custom",
          message: "Enter an amount above ₦0",
          path: [`amount${i + 1}`],
        });
      }
    });
  });

type RecordHand = z.output<typeof recordHandSchema>;

/** The waiting credits the same amount as an entry, near its date: any may be this very payment. */
export async function creditsLikeIt(
  ctx: Ctx,
  entry: { method: HandMethod; paidOn: string; amountKobo: Kobo },
): Promise<{ id: string; valueDate: string }[]> {
  const { data, error } = await ctx.supabase
    .from("bank_statement_lines")
    .select("id, value_date")
    .eq("organisation_id", ctx.organisationId)
    .eq("direction", "credit")
    .in("status", ["new", "suspected_duplicate"])
    .eq("amount_kobo", Number(entry.amountKobo))
    .order("value_date")
    .limit(200);
  if (error) throw new Error(`Could not read the statement credits (${error.code})`);
  return data
    .filter((l) => near(entry, l.value_date, true))
    .map((l) => ({ id: l.id, valueDate: l.value_date }));
}

/**
 * The client's payments of the same amount within 27 days, or on one of these invoices, whatever became of them (matched, kept as
 * credit, linked, or entered by hand): any may be this very payment (record_hand_payment, MLHE2).
 */
export async function paymentsLikeIt(
  ctx: Ctx,
  entry: { clientId: string; paidOn: string; amountKobo: Kobo; invoiceIds: readonly string[] },
): Promise<{ id: string; text: string }[]> {
  const { data, error } = await ctx.supabase
    .from("payment_facts")
    .select("id, source, method, value_date, seen")
    .eq("organisation_id", ctx.organisationId)
    .eq("client_id", entry.clientId)
    .eq("amount_kobo", Number(entry.amountKobo))
    .eq("reversed", false)
    // Newest first: a client with more than this many of one amount is asked about the latest ones.
    .order("value_date", { ascending: false })
    .limit(200)
    .overrideTypes<
      {
        id: string;
        source: string;
        method: HandMethod | null;
        value_date: string;
        seen: boolean;
      }[],
      { merge: false }
    >();
  if (error) throw new Error(`Could not read the client's payments (${error.code})`);
  const onThese = new Map<string, Kobo>();
  if (data.length > 0) {
    const { data: rows, error: failed } = await ctx.supabase
      .from("payment_allocations")
      .select("payment_id, invoice_id, amount_kobo::text")
      .eq("organisation_id", ctx.organisationId)
      .in(
        "payment_id",
        data.map((p) => p.id),
      )
      .in("invoice_id", [...entry.invoiceIds]);
    if (failed) throw new Error(`Could not read the client's payments (${failed.code})`);
    for (const r of rows) {
      const key = `${r.payment_id}:${r.invoice_id}`;
      onThese.set(key, (onThese.get(key) ?? 0n) + toKobo(r.amount_kobo));
    }
  }
  const asked = data.filter(
    (p) =>
      (p.value_date >= addDays(entry.paidOn, -27) && p.value_date <= addDays(entry.paidOn, 27)) ||
      entry.invoiceIds.some((id) => (onThese.get(`${p.id}:${id}`) ?? 0n) > 0n),
  );
  return asked.map((p) => ({
    id: p.id,
    text: p.seen
      ? `the ${formatNaira(entry.amountKobo)} your bank shows on ${formatDate(p.value_date)}`
      : `the ${entryText({ method: p.method ?? "transfer", amountKobo: entry.amountKobo, paidOn: p.value_date })} entered by hand`,
  }));
}

async function balancesOf(
  ctx: Ctx,
  today: string,
  ids: readonly string[],
): Promise<Map<string, InvoiceBalance>> {
  const list = await loadInvoiceBalances(ctx.supabase, ctx.organisationId, {
    today,
    invoiceIds: ids,
  });
  return new Map(list.map((b) => [b.invoiceId, b]));
}

/** Raised when money of the same amount wasn't ticked as another payment. */
export class SameAmountError extends MutationError {
  constructor(
    /** "line:<id>" or "payment:<id>", what the tick answers for. */
    readonly found: readonly string[],
    known: readonly string[],
  ) {
    super(
      "invalid",
      known.length > 0
        ? `This client already has a payment of the same amount on record: ${known.join("; ")}. If it is that payment, stop here: it is counted already. If not, tick below.`
        : "A bank credit of the same amount is waiting on Money in. Match that one to the invoice instead, or tick below that this is a different payment.",
      { different: "Is it the same payment?" },
    );
  }
}

/** What each invoice owes after the entry, in words, with who still gets reminders. */
function afterRows(
  data: RecordHand,
  balances: ReadonlyMap<string, InvoiceBalance>,
  today: string,
): CapabilityPreview["changes"] {
  const changes = balanceChanges(data.allocations, balances, today, 1n);
  return data.allocations.flatMap((a, i) => {
    const b = balances.get(a.invoiceId)!;
    const left = b.outstandingKobo - a.amountKobo - a.whtKobo - a.vatWithheldKobo;
    const paidKobo = b.paidKobo + a.amountKobo;
    const after = settle(
      {
        totalKobo: b.totalKobo,
        paidKobo,
        whtRecordedKobo: b.whtRecordedKobo + a.whtKobo,
        vatWithheldKobo: b.vatWithheldKobo + a.vatWithheldKobo,
        creditedKobo: b.creditedKobo,
        releasedKobo: b.releasedKobo,
        expectedWhtKobo: b.expectedWhtKobo,
        clientDeductsWht: b.clientDeductsWht,
        dueDate: b.dueDate,
      },
      today,
    );
    const cash = data.method === "cash";
    const words = byHandText(
      after,
      {
        transferKobo: b.byHand.transferKobo + (cash ? 0n : a.amountKobo),
        cashKobo: b.byHand.cashKobo + (cash ? a.amountKobo : 0n),
      },
      paidKobo,
    );
    return [
      changes[i]!,
      { label: `${b.number} will read`, after: words ?? changes[i]!.after },
      {
        label: `Reminders for ${b.number}`,
        after: left === 0n ? "Stop" : `Go on for the ${formatNaira(left)} still owed`,
      },
    ];
  });
}

export async function previewRecordHand(ctx: Ctx, data: RecordHand): Promise<CapabilityPreview> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  if (data.paidOn > today || data.paidOn < addDays(today, -HAND_DAYS_BACK)) {
    throw new MutationError("invalid", "Check the date.", {
      paidOn: `Up to ${HAND_DAYS_BACK} days back, and not after today`,
    });
  }
  const balances = await balancesOf(
    ctx,
    today,
    data.allocations.map((a) => a.invoiceId),
  );
  const changes = afterRows(data, balances, today);
  const clients = new Set([...balances.values()].map((b) => b.clientId));
  if (clients.size !== 1) {
    throw new MutationError("invalid", "A payment pays invoices of one client only.");
  }
  const amountKobo = data.allocations.reduce((s, a) => s + a.amountKobo, 0n);
  const [credits, known] = await Promise.all([
    creditsLikeIt(ctx, { ...data, amountKobo }),
    paymentsLikeIt(ctx, {
      clientId: [...clients][0]!,
      paidOn: data.paidOn,
      amountKobo,
      invoiceIds: data.allocations.map((a) => a.invoiceId),
    }),
  ]);
  const found = [...credits.map((l) => `line:${l.id}`), ...known.map((p) => `payment:${p.id}`)];
  if (found.some((f) => !data.different.includes(f))) {
    throw new SameAmountError(
      found,
      known.map((p) => p.text),
    );
  }
  return {
    summary: `Records that the client paid ${entryText({ ...data, amountKobo })}. No money moves: this is a note of what you were paid.`,
    changes: [
      ...changes,
      {
        label: "Receipt",
        after:
          data.method === "cash"
            ? "Made now, and emailed to the client if you email receipts"
            : "Made when your bank statement shows the money",
      },
      ...(data.paidOn.slice(0, 7) < today.slice(0, 7)
        ? [
            {
              label: "VAT",
              after: `Counts in ${formatMonth(data.paidOn)}, in the accountant pack's own column for payments entered by hand`,
            },
          ]
        : []),
    ],
  };
}

const formatMonth = (day: string) =>
  new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T00:00:00Z`),
  );

const idsOf = (found: readonly string[], kind: "line" | "payment") =>
  found.flatMap((f) => (f.startsWith(`${kind}:`) ? [f.slice(kind.length + 1)] : []));

/** "id:kobo" of the invoices chosen: what they owe now, for the confirm step to hold to. */
export async function owesNow(ctx: Ctx, ids: readonly string[]): Promise<string> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const balances = await balancesOf(ctx, today, ids);
  return [...balances.values()].map((b) => `${b.invoiceId}:${b.outstandingKobo}`).join(",");
}

export const recordHandSpec: MutationSpec<
  typeof recordHandSchema,
  { paymentId: string; cash: boolean }
> = {
  area: "collections",
  schema: recordHandSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const owes = new Map(
      data.owes
        .split(",")
        .filter(Boolean)
        .map((p) => p.split(":") as [string, string]),
    );
    const { data: paymentId, error } = await supabase.rpc("record_hand_payment", {
      p_organisation_id: organisationId,
      // The invoices say whose payment it is.
      p_client_id: null as unknown as string,
      p_method: data.method,
      p_paid_on: data.paidOn,
      p_allocations: (allocationsJson(data.allocations) as { invoice_id: string }[]).map((a) => ({
        ...a,
        // Confirmed without a preview it names no balance, and the database refuses it.
        ...(owes.has(a.invoice_id) ? { owes_kobo: owes.get(a.invoice_id)! } : {}),
      })),
      p_different_lines: idsOf(data.different, "line"),
      p_different_payments: idsOf(data.different, "payment"),
      ...(data.note ? { p_note: data.note } : {}),
    });
    if (error) fromPaymentDbError(error);
    // Cash has its receipt now; a transfer or cheque has none until a bank line shows it.
    await afterDecision(ctx, data.method === "cash" ? [paymentId!] : []);
    return { paymentId: paymentId!, cash: data.method === "cash" };
  },
};

// ---------------------------------------------------------------------------
// Reversing an entry, and checking cash
// ---------------------------------------------------------------------------

async function openEntry(ctx: Ctx, paymentId: string): Promise<PaymentView> {
  const [entry] = await loadPayments(ctx.supabase, ctx.organisationId, {
    paymentIds: [paymentId],
    kind: "open",
  });
  if (!entry || !entry.method) {
    throw new MutationError(
      "invalid",
      `That entry isn't open any more: it was linked to a bank line or reversed. ${reload}.`,
    );
  }
  return entry;
}

const entryOf = (p: PaymentView) =>
  entryText({ method: p.method ?? "transfer", amountKobo: p.amountKobo, paidOn: p.paidOn });

const standingRows = (p: PaymentView): AllocationInput[] =>
  p.allocations.filter((a) => a.entry === "allocation" && !a.reversed);

export const reverseHandSchema = z.object({ paymentId: z.uuid(reload), reason: requiredReason });

export async function previewReverseHand(
  ctx: Ctx,
  data: z.output<typeof reverseHandSchema>,
): Promise<CapabilityPreview> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const entry = await openEntry(ctx, data.paymentId);
  const rows = standingRows(entry);
  const balances = await balancesOf(
    ctx,
    today,
    rows.map((a) => a.invoiceId),
  );
  const late = [...balances.values()].filter((b) => b.dueDate < today).map((b) => b.number);
  return {
    summary: `Reverses the ${entryOf(entry)} you entered by hand. The entry stays on record with your reason.`,
    changes: [
      ...balanceChanges(rows, balances, today, -1n),
      ...(late.length > 0
        ? [{ label: "Reminders", after: `Go on. ${late.join(", ")} may get one tomorrow morning` }]
        : []),
      ...(entry.method === "cash"
        ? [
            {
              label: "Receipt",
              after: "Cancelled. If the client has it, tell them: it isn't taken back for you",
            },
          ]
        : []),
    ],
  };
}

export const reverseHandSpec: MutationSpec<typeof reverseHandSchema, { paymentId: string }> = {
  area: "collections",
  schema: reverseHandSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("reverse_hand_payment", {
      p_organisation_id: ctx.organisationId,
      p_payment_id: ctx.data.paymentId,
      p_reason: ctx.data.reason,
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, []);
    return { paymentId: ctx.data.paymentId };
  },
};

export const checkCashSchema = z.object({ paymentId: z.uuid(reload) });

export async function previewCheckCash(
  ctx: Ctx,
  data: z.output<typeof checkCashSchema>,
): Promise<CapabilityPreview> {
  const entry = await openEntry(ctx, data.paymentId);
  return {
    summary: `Says you checked that the company has the ${entryOf(entry)}. It leaves the list to look at; the amounts don't change.`,
    changes: [],
  };
}

export const checkCashSpec: MutationSpec<typeof checkCashSchema, { paymentId: string }> = {
  area: "collections",
  schema: checkCashSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("check_hand_cash", {
      p_organisation_id: ctx.organisationId,
      p_payment_id: ctx.data.paymentId,
    });
    if (error) fromPaymentDbError(error);
    return { paymentId: ctx.data.paymentId };
  },
};

// ---------------------------------------------------------------------------
// The bank line: the same payment, the bank's figures instead, or a different payment
// ---------------------------------------------------------------------------

const paymentIds = idList.pipe(z.array(z.uuid()).min(1, "Choose the payment you entered"));

export const apartHandSchema = z.object({ lineId: z.uuid(reload), paymentIds });
export const linkHandSchema = apartHandSchema.extend({
  /** Ticked when the credit looks like another client's and is this one's all the same. */
  otherClient: z
    .string()
    .optional()
    .transform((v) => v === "on"),
});
export const unlinkHandSchema = z.object({ lineId: z.uuid(reload), reason: requiredReason });
export const replaceHandSchema = z
  .object({
    lineId: z.uuid(reload),
    paymentIds,
    clientId: optionalUuid,
    creditKept: rowShape.amount1,
    reason: requiredReason,
    ...rowShape,
  })
  .transform((v) => ({
    lineId: v.lineId,
    paymentIds: v.paymentIds,
    clientId: v.clientId,
    creditKeptKobo: v.creditKept,
    reason: v.reason,
    allocations: rowsOf(v),
  }))
  .refine((v) => v.allocations.length > 0 || v.creditKeptKobo > 0n, {
    message: "Choose an invoice, or keep the money as credit",
    path: ["invoice1"],
  });

async function openEntries(ctx: Ctx, ids: readonly string[]): Promise<PaymentView[]> {
  const entries = await loadPayments(ctx.supabase, ctx.organisationId, {
    paymentIds: ids,
    kind: "open",
  });
  if (entries.length !== new Set(ids).size) {
    throw new MutationError(
      "invalid",
      `That entry isn't open any more: it was linked to a bank line or reversed. ${reload}.`,
    );
  }
  return entries;
}

export async function previewLinkHand(
  ctx: Ctx,
  data: z.output<typeof linkHandSchema>,
): Promise<CapabilityPreview> {
  const [line, entries] = await Promise.all([
    creditLineOrRefuse(ctx, data.lineId),
    openEntries(ctx, data.paymentIds),
  ]);
  const total = entries.reduce((s, e) => s + e.amountKobo, 0n);
  if (total !== line.amountKobo) {
    throw new MutationError(
      "invalid",
      `The bank shows ${formatNaira(line.amountKobo)} and you entered ${formatNaira(total)}. Use the bank's figures instead.`,
    );
  }
  const awaiting = entries.some((e) => e.method !== "cash");
  return {
    summary: `Says the ${formatNaira(line.amountKobo)} your bank shows on ${formatDate(line.valueDate)} is the money you entered by hand. It is counted once.`,
    changes: [
      {
        label: "Received",
        after: `${formatNaira(line.amountKobo)}, dated ${formatDate(line.valueDate)} as the bank has it`,
      },
      { label: "What clients owe", after: "Doesn't change" },
      ...(awaiting
        ? [{ label: "Receipt", after: "Made now, with the bank's date" }]
        : [{ label: "Receipt", after: "The cash receipt stays" }]),
    ],
  };
}

export const linkHandSpec: MutationSpec<typeof linkHandSchema, { lineId: string }> = {
  area: "collections",
  schema: linkHandSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("link_hand_payments", {
      p_organisation_id: ctx.organisationId,
      p_line_id: ctx.data.lineId,
      p_payment_ids: ctx.data.paymentIds,
      ...(ctx.data.otherClient ? { p_other_client: true } : {}),
    });
    if (error?.code === "MLHED") {
      throw new MutationError("invalid", error.message, { otherClient: "Check who paid" });
    }
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, ctx.data.paymentIds);
    return { lineId: ctx.data.lineId };
  },
};

export async function previewApartHand(
  ctx: Ctx,
  data: z.output<typeof apartHandSchema>,
): Promise<CapabilityPreview> {
  const [line, entries] = await Promise.all([
    creditLineOrRefuse(ctx, data.lineId),
    openEntries(ctx, data.paymentIds),
  ]);
  return {
    summary: `Says the ${formatNaira(line.amountKobo)} bank credit of ${formatDate(line.valueDate)} and ${entries.map(entryOf).join(", ")} are different payments, so both will count. The credit then waits to be matched like any other.`,
    changes: [],
  };
}

export const apartHandSpec: MutationSpec<typeof apartHandSchema, { lineId: string }> = {
  area: "collections",
  schema: apartHandSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("tell_hand_payments_apart", {
      p_organisation_id: ctx.organisationId,
      p_line_id: ctx.data.lineId,
      p_payment_ids: ctx.data.paymentIds,
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, []);
    return { lineId: ctx.data.lineId };
  },
};

export async function previewReplaceHand(
  ctx: Ctx,
  data: z.output<typeof replaceHandSchema>,
): Promise<CapabilityPreview> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const [line, entries] = await Promise.all([
    creditLineOrRefuse(ctx, data.lineId),
    openEntries(ctx, data.paymentIds),
  ]);
  const allocated = data.allocations.reduce((s, a) => s + a.amountKobo, 0n);
  if (allocated + data.creditKeptKobo !== line.amountKobo) {
    throw new MutationError(
      "invalid",
      `The amounts add up to ${formatNaira(allocated + data.creditKeptKobo)}; the bank shows ${formatNaira(line.amountKobo)}.`,
    );
  }
  const undone = entries.flatMap(standingRows);
  const balances = await balancesOf(ctx, today, [
    ...new Set([...undone, ...data.allocations].map((a) => a.invoiceId)),
  ]);
  const changes = [...balances.values()].map((b) => {
    const sum = (rows: readonly AllocationInput[]) =>
      rows
        .filter((a) => a.invoiceId === b.invoiceId)
        .reduce((s, a) => s + a.amountKobo + a.whtKobo + a.vatWithheldKobo, 0n);
    const after = b.outstandingKobo + sum(undone) - sum(data.allocations);
    if (after < 0n) {
      throw new MutationError("invalid", `That is more than ${b.number} still owes.`);
    }
    return {
      label: b.number,
      before: `${formatNaira(b.outstandingKobo)} due`,
      after: `${formatNaira(after)} due`,
    };
  });
  return {
    summary: `Reverses ${entries.map(entryOf).join(", ")} entered by hand and records the ${formatNaira(line.amountKobo)} your bank shows on ${formatDate(line.valueDate)} instead.`,
    changes: [
      ...changes,
      ...(data.creditKeptKobo > 0n
        ? [{ label: "Client credit", after: `${formatNaira(data.creditKeptKobo)} kept` }]
        : []),
    ],
  };
}

export const replaceHandSpec: MutationSpec<typeof replaceHandSchema, { paymentId: string }> = {
  area: "collections",
  schema: replaceHandSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const { data: paymentId, error } = await supabase.rpc("replace_hand_payments", {
      p_organisation_id: organisationId,
      p_line_id: data.lineId,
      p_payment_ids: data.paymentIds,
      p_client_id: data.clientId as string,
      p_allocations: allocationsJson(data.allocations),
      p_credit_kept_kobo: data.creditKeptKobo.toString(),
      p_reason: data.reason,
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, [paymentId!]);
    return { paymentId: paymentId! };
  },
};

export async function previewUnlinkHand(
  ctx: Ctx,
  data: z.output<typeof unlinkHandSchema>,
): Promise<CapabilityPreview> {
  const { data: rows, error } = await ctx.supabase
    .from("payment_facts")
    .select("amount_kobo::text, method")
    .eq("organisation_id", ctx.organisationId)
    .eq("statement_line_id", data.lineId)
    .eq("source", "hand");
  if (error) throw new Error(`Could not read the linked entries (${error.code})`);
  if (rows.length === 0) {
    throw new MutationError("invalid", `That credit isn't linked to an entry. ${reload}.`);
  }
  const total = rows.reduce((s, r) => s + toKobo(r.amount_kobo!), 0n);
  return {
    summary: `Takes the link away. The ${formatNaira(total)} bank credit waits to be matched again, and what you entered by hand goes back to "not seen on a statement".`,
    changes: [
      { label: "What clients owe", after: "Doesn't change" },
      ...(rows.some((r) => r.method !== "cash")
        ? [{ label: "Receipt", after: "Cancelled. If the client has it, tell them" }]
        : []),
    ],
  };
}

export const unlinkHandSpec: MutationSpec<typeof unlinkHandSchema, { lineId: string }> = {
  area: "collections",
  schema: unlinkHandSchema,
  roles: PAYMENT_EDITORS,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("unlink_hand_payments", {
      p_organisation_id: ctx.organisationId,
      p_line_id: ctx.data.lineId,
      p_reason: ctx.data.reason,
    });
    if (error) fromPaymentDbError(error);
    await afterDecision(ctx, []);
    return { lineId: ctx.data.lineId };
  },
};
