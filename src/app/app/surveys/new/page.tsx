import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { loadGroupChoices } from "@/server/surveys/groups";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { EMPTY_DRAFT, SurveyForm } from "../survey-form";

export const metadata: Metadata = { title: "New survey" };

async function NewSurvey() {
  const ctx = await peoplePageContext();
  const groups = await loadGroupChoices(ctx.supabase, ctx.organisationId);
  return (
    <>
      <PageHeader back={{ href: "/app/surveys", label: "Surveys" }} title="New survey" />
      <SurveyForm draft={EMPTY_DRAFT} groups={groups} />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/surveys/new">
      <div className="flex flex-col gap-4">
        <NewSurvey />
      </div>
    </RouteGate>
  );
}
