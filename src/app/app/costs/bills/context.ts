import "server-only";

import { notFound } from "next/navigation";

import { peoplePageContext } from "@/server/people/page-context";
import { loadBuyingOn } from "@/server/revenue/buying";

/** The bills screens exist only while buying is on. */
export async function billsContext() {
  const context = await peoplePageContext();
  if (!(await loadBuyingOn(context.supabase, context.organisationId))) notFound();
  return context;
}
