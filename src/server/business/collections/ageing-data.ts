import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  AGEING_BUCKETS,
  AGEING_BUCKET_LABEL,
  ageingBuckets,
  type Ageing,
  type AgeingBucket,
} from "@/lib/billing/ageing";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { PaymentsReadError, loadInvoiceBalances, type InvoiceBalance } from "./payments-data";

/**
 * Ageing and reminder reads (slice 6.8), with the signed-in user's own client under RLS:
 * - ageing from `invoice_balances` through `settle()` (src/lib/billing/ageing.ts), for the
 *   company or one client (owner, admin, Finance; an ops manager on the client page);
 * - reminder pauses (owner, admin, Finance) and the reminders an invoice has had;
 * - a counts-and-totals summary for Lira: buckets, the clients and invoice numbers in each
 *   overdue bucket, never a contact, an address or an account number.
 */

type Client = SupabaseClient<Database>;

export interface CompanyAgeing {
  ageing: Ageing;
  balances: Map<string, InvoiceBalance>;
}

/** Ageing of the company's (or one client's) posted invoices on `today`, the company's day. */
export async function loadAgeing(
  supabase: Client,
  organisationId: string,
  options: { today: string; clientId?: string },
): Promise<CompanyAgeing> {
  const balances = await loadInvoiceBalances(supabase, organisationId, {
    today: options.today,
    clientId: options.clientId,
    openOnly: true,
  });
  return {
    ageing: ageingFromBalances(balances, options.today),
    balances: new Map(balances.map((b) => [b.invoiceId, b])),
  };
}

export function ageingFromBalances(balances: readonly InvoiceBalance[], today: string): Ageing {
  return ageingBuckets(
    balances.map((b) => ({
      invoiceId: b.invoiceId,
      clientId: b.clientId,
      outstandingKobo: b.settlement.outstandingKobo,
      dueDate: b.dueDate,
    })),
    today,
  );
}

// ---------------------------------------------------------------------------
// Pauses
// ---------------------------------------------------------------------------

const pauseRow = z.object({
  id: z.uuid(),
  client_id: z.uuid(),
  invoice_id: z.uuid().nullable(),
  action: z.enum(["pause", "resume"]),
  reason: z.string().nullable(),
  actor_id: z.uuid(),
  created_at: z.string(),
});

export interface PauseState {
  paused: boolean;
  reason: string | null;
  since: string | null;
  actorId: string | null;
}

export interface ReminderPauses {
  /** The client's own pause (whole client). */
  client: (clientId: string) => PauseState;
  /** One invoice's pause. */
  invoice: (invoiceId: string) => PauseState;
  /** False when the reader can't see pauses (an ops manager). */
  readable: boolean;
}

const OFF: PauseState = { paused: false, reason: null, since: null, actorId: null };

/** The newest pause row per client and per invoice: owner, admin and Finance read them. */
export async function loadReminderPauses(
  supabase: Client,
  organisationId: string,
  options: { clientId?: string; readable: boolean },
): Promise<ReminderPauses> {
  if (!options.readable) {
    return { client: () => OFF, invoice: () => OFF, readable: false };
  }
  // Paged (slice 6.10): the API returns at most 1,000 rows a request.
  const { data, error } = await readAllPages((from, to) => {
    let query = supabase
      .from("reminder_pauses")
      .select("id, client_id, invoice_id, action, reason, actor_id, created_at")
      .eq("organisation_id", organisationId);
    if (options.clientId) query = query.eq("client_id", options.clientId);
    return query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);
  });
  if (error) throw new PaymentsReadError("reminder pauses", error.code);
  const clients = new Map<string, PauseState>();
  const invoices = new Map<string, PauseState>();
  for (const raw of data ?? []) {
    const r = pauseRow.parse(raw);
    const target = r.invoice_id ? invoices : clients;
    const key = r.invoice_id ?? r.client_id;
    if (target.has(key)) continue;
    target.set(
      key,
      r.action === "pause"
        ? { paused: true, reason: r.reason, since: r.created_at, actorId: r.actor_id }
        : { ...OFF, since: r.created_at, actorId: r.actor_id },
    );
  }
  return {
    client: (id) => clients.get(id) ?? OFF,
    invoice: (id) => invoices.get(id) ?? OFF,
    readable: true,
  };
}

// ---------------------------------------------------------------------------
// Reminders an invoice has had
// ---------------------------------------------------------------------------

const reminderRow = z.object({
  send_id: z.uuid(),
  step_on: z.string(),
  outstanding_kobo: z.string().regex(/^\d{1,15}$/),
  created_at: z.string(),
});

