import "server-only";

import { supervisorLiraStatus } from "@/lib/lira";
import { createServerSupabase } from "@/lib/supabase/server";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";

import { liraConnected, liraSupervisorsOn } from "../config";
import { liraTestModelActive } from "../test-model";

/**
 * Whether a worker screen shows the supervisor's Ask Lira entry (slice L2.21): a worker login
 * that supervises at least one person, with Lira on for the company, the deploy flag on and a
 * model connected. For rendering only: the actions check everything again, and the database
 * decides who is a supervisor.
 */
export async function loadSupervisorLiraStatus(): Promise<"ready" | null> {
  if (!liraSupervisorsOn()) return null;
  const lookup = await lookupWorkerPageSession();
  if (lookup.type !== "worker") return null;
  const supabase = await createServerSupabase({ channel: "worker_app" });
  const organisationId = lookup.session.organisationId;
  const [size, company, testModel] = await Promise.all([
    supabase.rpc("crew_team_size", { p_organisation_id: organisationId }),
    supabase.from("organisations").select("lira_enabled").eq("id", organisationId).maybeSingle(),
    liraTestModelActive(),
  ]);
  return supervisorLiraStatus({
    crewSize: typeof size.data === "number" ? size.data : 0,
    liraEnabled: company.data?.lira_enabled === true,
    flagOn: true,
    connected: liraConnected() || testModel,
  });
}
