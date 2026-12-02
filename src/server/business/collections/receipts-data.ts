import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { toKobo, type Kobo } from "@/lib/money";
import type { Database } from "@/types/db";

/**
 * Receipts as the screens show them (slice 6.6): on the Matched tab of /app/collections (per
 * payment) and on a posted invoice's page (receipts that paid it). Read as the signed-in user:
 * owner, admin and Finance read receipts (RLS); anyone else reads none.
 */

type Client = SupabaseClient<Database>;

export type ReceiptEmailState =
  | "sent"
  | "pending"
  | "refused_cap"
  | "failed"
  | "not_configured"
  | "not_sent";

export interface ReceiptView {
  id: string;
  number: string;
  paymentId: string;
  amountKobo: Kobo;
  issuedAt: string;
  cancelled: boolean;
  cancelReason: string | null;
  /** The receipt this one replaces, by number. */
  replacesNumber: string | null;
  /** Whether it pays at least one invoice (only those are emailed). */
  paysInvoices: boolean;
  hasPdf: boolean;
  /** The newest email's outcome. */
  email: ReceiptEmailState;
}

const row = z.object({
  id: z.uuid(),
  number: z.string(),
  payment_id: z.uuid(),
  amount_kobo: z.string().regex(/^\d{1,15}$/),
  issued_at: z.string(),
  replaces_receipt_id: z.uuid().nullable(),
  receipt_cancellations: z.array(z.object({ reason: z.string() })).nullable(),
  receipt_lines: z.array(z.object({ invoice_id: z.uuid() })).nullable(),
  receipt_documents: z.array(z.object({ id: z.uuid() })).nullable(),
  invoice_sends: z.array(z.object({ status: z.string(), created_at: z.string() })).nullable(),
});

const COLUMNS =
  "id, number, payment_id, amount_kobo::text, issued_at, replaces_receipt_id, receipt_cancellations(reason), receipt_lines(invoice_id), receipt_documents(id), invoice_sends(status, created_at)";

const EMAIL_STATES = new Set<ReceiptEmailState>([
  "sent",
  "pending",
  "refused_cap",
  "failed",
  "not_configured",
]);

function viewsOf(raw: unknown[]): ReceiptView[] {
  const rows = raw.map((r) => row.parse(r));
  const numberOf = new Map(rows.map((r) => [r.id, r.number]));
  return rows.map((r) => {
    const sends = [...(r.invoice_sends ?? [])].sort((a, b) =>
      b.created_at.localeCompare(a.created_at),
    );
    const sent = sends.some((s) => s.status === "sent");
    const latest = sends[0]?.status as ReceiptEmailState | undefined;
    const cancellation = r.receipt_cancellations?.[0] ?? null;
    return {
      id: r.id,
      number: r.number,
      paymentId: r.payment_id,
      amountKobo: toKobo(r.amount_kobo),
      issuedAt: r.issued_at,
      cancelled: cancellation !== null,
      cancelReason: cancellation?.reason ?? null,
      replacesNumber: r.replaces_receipt_id ? (numberOf.get(r.replaces_receipt_id) ?? null) : null,
      paysInvoices: (r.receipt_lines ?? []).length > 0,
      hasPdf: (r.receipt_documents ?? []).length > 0,
      email: sent ? "sent" : latest && EMAIL_STATES.has(latest) ? latest : "not_sent",
    };
  });
}

/** Each payment's receipts, newest first. */
export async function loadReceiptsForPayments(
  supabase: Client,
  organisationId: string,
  paymentIds: readonly string[],
): Promise<Map<string, ReceiptView[]>> {
  const out = new Map<string, ReceiptView[]>();
  for (let i = 0; i < paymentIds.length; i += 200) {
    const { data, error } = await supabase
      .from("receipts")
      .select(COLUMNS)
      .eq("organisation_id", organisationId)
      .in("payment_id", paymentIds.slice(i, i + 200))
      .order("issued_at", { ascending: false });
    if (error) throw new Error(`Could not read the receipts (${error.code})`);
    for (const v of viewsOf(data ?? [])) {
      const list = out.get(v.paymentId) ?? [];
      list.push(v);
      out.set(v.paymentId, list);
    }
  }
  return out;
}

/** The receipts that paid one invoice, newest first. */
export async function loadReceiptsForInvoice(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
): Promise<ReceiptView[]> {
  const { data: lines, error: linesError } = await supabase
    .from("receipt_lines")
    .select("receipt_id")
    .eq("organisation_id", organisationId)
    .eq("invoice_id", invoiceId)
    .limit(200);
  if (linesError) throw new Error(`Could not read the receipts (${linesError.code})`);
  const ids = [...new Set((lines ?? []).map((l) => l.receipt_id))];
  if (ids.length === 0) return [];
  const { data, error } = await supabase
    .from("receipts")
    .select(COLUMNS)
    .eq("organisation_id", organisationId)
    .in("id", ids)
    .order("issued_at", { ascending: false });
  if (error) throw new Error(`Could not read the receipts (${error.code})`);
  return viewsOf(data ?? []);
}

/** "Receipt RCT-0001 emailed", "Receipt RCT-0002 · cancelled". */
export function receiptStatusText(r: ReceiptView): string {
  if (r.cancelled) return `Receipt ${r.number} · cancelled`;
  if (!r.paysInvoices) return `Receipt ${r.number} · download only (kept as credit)`;
  switch (r.email) {
    case "sent":
      return `Receipt ${r.number} emailed`;
    case "pending":
      return `Receipt ${r.number} · sending`;
    case "refused_cap":
      return `Receipt ${r.number} · daily email limit reached, sends tomorrow`;
    case "failed":
      return `Receipt ${r.number} · the email didn't go`;
    case "not_configured":
      return `Receipt ${r.number} · email isn't set up`;
    default:
      return `Receipt ${r.number} · not emailed`;
  }
}
