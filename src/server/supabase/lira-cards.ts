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
    // Slice AP.4 (review L7): Lira paused for the company by Metalira support.
    case "MLFK1":
      return "off";
    case "42501":
      return "forbidden";
    default:
      return "failed";
  }
}

/**
 * The store for one audience (slice L2.21): a manager's cards through lira_card_issue and
 * lira_card_take, a crew supervisor's through lira_supervisor_card_issue and
 * lira_supervisor_card_take, a worker's own through lira_worker_card_issue and
 * lira_worker_card_take (slice 9.7). Each take refuses the other audience's card (MLLC1); finishing is
 * the same for both.
 */
function storeFor(audience: "manager" | "supervisor" | "worker"): CardStore {
  return {
    async issue(card) {
      const args = {
        p_organisation_id: card.organisationId,
        p_user_id: card.userId,
        p_capability: card.capability,
        p_input: card.input as Json,
        p_input_sha256: card.inputSha256,
        p_token_sha256: card.tokenSha256,
      };
      const { data, error } =
        audience === "worker"
          ? await createAdminSupabase().rpc("lira_worker_card_issue", args)
          : audience === "supervisor"
            ? await createAdminSupabase().rpc("lira_supervisor_card_issue", args)
            : await createAdminSupabase().rpc("lira_card_issue", args);
      if (error || typeof data !== "string") return { ok: false, reason: reasonFor(error?.code) };
      return { ok: true, id: data };
    },
    take: (claim) => take(audience, claim),
    finish,
  };
}

async function take(
  audience: "manager" | "supervisor" | "worker",
  claim: Parameters<CardStore["take"]>[0],
): ReturnType<CardStore["take"]> {
  const args = {
    p_card_id: claim.cardId,
    p_organisation_id: claim.organisationId,
    p_user_id: claim.userId,
    p_token_sha256: claim.tokenSha256,
    p_arm_sha256: claim.armSha256,
  };
  const { data, error } =
    audience === "worker"
      ? await createAdminSupabase().rpc("lira_worker_card_take", args)
      : audience === "supervisor"
        ? await createAdminSupabase().rpc("lira_supervisor_card_take", args)
        : await createAdminSupabase().rpc("lira_card_take", args);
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
}

async function finish(cardId: string, outcome: "done" | "refused" | "failed"): Promise<void> {
  const { error } = await createAdminSupabase().rpc("lira_card_finish", {
    p_card_id: cardId,
    p_outcome: outcome,
  });
  // Codes only. An unfinished card disarms itself within 5 minutes anyway.
  if (error) console.error(`lira.card_finish_failed: ${error.code ?? "unknown"}`);
}

/** A manager's cards (slice L2.2). */
export const liraCardStore: CardStore = storeFor("manager");

/** A crew supervisor's cards in the worker app (slice L2.21). */
export const supervisorCardStore: CardStore = storeFor("supervisor");

/** A worker's own cards in the worker app (slice 9.7): asking for leave, saying a day is wrong. */
export const workerCardStore: CardStore = storeFor("worker");
