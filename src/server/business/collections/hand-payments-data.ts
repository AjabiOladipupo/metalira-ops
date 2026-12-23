import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { LookWhy } from "@/lib/billing/hand-payments";
import type { Database } from "@/types/db";

import { loadPayments, PaymentsReadError, type PaymentView } from "./payments-data";

/**
 * Slice 13.8: what Money in shows about payments entered by hand, read as the owner or Finance under
 * RLS. `look`: the entries that want a look and why, by the database's one rule
 * (hand_payments_to_look_at), which Home and the morning email count too.
 */

type Client = SupabaseClient<Database>;

export interface HandEntries {
  open: PaymentView[];
  reversed: PaymentView[];
  look: Map<string, LookWhy>;
  /** "payment:line" pairs a person said are different payments. */
  apart: Set<string>;
}

/** The reversed entries shown, newest first. */
export const REVERSED_SHOWN = 50;

export async function loadHandEntries(
  supabase: Client,
  organisationId: string,
): Promise<HandEntries> {
  const [open, reversed, look] = await Promise.all([
    loadPayments(supabase, organisationId, { kind: "open" }),
    loadPayments(supabase, organisationId, { kind: "reversed", limit: REVERSED_SHOWN }),
    supabase.rpc("hand_payments_to_look_at", { p_organisation_id: organisationId }),
  ]);
  if (look.error) throw new PaymentsReadError("payments entered by hand", look.error.code);
  const apart = new Set<string>();
  const ids = open.map((p) => p.id);
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase
      .from("hand_payment_events")
      .select("payment_id, statement_line_id, kind")
      .eq("organisation_id", organisationId)
      .in("payment_id", ids.slice(i, i + 100))
      .in("kind", ["different", "linked"])
      .order("created_at");
    if (error) throw new PaymentsReadError("payments entered by hand", error.code);
    // The last word on a pair counts (private.hand_apart).
    for (const e of data) {
      const pair = `${e.payment_id}:${e.statement_line_id}`;
      if (e.kind === "different") apart.add(pair);
      else apart.delete(pair);
    }
  }
  return {
    open,
    reversed,
    look: new Map(look.data.map((l) => [l.payment_id, l.why as LookWhy])),
    apart,
  };
}
