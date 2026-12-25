import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { COST_SPLIT_WRITERS, loadWorkerCostSplit } from "@/server/revenue/cost-splits";
import type { PeoplePageContext } from "@/server/people/page-context";

import { CostGrantForm, CostSplitForm } from "./cost-split-forms";
import { Section } from "./display";

/**
 * The person page's "Cost split" section (slice 3.11): how reports share this person's labour cost
 * across grants, projects, sites or overhead. It never changes their pay.
 */
export async function CostSplitSection({
  ctx,
  workerId,
}: {
  ctx: PeoplePageContext;
  workerId: string;
}) {
  if (!canSeeArea(ctx.access, "payroll") || !hasAnyPack(ctx.access, COST_SPLIT_WRITERS)) {
    return null;
  }
  const view = await loadWorkerCostSplit(ctx.supabase, ctx.organisationId, workerId, ctx.today, {
    projects: canSeeArea(ctx.access, "projects"),
    sites: true,
  });
  return (
    <Section
      id="cost-split"
      title="Cost split"
      description="For funders and budgets: share this person's labour cost across grants, projects or sites in reports. Their pay does not change."
    >
      <p className="m-0 text-sm" data-testid="cost-split-state">
        {view.current ? `This month: ${view.current}.` : "No split: their cost follows their days."}
      </p>
      {view.history.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {view.history.map((v) => (
            <li key={v.version}>
              From {formatDate(v.effectiveFrom)}: {v.text} ({v.reason})
            </li>
          ))}
        </ul>
      ) : null}
      <CostSplitForm
        workerId={workerId}
        targets={view.targets}
        thisMonth={ctx.today.slice(0, 7)}
        hasSplit={view.history.length > 0}
      />
      <CostGrantForm />
    </Section>
  );
}
