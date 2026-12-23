import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { CUSTOMER_DPA, dpaState, isDraftVersion, type DpaState } from "@/lib/legal/documents";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { legalDocumentApproved } from "./approved";

/**
 * The customer Data Processing Agreement's acceptance (slice 9.3). An owner accepts it for the
 * company at sign-up or on Settings > Company details > Data protection; the database records the version,
 * the owner and the time (public.dpa_acceptances, insert-only, one row per company and version).
 *
 * While the lawyer's approval switch (LEGAL_DOCS_APPROVED) is off, nothing is recorded: the screen
 * says "The DPA is being finalised; you'll be asked to accept it", and nothing blocks. Once it is
 * on, owners are asked once for the version in src/lib/legal/documents.ts.
 */

type Client = SupabaseClient<Database>;

/** Owners only: the agreement binds the company (the database checks the same, MLLG1). */
export const DPA_ACCEPTERS = ["owner"] as const;

export const DPA_FINALISING = "The DPA is being finalised; you'll be asked to accept it.";

export interface DpaAcceptanceView {
  version: string;
  acceptedAt: string;
  /** The signed-in user accepted it. */
  byYou: boolean;
}

export interface DpaView {
  state: DpaState;
  version: string;
  approved: boolean;
  acceptances: DpaAcceptanceView[];
}

/** The company's acceptances, newest first, as the member reads them under RLS. */
export async function loadDpaView(
  supabase: Client,
  organisationId: string,
  userId: string,
  approved: boolean = legalDocumentApproved(CUSTOMER_DPA),
): Promise<DpaView> {
  const { data, error } = await supabase
    .from("dpa_acceptances")
    .select("document_version, accepted_at, accepted_by")
    .eq("organisation_id", organisationId)
    .order("accepted_at", { ascending: false })
    .limit(20);
  const acceptances = error
    ? []
    : (data ?? []).map((row) => ({
        version: row.document_version,
        acceptedAt: row.accepted_at,
        byYou: row.accepted_by === userId,
      }));
  return {
    state: dpaState(
      approved,
      acceptances.map((a) => a.version),
    ),
    version: CUSTOMER_DPA.version,
    approved,
    acceptances,
  };
}

export const acceptDpaInput = z.object({
  version: z
    .string()
    .trim()
    .regex(/^\d{1,3}\.\d{1,3}$/, "Reload the page and try again."),
  accept: z.literal("yes", { error: "Tick the box to accept the agreement." }),
});

export interface DpaAccepted {
  id: string;
  version: string;
  already: boolean;
}

const acceptedResult = z.object({ id: z.uuid(), version: z.string(), already: z.boolean() });

/**
 * Records the company's acceptance of the DPA version on screen. Refused while the switch is off
 * (nothing reaches the database), for any version but the one the app ships, and by the database
 * for anyone but an owner, through Lira, or a version it doesn't know.
 */
export function acceptDpaSpecFor(
  approved: () => boolean = () => legalDocumentApproved(CUSTOMER_DPA),
): MutationSpec<typeof acceptDpaInput, DpaAccepted> {
  return {
    schema: acceptDpaInput,
    roles: DPA_ACCEPTERS,
    area: "settings",
    run: async ({ supabase, organisationId, data }) => {
      if (!approved() || isDraftVersion(data.version)) {
        throw new MutationError("invalid", DPA_FINALISING);
      }
      if (data.version !== CUSTOMER_DPA.version) {
        throw new MutationError(
          "invalid",
          "The agreement has changed since this page opened. Reload it and read the new version.",
        );
      }
      const { data: result, error } = await supabase.rpc("accept_customer_dpa", {
        p_organisation_id: organisationId,
        p_version: data.version,
      });
      if (error) {
        if (error.code === "MLLG0" || error.code === "MLLG1" || error.code === "MLAR1") {
          throw new MutationError("forbidden", error.message);
        }
        if (error.code === "MLLG2") throw new MutationError("invalid", error.message);
        throw new MutationError("failed", "That was not saved.", {}, { cause: error });
      }
      return acceptedResult.parse(result);
    },
  };
}

export const acceptDpaSpec = acceptDpaSpecFor();

/**
 * At sign-up (the set-password step that creates the company): records the new owner's
 * acceptance when they ticked it and the switch is on. Best effort: a failure leaves Settings to
 * ask again. Returns whether a row was recorded.
 */
export async function acceptDpaAtSignUp(
  supabase: Client,
  organisationId: string,
  ticked: boolean,
  approved: boolean = legalDocumentApproved(CUSTOMER_DPA),
): Promise<boolean> {
  if (!approved || !ticked || isDraftVersion(CUSTOMER_DPA.version)) return false;
  const { error } = await supabase.rpc("accept_customer_dpa", {
    p_organisation_id: organisationId,
    p_version: CUSTOMER_DPA.version,
  });
  if (error) {
    console.error("legal.dpa_signup_accept_failed:", error.code ?? "unknown");
    return false;
  }
  return true;
}
