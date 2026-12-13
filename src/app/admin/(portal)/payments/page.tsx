import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";

import { DataTable } from "@/components/data-table";
import { PageHeader } from "@/components/page-header";
import { formatDateTime } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireAdmin } from "@/server/admin/session";

import { ReviewPaymentForm } from "../customers/[id]/customer-actions";

export const metadata: Metadata = { title: "Payments to review" };

const OUTCOMES: Record<string, string> = {
  already_paid: "Invoice already paid",
  needs_review: "Needs a look",
  mismatch: "Amount or currency didn't match",
};

const rowSchema = z.object({
  id: z.uuid(),
  transaction_reference: z.string(),
  outcome: z.string(),
  organisation_id: z.uuid().nullable(),
  organisation_name: z.string().nullable(),
  invoice_number: z.string().nullable(),
  amount_kobo: z
    .string()
    .regex(/^-?\d{1,19}$/)
    .nullable()
    .transform((v) => (v === null ? null : BigInt(v))),
  currency: z.string().nullable(),
  provider_env: z.string().nullable(),
  recorded_at: z.string(),
});

async function PaymentsInner() {
  await requireAdmin("billing");
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_payments_to_review");
  if (error) throw new Error(`Could not load the payments: ${error.code}`);
  const rows = z.array(rowSchema).parse(data ?? []);
  return (
    <>
      <PageHeader
        back={{ href: "/admin", label: "Overview" }}
        title="Payments to review"
        description={`${rows.length} subscription ${rows.length === 1 ? "payment" : "payments"} that reached Metalira but gave no value. Refund or settle by hand, then mark as reviewed. No money moves here.`}
      />
      <DataTable
        caption="Payments to review"
        rows={rows}
        getRowId={(r) => r.id}
        empty="Nothing to review."
        columns={[
          {
            key: "ref",
            header: "Payment",
            cell: (r) => (
              <div className="flex flex-col">
                <span className="break-all">{r.transaction_reference}</span>
                <span className="text-xs text-fg-muted">
                  {OUTCOMES[r.outcome] ?? r.outcome}
                  {r.provider_env === "sandbox" ? " · sandbox" : ""}
                </span>
              </div>
            ),
          },
          {
            key: "company",
            header: "Company",
            cell: (r) =>
              r.organisation_id && r.organisation_name ? (
                <Link href={`/admin/customers/${r.organisation_id}`}>{r.organisation_name}</Link>
              ) : (
                "Not known"
              ),
          },
          { key: "invoice", header: "Invoice", cell: (r) => r.invoice_number ?? "" },
          { key: "at", header: "Received", cell: (r) => formatDateTime(r.recorded_at) },
          {
            key: "amount",
            header: "Amount",
            kind: "money",
            cell: (r) => (r.amount_kobo === null ? "" : formatNaira(r.amount_kobo)),
          },
          {
            key: "review",
            header: "Review",
            cell: (r) => (
              <div className="min-w-64">
                <ReviewPaymentForm paymentId={r.id} />
              </div>
            ),
          },
        ]}
      />
    </>
  );
}

/** Slice AP.3: subscription payments waiting for review (owner and billing admins). */
export default function AdminPaymentsPage() {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <PaymentsInner />
    </Suspense>
  );
}
