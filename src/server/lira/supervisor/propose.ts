import "server-only";

import type { CardStore } from "@/server/supabase/lira-cards";
import { CAPABILITIES } from "@/server/capabilities/registry";

import { createProposeToolsWith, type ProposeTools } from "../cards";
import { supervisorCardTable } from "./cards";
import type { SupervisorToolContext } from "./tools";

/** One `propose__` tool per supervisor card (slice L2.21), over the supervisor's own table. */
export function createSupervisorProposeTools(
  ctx: SupervisorToolContext,
  store: CardStore,
): ProposeTools {
  const table = supervisorCardTable(store);
  return createProposeToolsWith(table, ctx, CAPABILITIES.filter(table.isCard));
}
