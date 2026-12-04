import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  sumTurnover,
  turnoverWindow,
  type SmallBusinessDeclaration,
} from "@/lib/billing/small-business";
import { toKobo, type Kobo } from "@/lib/money";
import type { Database } from "@/types/db";

/**
 * Reads for the small-business VAT test (slice AC.2), as the signed-in member: the company's
 * latest declaration (owner, admin, Finance and the operations manager read it under RLS, as
 * invoice drafts need it for their hash) and what it invoiced in the last 12 months
 * (public.small_business_turnover, by day, summed here in kobo).
 */

type Client = SupabaseClient<Database>;

const declarationRow = z.object({
  id: z.uuid(),
  turnover_within_limit: z.boolean(),
  fixed_assets_within_limit: z.boolean(),
  no_professional_services: z.boolean(),
  declared_at: z.string().min(1).max(40),
});

export class SmallBusinessReadError extends Error {
  override name = "SmallBusinessReadError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const DECLARATION_COLUMNS =
  "id, turnover_within_limit, fixed_assets_within_limit, no_professional_services, declared_at";

/**
 * The declaration in force on `onDate`: the latest made on or before that day in the company's
 * time zone, as the posting trigger reads it (review L4). Without a date, the latest of all.
 * Null when none is recorded.
 */
export async function loadLatestDeclaration(
  supabase: Client,
  organisationId: string,
  onDate?: string,
): Promise<SmallBusinessDeclaration | null> {
  const { data, error } =
    onDate === undefined
      ? await supabase
          .from("small_business_declarations")
          .select(DECLARATION_COLUMNS)
          .eq("organisation_id", organisationId)
          .order("seq", { ascending: false })
          .limit(1)
      : await supabase
          .rpc("small_business_declaration_on", {
            p_organisation_id: organisationId,
            p_on: onDate,
          })
          .select(DECLARATION_COLUMNS)
          .limit(1);
  if (error) throw new SmallBusinessReadError(error.code, error.message);
  const raw = data?.[0];
  if (!raw) return null;
  const r = declarationRow.parse(raw);
  return {
    id: r.id,
    turnoverWithinLimit: r.turnover_within_limit,
    fixedAssetsWithinLimit: r.fixed_assets_within_limit,
    noProfessionalServices: r.no_professional_services,
    declaredAt: r.declared_at,
  };
}

const turnoverRow = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  net_kobo: z.string().regex(/^-?\d{1,20}$/),
});

/**
 * What the company invoiced in the 12 months to `today`, before VAT and net of credit notes;
 * null when the member can't read it (the warning is then left out, never guessed).
 */
export async function loadInvoicedLast12Months(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<Kobo | null> {
  const window = turnoverWindow(today);
  const { data, error } = await supabase.rpc("small_business_turnover", {
    p_organisation_id: organisationId,
    p_from: window.from,
    p_to: window.to,
  });
  if (error) return null;
  const days = (data ?? []).map((raw: unknown) => {
    const r = turnoverRow.parse(raw);
    return { day: r.day, netKobo: toKobo(r.net_kobo) };
  });
  return sumTurnover(days, window);
}
