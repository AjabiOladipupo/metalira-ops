import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { OFFICE_FOLLOWS_LABEL, nextOfficeRule, officeRuleOn } from "@/lib/payroll/office-pay";
import {
  OFFICE_PAY_READERS,
  OFFICE_PAY_WRITERS,
  loadOfficePayCycles,
  loadOfficePayVersions,
} from "@/server/payroll/office-pay";

import type { ClientsPageContext } from "../../../clients/_components/context";
import { Section } from "../../../people/_components/display";
import { OfficePayForm } from "./office-pay-form";

const OPEN_LABEL = "Change how working days count";

/**
 * "How working days count" on one of the company's own premises (slice 12.7): the usual days
 * unless the owner, a super admin or HR lets the rota decide, from a pay cycle's first day. The
 * roles that read it see it; the worker app and line managers don't.
 */
export async function OfficePaySection({
  ctx,
  siteId,
  active,
}: {
  ctx: ClientsPageContext;
  siteId: string;
  active: boolean;
}) {
  if (!hasAnyPack(ctx.access, OFFICE_PAY_READERS)) return null;
  const canEdit =
    active && hasAnyPack(ctx.access, OFFICE_PAY_WRITERS) && canSeeArea(ctx.access, "payroll");
  const versions = await loadOfficePayVersions(ctx.supabase, ctx.organisationId, siteId);
  const held = officeRuleOn(versions, ctx.today);
  const now = held?.follows ?? "usual";
  const next = nextOfficeRule(versions, ctx.today);
  const cycles = canEdit
    ? await loadOfficePayCycles(ctx.supabase, ctx.organisationId, ctx.today)
    : [];
  return (
    <Section
      id="working-days"
      title="How working days count"
      description="For joiners, leavers, unpaid leave and extra days worked. A full month's salary stays the same either way."
    >
      <p className="m-0 text-sm" data-testid="office-pay-state">
        <span className="font-semibold">{OFFICE_FOLLOWS_LABEL[now]}</span>
        {held ? ` since ${formatDate(held.effectiveFrom)}. ` : ". "}
        {now === "rota"
          ? "A day with a shift is a working day, a day without one is an off day. Plan the rota for the whole pay cycle."
          : "The rota plans who works here and doesn't change pay."}
        {next
          ? ` From ${formatDate(next.effectiveFrom)}: ${OFFICE_FOLLOWS_LABEL[next.follows].toLowerCase()}.`
          : null}
      </p>
      {canEdit ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">{OPEN_LABEL}</summary>
          <div className="mt-3">
            <OfficePayForm
              key={versions[0]?.id ?? "none"}
              siteId={siteId}
              initial={next?.follows ?? now}
              cycles={cycles.map((c) => ({
                value: c.start,
                label: formatLeaveRange(c.start, c.end),
              }))}
            />
          </div>
        </details>
      ) : null}
      {versions.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Changes so far</summary>
          <ul className="mt-2 mb-0 flex list-none flex-col gap-1 p-0">
            {versions.map((v) => (
              <li key={v.id}>
                {OFFICE_FOLLOWS_LABEL[v.follows]} from {formatDate(v.effectiveFrom)}.{" "}
                <span className="text-fg-muted">
                  Set {formatDateTime(v.createdAt)}
                  {v.byName ? ` by ${v.byName}` : ""}.
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}
