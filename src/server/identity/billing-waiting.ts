import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { NOTHING_UNPRICED, WAITING_ITEMS, type BillingWaiting } from "@/lib/billing-waiting";
import { NO_RATE } from "@/lib/billing/invoice-readiness";
import { lagosToday } from "@/lib/dates";
import { UNBILLED_READERS, loadUnbilledInputsAndQueue } from "@/server/business/invoicing/unbilled";
import type { Database } from "@/types/db";

const summarySchema = z.object({
  items: z.array(
    z.object({
      item: z.enum(WAITING_ITEMS),
      count: z.number().int().nonnegative(),
      kobo: z
        .string()
        .regex(/^\d{1,18}$/)
        .nullable(),
    }),
  ),
  digest: z.string().regex(/^[0-9a-f]{32}$/),
});

/**
 * What waits in Clients and billing (slice 12.0, money review M1), as the signed-in person may see
 * it. The database counts everything; the naira of approved work, the estimate for days waiting for
 * approval and what has no rate yet are the billing engine's own, the figures on Ready to bill, for
 * roles that read that page.
 */
export async function loadBillingWaiting(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  access: Access,
): Promise<BillingWaiting> {
  const { data, error } = await supabase.rpc("billing_waiting", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read what is waiting to be billed (${error.code})`);
  const summary = summarySchema.parse(data);
  const items = new Set(summary.items.map((i) => i.item));
  const work = items.has("work") || items.has("periods");
  const pending = items.has("pending_days");
  if (
    !(work || pending) ||
    !hasAnyPack(access, UNBILLED_READERS) ||
    !canSeeArea(access, "unbilled")
  ) {
    return { ...summary, workKobo: null, pendingKobo: null, unpriced: NOTHING_UNPRICED };
  }
  const { queue } = await loadUnbilledInputsAndQueue(supabase, organisationId, {
    upTo: lagosToday(),
    billToToday: true,
    workOnly: true,
  });
  const contracts = queue.clients.flatMap((c) => c.contracts);
  const workNoRate = contracts
    .flatMap((c) => c.heldOut)
    .filter((h) => NO_RATE.includes(h.reason))
    .reduce((sum, h) => sum + h.count, 0);
  return {
    ...summary,
    workKobo: work ? queue.subtotalKobo.toString() : null,
    pendingKobo: pending ? queue.pending.estimateKobo.toString() : null,
    unpriced: {
      workNoRate,
      workHeld: queue.heldOutCount - workNoRate,
      periodsNoRate: contracts.filter((c) => c.rateGaps.length > 0).length,
      pendingNoRate: queue.pending.unpricedDays,
    },
  };
}