const sendRow = z.object({
  id: z.uuid(),
  status: z.enum(["pending", "sent", "failed", "not_configured", "refused_cap"]),
  refused_by: z.string().nullable(),
  contact_ids: z.array(z.uuid()),
});

export interface InvoiceReminder {
  sendId: string;
  stepOn: string;
  outstandingKobo: bigint;
  at: string;
  status: "pending" | "sent" | "failed" | "not_configured" | "refused_cap";
  refusedBy: string | null;
  contacts: number;
}

/** The reminders that named this invoice, newest first (owner, admin, Finance, ops_manager). */
export async function loadInvoiceReminders(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
): Promise<InvoiceReminder[]> {
  const { data, error } = await supabase
    .from("reminder_send_invoices")
    .select("send_id, step_on, outstanding_kobo::text, created_at")
    .eq("organisation_id", organisationId)
    .eq("invoice_id", invoiceId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new PaymentsReadError("reminders", error.code);
  const rows = (data ?? []).map((raw) => reminderRow.parse(raw));
  if (rows.length === 0) return [];
  const sends = await supabase
    .from("invoice_sends")
    .select("id, status, refused_by, contact_ids")
    .eq("organisation_id", organisationId)
    .in(
      "id",
      rows.map((r) => r.send_id),
    );
  if (sends.error) throw new PaymentsReadError("reminder sends", sends.error.code);
  const byId = new Map((sends.data ?? []).map((raw) => [raw.id, sendRow.parse(raw)]));
  return rows.flatMap((r) => {
    const s = byId.get(r.send_id);
    if (!s) return [];
    return [
      {
        sendId: r.send_id,
        stepOn: r.step_on,
        outstandingKobo: BigInt(r.outstanding_kobo),
        at: r.created_at,
        status: s.status,
        refusedBy: s.refused_by,
        contacts: s.contact_ids.length,
      },
    ];
  });
}

/** "Sent 15 Dec 2026", "Waiting: daily email limit reached", for one reminder. */
export function reminderStatusText(r: Pick<InvoiceReminder, "status" | "refusedBy">): string {
  switch (r.status) {
    case "sent":
      return "Sent";
    case "pending":
      return "Sending";
    case "not_configured":
      return "Not sent: email isn't set up";
    case "failed":
      return "Didn't go: tried again tomorrow";
    case "refused_cap":
      return "Waiting: daily email limit reached, sent with tomorrow's run";
  }
}

// ---------------------------------------------------------------------------
// Summary (Lira): counts and totals only
// ---------------------------------------------------------------------------

export async function loadAgeingSummary(supabase: Client, organisationId: string, today: string) {
  const [{ ageing, balances }, clients] = await Promise.all([
    loadAgeing(supabase, organisationId, { today }),
    readAllPages((from, to) =>
      supabase
        .from("clients")
        .select("id, name")
        .eq("organisation_id", organisationId)
        .order("id")
        .range(from, to),
    ),
  ]);
  if (clients.error) throw new PaymentsReadError("clients", clients.error.code);
  const names = new Map((clients.data ?? []).map((c) => [c.id, c.name]));
  const bucket = (b: AgeingBucket) => {
    const list = ageing.invoices.filter((i) => i.bucket === b);
    return {
      label: AGEING_BUCKET_LABEL[b],
      invoices: ageing.totals[b].count,
      totalKobo: ageing.totals[b].kobo.toString(),
      // Invoice numbers and client names only (the oldest 25), for "which invoices are over 60
      // days?".
      oldest: list.slice(0, 25).map((i) => ({
        number: balances.get(i.invoiceId)?.number ?? "",
        client: names.get(i.clientId) ?? "Client",
        daysPastDue: i.daysPastDue,
        outstandingKobo: i.outstandingKobo.toString(),
      })),
    };
  };
  return {
    today,
    outstandingInvoices: ageing.outstanding.count,
    outstandingKobo: ageing.outstanding.kobo.toString(),
    overdueInvoices: ageing.overdue.count,
    overdueKobo: ageing.overdue.kobo.toString(),
    buckets: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, bucket(b)])),
    clientsOverdue: [...ageing.byClient.entries()]
      .filter(([, c]) => c.overdue.count > 0)
      .map(([id, c]) => ({
        client: names.get(id) ?? "Client",
        overdueInvoices: c.overdue.count,
        overdueKobo: c.overdue.kobo.toString(),
      }))
      .sort((a, b) => {
        const d = BigInt(b.overdueKobo) - BigInt(a.overdueKobo);
        return d > 0n ? 1 : d < 0n ? -1 : a.client.localeCompare(b.client);
      })
      .slice(0, 25),
  };
}
