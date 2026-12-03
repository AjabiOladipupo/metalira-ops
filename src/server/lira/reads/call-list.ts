import "server-only";

import { callList, type CallList } from "@/lib/billing/call-list";
import type { LiraLink } from "@/lib/lira";
import type { ReadContext } from "@/server/capabilities/types";
import { loadAgeing } from "@/server/business/collections/ageing-data";
import { loadClientNames } from "@/server/business/collections/payments-data";
import { organisationToday } from "@/server/business/contracts-data";
import { MutationError } from "@/server/identity/mutate";

import {
  distinctLinks,
  mayRead,
  registryLookup,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";

/**
 * `collections.call_list`: the clients to chase, ordered by what they owe overdue and how late
 * (docs/LIRA.md stage 2 decision 22). From the same ageing as the Ageing screen and the
 * `ageing.summary` read, and for the same roles. Client company names, invoice numbers, counts
 * and totals only: no contact names, emails, phones or addresses reach the model. Lira never
 * contacts a client.
 */

export interface CallListResult extends CallList {
  today: string;
  links: LiraLink[];
}

export interface CallListDeps {
  lookup?: CapabilityLookup;
  today?: (c: CompositeContext) => Promise<string>;
  ageing?: typeof loadAgeing;
  names?: typeof loadClientNames;
}

export async function collectionsCallList(
  readCtx: ReadContext,
  deps: CallListDeps = {},
): Promise<CallListResult> {
  const ctx = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const ageingRead = lookup("ageing.summary");
  if (!ageingRead || !(await mayRead(ctx, ageingRead))) {
    throw new MutationError("forbidden", "Your role can't see what clients owe.");
  }
  const today = await (deps.today ?? ((c) => organisationToday(c.supabase, c.organisationId)))(
    ctx,
  );
  const [{ ageing, balances }, names] = await Promise.all([
    (deps.ageing ?? loadAgeing)(ctx.supabase, ctx.organisationId, { today }),
    (deps.names ?? loadClientNames)(ctx.supabase, ctx.organisationId),
  ]);
  const list = callList(
    ageing,
    (id) => names.get(id) ?? "Client",
    (id) => balances.get(id)?.number ?? null,
  );
  return {
    today,
    ...list,
    links: distinctLinks(list.clients.length > 0 ? [screenFor(ctx, "ageing.summary")] : []),
  };
}
