import "server-only";

import type { CardStore } from "@/server/supabase/lira-cards";

import type { CardConfig, CardTable } from "../cards";
import { isSupervisorCardCapability } from "./tools";

/**
 * A crew supervisor's cards (slice L2.21): the same card path as a manager's (../cards.ts
 * `proposeWith` and `confirmWith`) over this table, with the supervisor's own store, so a
 * supervisor's card is never taken as a manager's and the reverse (MLLC1). Each card runs the
 * worker app's own spec as the supervisor, under their own row-level security; the database
 * narrows every change to their own crew. Filled in by S.2.
 */
export const SUPERVISOR_CARDS: Readonly<Record<string, CardConfig<"worker">>> = {};

export function supervisorCardTable(store: CardStore): CardTable<"worker"> {
  return {
    cards: SUPERVISOR_CARDS,
    isCard: (c) =>
      isSupervisorCardCapability(c) &&
      Object.hasOwn(SUPERVISOR_CARDS, c.name) &&
      c.input === SUPERVISOR_CARDS[c.name]!.spec.schema,
    // A worker-audience capability lists no manager roles: the supervisor's own login decides,
    // and the database checks the crew.
    roleAllowed: (_c, role) => role === "worker",
    store,
  };
}
