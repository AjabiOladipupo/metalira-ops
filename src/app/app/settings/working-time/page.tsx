import type { Metadata } from "next";

import { DataTable, type Column } from "@/components/data-table";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { hasAnyPack } from "@/lib/access";
import { addDays, formatDate } from "@/lib/dates";
import { describeWorkRules } from "@/lib/work-rules-text";
import { WORK_RULES_OFF, workRulesOn, type WorkRuleVersion } from "@/lib/work-rules";
import { loadHolidayPay } from "@/server/payroll/holiday-pay";
import { loadPayrollRules } from "@/server/payroll/rule-sets-data";
import { peoplePageContext } from "@/server/people/page-context";
import { workRuleVersions } from "@/server/payroll/work-rules";
import { WORK_RULE_EDITORS } from "@/server/workforce/work-rules";

import { RouteGate } from "../../_shell/slots";
import { WorkingTimeForm } from "./working-time-form";

export const metadata: Metadata = { title: "Breaks and overtime" };

/**
 * Settings > Breaks and overtime (slice 3.5): break records, weekly rest, shift limits and overtime
 * as dated versions. Owner, super admin and HR change them; admins and Finance read.
 */
async function WorkingTimeSettings() {
  const ctx = await peoplePageContext();
  const versions = await workRuleVersions(ctx.supabase, ctx.organisationId);
  const current = workRulesOn(versions, ctx.today);
  const latest = versions.at(-1) ?? null;
  const canEdit = hasAnyPack(ctx.access, WORK_RULE_EDITORS);
  // Slice 3.5: what holiday work pays today, so a lower company rate is pointed out.
  const holidayNowBps = canEdit
    ? Math.floor(
        ((await loadPayrollRules(ctx.supabase, ctx.organisationId, ctx.today)).inForce.ruleSet
          .policy.overtimeMultiplierBps *
          (await loadHolidayPay(ctx.supabase, ctx.organisationId, ctx.today)).inForceBps) /
          10_000,
      )
    : null;
  const columns: Column<WorkRuleVersion>[] = [
    { key: "from", header: "From", cell: (v) => formatDate(v.effectiveFrom) },
    { key: "rules", header: "Rules", cell: (v) => describeWorkRules(v).join(". ") },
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
        title="Breaks and overtime"
        description={
          current
            ? describeWorkRules(current).join(". ")
            : "Nothing set: no break records, no warnings, overtime after the rota shift."
        }
      />
      <p className="m-0 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
        An employment lawyer&apos;s advice (25 Dec 2026): at least 1 hour of rest in total on days
        of 6 hours or more, and 24 hours off in every 7 days (or time off within 14 days, or
        overtime pay). No law caps shift length or weekly hours. Confirm with your own adviser.
      </p>
      {canEdit ? (
        <WorkingTimeForm
          current={latest ?? WORK_RULES_OFF}
          tomorrow={addDays(ctx.today, 1)}
          holidayNowBps={holidayNowBps}
        />
      ) : (
        <p className="m-0 text-sm text-fg-muted">An owner, super admin or HR changes these.</p>
      )}
      {versions.length > 0 ? (
        <DataTable caption="Versions" columns={columns} rows={versions} getRowId={(v) => v.id} />
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/working-time">
      <WorkingTimeSettings />
    </RouteGate>
  );
}
