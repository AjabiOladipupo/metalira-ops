import "server-only";

import type { Json } from "@/types/db";

import { createAdminSupabase } from "./admin";

/**
 * Lira's card store (slice L2.2, docs/LIRA.md "How a card works"): the one door between Lira and
 * the secret key, and it opens onto three functions only. Cards are issued, taken (the Confirm
 * click) and finished by the app server, never by a signed-in user, so nobody can make their own
 * card or label their own Data API calls `lira` (supabase/migrations/20261202120000_lira_cards.sql).
 *
 * It never reads or writes any other table and never hands out a client: every change a card
 * makes still runs as the person, through `mutate()`, under their own row-level security.
 * Card inputs are never logged.
 */

export type CardRefusal = "not_found" | "expired" | "used" | "off" | "forbidden" | "failed";

export interface CardStore {
  issue(card: {
    organisationId: string;
    userId: string;
    capability: string;
    input: Record<string, unknown>;
    inputSha256: string;
    tokenSha256: string;
  }): Promise<{ ok: true; id: string } | { ok: false; reason: CardRefusal }>;
  take(claim: {
    cardId: string;
    organisationId: string;
    userId: string;
    tokenSha256: string;
    armSha256: string;
  }): Promise<
    | { ok: true; capability: string; input: unknown; inputSha256: string }
    | { ok: false; reason: CardRefusal }
  >;
  finish(cardId: string, outcome: "done" | "refused" | "failed"): Promise<void>;
}

function reasonFor(code: string | undefined): CardRefusal {
  switch (code) {
    case "MLLC1":
      return "not_found";
    case "MLLC2":
      return "expired";
    case "MLLC3":
      return "used";
    case "MLLC4":
      return "off";
    case "42501":
      return "forbidden";
    default:
      return "failed";
  }
}

export const liraCardStore: CardStore = {
  async issue(card) {
    const { data, error } = await createAdminSupabase().rpc("lira_card_issue", {
      p_organisation_id: card.organisationId,
      p_user_id: card.userId,
      p_capability: card.capability,
      p_input: card.input as Json,
      p_input_sha256: card.inputSha256,
      p_token_sha256: card.tokenSha256,
    });
    if (error || typeof data !== "string") return { ok: false, reason: reasonFor(error?.code) };
    return { ok: true, id: data };
  },

  async take(claim) {
    const { data, error } = await createAdminSupabase().rpc("lira_card_take", {
      p_card_id: claim.cardId,
      p_organisation_id: claim.organisationId,
      p_user_id: claim.userId,
      p_token_sha256: claim.tokenSha256,
      p_arm_sha256: claim.armSha256,
    });
    if (error) return { ok: false, reason: reasonFor(error.code) };
    const row = data as { capability?: unknown; input?: unknown; input_sha256?: unknown } | null;
    if (!row || typeof row.capability !== "string" || typeof row.input_sha256 !== "string") {
      return { ok: false, reason: "failed" };
    }
    return {
      ok: true,
      capability: row.capability,
      input: row.input,
      inputSha256: row.input_sha256,
    };
  },

  async finish(cardId, outcome) {
    const { error } = await createAdminSupabase().rpc("lira_card_finish", {
      p_card_id: cardId,
      p_outcome: outcome,
    });
    // Codes only. An unfinished card disarms itself within 5 minutes anyway.
    if (error) console.error(`lira.card_finish_failed: ${error.code ?? "unknown"}`);
  },
};
