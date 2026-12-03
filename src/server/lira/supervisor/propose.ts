import "server-only";

import type { CardStore } from "@/server/supabase/lira-cards";
import { CAPABILITIES } from "@/server/capabilities/registry";
import type { Capability } from "@/server/capabilities/types";

import {
  createProposeToolsWith,
  proposeWith,
  type ProposeOutcome,
  type ProposeTools,
} from "../cards";
import { supervisorCardTable } from "./cards";
import type { SupervisorToolContext } from "./tools";

/**
 * One `propose__` tool per supervisor card (slice L2.21), over the supervisor's own table.
 * `propose` is the seam the eval replay replaces (recorded preview and pin).
 */
export function createSupervisorProposeTools(
  ctx: SupervisorToolContext,
  store: CardStore,
  propose?: (capability: Capability, input: unknown) => Promise<ProposeOutcome>,
): ProposeTools {
  const table = supervisorCardTable(store);
  return createProposeToolsWith(
    table,
    ctx,
    CAPABILITIES.filter(table.isCard),
    propose ?? ((c, input) => proposeWith(table, ctx, c, input)),
  );
}
