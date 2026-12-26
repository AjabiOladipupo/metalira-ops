import "server-only";

import { notFound } from "next/navigation";

import { peoplePageContext } from "@/server/people/page-context";
import { loadPurchaseState } from "@/server/business/purchases";

/** The bills screens exist only while buying is on. */
export async function billsContext() {
  const context = await peoplePageContext();
  const buying = await loadPurchaseState(context.supabase, context.organisationId);
  if (!buying?.enabled) notFound();
  return context;
}
