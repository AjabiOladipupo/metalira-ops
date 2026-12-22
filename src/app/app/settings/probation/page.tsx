import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";

import { DataTable, type Column } from "@/components/data-table";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { PROBATION_ADVISER_NOTE, probationPreset } from "@/lib/probation";
import { peoplePageContext } from "@/server/people/page-context";
import {
  PROBATION_DECIDERS,
  loadProbationPolicies,
  policyOn,
  type PolicyVersion,
} from "@/server/people/probation";

import { RouteGate } from "../../_shell/slots";
import { ProbationPolicyForm } from "./probation-form";

export const metadata: Metadata = { title: "Probation" };

/**
 * Settings > Probation (slice L2.18; docs/RULES_NIGERIA.md "Probation presets"): the company's
 * probation preset as dated versions. The owner kept preset A (3 months, no extension); the
 * employment lawyer confirmed it on 4 Dec 2026. Owner and HR change it; admins read.
 */
async function ProbationSettings() {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  const versions = await loadProbationPolicies(ctx.supabase, ctx.organisationId);
  const current = policyOn(versions, ctx.today);
  const canEdit = hasAnyPack(ctx.access, PROBATION_DECIDERS);
  const columns: Column<PolicyVersion>[] = [
    { key: "from", header: "From", cell: (v) => formatDate(v.effectiveFrom) },
    {
      key: "to",
      header: "To",
      cell: (v) => (v.effectiveTo ? formatDate(v.effectiveTo) : "Open"),
    },
    { key: "preset", header: "Preset", cell: (v) => probationPreset(v.preset)?.label ?? v.preset },
    {
      key: "state",
      header: "Status",
      cell: (v) =>
        v.id === current?.id ? (
          <Status tone="done">In force</Status>
        ) : v.effectiveFrom > ctx.today ? (
          <Status tone="pending">Scheduled</Status>
        ) : (
          <Status tone="partial">Ended</Status>
        ),
    },
  ];
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Probation"
        description={
          current?.preset === "three_months"
            ? say(
                "3 months from the start date, no extension, for new permanent and contract {employees}.",
              )
            : say("No probation for new {employees}.")
        }
      />
      <p
        className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
        data-testid="probation-adviser-note"
      >
        {PROBATION_ADVISER_NOTE} No Nigerian law sets a probation length, and courts have held that
        a probation can&apos;t be extended beyond what the contract says, so no extension is
        offered. HR is reminded 14 days before each probation ends, with the date the written
        statement of terms is due (Labour Act s.7).
      </p>
      {canEdit ? (
        <ProbationPolicyForm current={current?.preset ?? "none"} today={ctx.today} />
      ) : null}
      <p className="m-0 text-sm text-fg-muted">
        {say(
          "A change applies to people added from its date. Probations already started keep their dates. Casual and daily {workers} have no probation.",
        )}
      </p>
      {versions.length > 0 ? (
        <DataTable
          caption="Preset versions"
          columns={columns}
          rows={versions}
          getRowId={(v) => v.id}
        />
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/probation">
      <ProbationSettings />
    </RouteGate>
  );
}
