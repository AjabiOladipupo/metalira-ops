import type { Metadata } from "next";

import { DataTable, type Column } from "@/components/data-table";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import {
  DEFAULT_PROBATION_NOTICE_DAYS,
  NOTICE_BANDS,
  OFFBOARDING_ADVISER_NOTE,
  OFFBOARDING_PRESET,
  daysText,
  type NoticeBand,
} from "@/lib/offboarding/presets";
import {
  loadOffboardingPolicies,
  offboardingPolicyOn,
  type OffboardingPolicy,
} from "@/server/people/offboarding";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { OffboardingPolicyForm } from "./leavers-form";

export const metadata: Metadata = { title: "Leavers" };

/** Who changes the notice during probation: the database's own writers (owner and HR). */
const POLICY_EDITORS = ["owner", "super_admin", "hr"] as const;

/**
 * Settings > Leavers (slice L2.14; docs/RULES_NIGERIA.md "Leavers and offboarding presets"):
 * offboarding preset A's notice bands, and the company's notice during probation as dated
 * versions. The owner kept preset A; the employment lawyer confirmed its bands on 4 Dec 2026.
 * Owner and HR change the probation notice; admins and Finance read.
 */
async function LeaversSettings() {
  const ctx = await peoplePageContext();
  const versions = await loadOffboardingPolicies(ctx.supabase, ctx.organisationId);
  const current = offboardingPolicyOn(versions, ctx.today);
  const days = current?.probationNoticeDays ?? DEFAULT_PROBATION_NOTICE_DAYS;
  const canEdit = hasAnyPack(ctx.access, POLICY_EDITORS);
  const bands: Column<NoticeBand>[] = [
    { key: "service", header: "Length of service", cell: (b) => b.service },
    { key: "notice", header: "Notice", cell: (b) => b.notice },
    {
      key: "days",
      header: "Pre-filled",
      cell: (b) =>
        b.fromMonths === 0 ? `${daysText(days)} (notice during probation)` : daysText(b.days),
    },
  ];
  const columns: Column<OffboardingPolicy>[] = [
    { key: "from", header: "From", cell: (v) => formatDate(v.effectiveFrom) },
    { key: "to", header: "To", cell: (v) => (v.effectiveTo ? formatDate(v.effectiveTo) : "Open") },
    { key: "days", header: "During probation", cell: (v) => daysText(v.probationNoticeDays) },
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
        title="Leavers"
        description={`Preset ${OFFBOARDING_PRESET.letter}, ${OFFBOARDING_PRESET.label}: notice from length of service, ${daysText(days)} during probation.`}
      />
      <p
        className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm"
        data-testid="offboarding-adviser-note"
      >
        {OFFBOARDING_ADVISER_NOTE} Final pay is due by the end of notice, or at once when notice is
        paid in lieu. Nothing is taken off final pay for property or loss without a recorded written
        agreement.
      </p>
      <DataTable
        caption="Notice by length of service"
        columns={bands}
        rows={[...NOTICE_BANDS]}
        getRowId={(b) => String(b.fromMonths)}
      />
      {canEdit ? <OffboardingPolicyForm current={days} today={ctx.today} /> : null}
      <p className="m-0 text-sm text-fg-muted">
        A change applies to notice given from its date. Endings already recorded keep their notice.
        A week is 5 working days and a month 20.
      </p>
      {versions.length > 0 ? (
        <DataTable
          caption="Probation notice versions"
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
    <RouteGate href="/app/settings/leavers">
      <LeaversSettings />
    </RouteGate>
  );
}
