import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { LETTERS_PAGE_SIZE } from "@/lib/letters";
import {
  offerFactsSchema,
  offersListSchema,
  type OfferFacts,
  type OfferList,
  type OffersList,
} from "@/lib/offers";
import type { Database } from "@/types/db";

/** Reads for job offers (slice 2.2b), with the person's own client. None gives an offer's text, a link or pay. */
type Client = SupabaseClient<Database>;

export async function loadOffers(
  supabase: Client,
  organisationId: string,
  list: OfferList,
  page: number,
): Promise<OffersList> {
  const { data, error } = await supabase.rpc("offers_list", {
    p_organisation_id: organisationId,
    p_list: list,
    p_limit: LETTERS_PAGE_SIZE,
    p_offset: (page - 1) * LETTERS_PAGE_SIZE,
  });
  if (error) throw new Error(`Could not read the offers (${error.code})`);
  return offersListSchema.parse(data);
}

/** One offer's page, or null when it isn't there for this person. */
export async function loadOfferFacts(
  supabase: Client,
  organisationId: string,
  offerId: string,
): Promise<OfferFacts | null> {
  const { data, error } = await supabase.rpc("offer_facts", {
    p_organisation_id: organisationId,
    p_offer_id: offerId,
  });
  if (error?.code === "MLJF2") return null;
  if (error) throw new Error(`Could not read the offer (${error.code})`);
  return offerFactsSchema.parse(data);
}

const countsSchema = z.object({
  todo: z.number(),
  stuck: z.number(),
  answered: z.number(),
  no_answer: z.number(),
});

/** For Home: accepted and nobody joined on it yet; and waiting for a new link or to be withdrawn. */
export async function loadOfferCounts(
  supabase: Client,
  organisationId: string,
): Promise<{ todo: number; stuck: number }> {
  const { data, error } = await supabase.rpc("offer_counts", { p_organisation_id: organisationId });
  if (error) throw new Error(`Could not count offers (${error.code})`);
  const { todo, stuck } = countsSchema.parse(data);
  return { todo, stuck };
}
