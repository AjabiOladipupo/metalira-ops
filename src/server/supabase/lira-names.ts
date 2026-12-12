import "server-only";

import { createAdminSupabase } from "./admin";

/**
 * Worker Lira's name lookup (slice 9.6, owner decision 4): the one door to
 * public.worker_lira_names_in, which gives the worker's own name and their line manager's, and finds
 * the company's people whose first or last name is a word of the given texts, so the server can replace those names with codes before the AI service sees
 * them. Secret key only: a worker's own session could otherwise use it to test whether a name works
 * at the company. It reads names and nothing else, writes nothing and hands out no client. The texts
 * and the names are never logged.
 */
export async function namesInTexts(
  organisationId: string,
  workerId: string,
  texts: readonly string[],
): Promise<{ name: string; kind: "self" | "supervisor" | "worker" | "manager" }[]> {
  const { data, error } = await createAdminSupabase().rpc("worker_lira_names_in", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
    p_texts: texts.slice(-10).map((t) => t.slice(0, 2000)),
  });
  if (error) throw new Error(`Could not read the names to replace (${error.code ?? "unknown"})`);
  return (data ?? [])
    .filter((r) => typeof r.name === "string" && r.name.trim() !== "")
    .map((r) => ({
      name: r.name,
      kind:
        r.kind === "self" || r.kind === "supervisor" || r.kind === "manager" ? r.kind : "worker",
    }));
}
