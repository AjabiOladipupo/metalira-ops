import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { billingOff, hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { PROJECT_RUNNERS } from "@/lib/projects";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadProjectChoices, loadProjectPeople } from "@/server/projects/projects";

import { RouteGate } from "../../_shell/slots";
import { NewProjectForm } from "../_components/new-project-form";

export const metadata: Metadata = { title: "New project" };

/**
 * "New project" (slice PJ.S): a name, the client (or internal) and optional dates. The manager is
 * the person adding it; the client's only live contract is picked for them; type, site and the
 * rest are under "More options" or set later in Edit.
 */
async function NewProject() {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  if (!hasAnyPack(access, PROJECT_RUNNERS)) redirect("/app/projects");
  const billing = !billingOff(access);
  const supabase = await createServerSupabase();
  const [choices, people] = await Promise.all([
    loadProjectChoices(supabase, organisationId),
    loadProjectPeople(supabase, organisationId),
  ]);
  return (
    <>
      <PageHeader
        back={{ href: "/app/projects", label: "Projects" }}
        title="New project"
        description={
          billing
            ? "A name and who it's for. Add tasks and stages next."
            : "A name to start with. Add tasks next."
        }
      />
      <div className="max-w-2xl">
        <NewProjectForm
          billing={billing}
          clients={choices.clients}
          contracts={choices.contracts}
          sites={choices.sites}
          people={people
            .filter((p) => p.runsProjects)
            .map((p) => ({ value: p.membershipId, label: p.name }))}
        />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/projects">
      <NewProject />
    </RouteGate>
  );
}
