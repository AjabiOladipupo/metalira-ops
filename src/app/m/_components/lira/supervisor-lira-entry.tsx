import { loadSupervisorLiraStatus } from "@/server/lira/supervisor/status";

import { SupervisorLira } from "./supervisor-lira";

/**
 * The supervisor's Ask Lira entry (slice L2.21): nothing unless the server says this worker
 * supervises a crew, Lira is on for the company, the deploy flag is on and a model is connected.
 */
export async function SupervisorLiraEntry({ variant }: { variant: "row" | "header" }) {
  const status = await loadSupervisorLiraStatus().catch(() => null);
  return status === "ready" ? <SupervisorLira variant={variant} /> : null;
}
