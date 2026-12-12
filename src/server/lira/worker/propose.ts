import "server-only";

import { CAPABILITIES } from "@/server/capabilities/registry";
import type { Capability } from "@/server/capabilities/types";
import type { CardStore } from "@/server/supabase/lira-cards";

import {
  createProposeToolsWith,
  proposeWith,
  type ProposeOutcome,
  type ProposeTools,
} from "../cards";
import { workerCardTable } from "./cards";
import type { WorkerToolContext } from "./tools";

/**
 * One `propose__` tool per worker card (slice 9.7), over the worker's own table. `propose` is the
 * seam the eval replay replaces (recorded preview and pin).
 */
export function createWorkerProposeTools(
  ctx: WorkerToolContext,
  store: CardStore,
  propose?: (capability: Capability, input: unknown) => Promise<ProposeOutcome>,
): ProposeTools {
  const table = workerCardTable(store);
  return createProposeToolsWith(
    table,
    ctx,
    CAPABILITIES.filter(table.isCard),
    propose ?? ((c, input) => proposeWith(table, ctx, c, input)),
  );
}
