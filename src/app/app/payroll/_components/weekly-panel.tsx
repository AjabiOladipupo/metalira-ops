import { hasAnyPack } from "@/lib/access";
import { addDays } from "@/lib/dates";
import type { PeoplePageContext } from "@/server/people/page-context";
import { readAllById } from "@/server/supabase/read-all";

import { loadWeeklyAttention } from "@/server/payroll/weekly-attention";

import { WeeklyWarnings } from "./weekly-warnings";
import { WeeklyPersonForm, WeeklyRunForm, WeeklySwitchForm } from "./weekly-forms";

/**
 * Slice 3.9: weekly pay on the payroll page, for those who prepare payroll. Until the owner switches
 * it on, only the owner or a super admin sees it, closed.
 */
export async function WeeklyPanel({
  ctx,
  workers,
  cycles,
}: {
  ctx: PeoplePageContext;
  workers: readonly { id: string; name: string }[];
  cycles: readonly { value: string; label: string }[];
}) {
  const owner = hasAnyPack(ctx.access, ["owner", "super_admin"]);
  const { data: company, error } = await ctx.supabase
    .from("organisations")
    .select("weekly_pay_enabled")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  // A failed read only hides the panel.
  if (error || !company) return null;
  const enabled = company.weekly_pay_enabled;
  if (!enabled && !owner) return null;

  const paidWeekly: string[] = [];
  if (enabled) {
    const { data } = await readAllById(() =>
      ctx.supabase
        .from("worker_pay_exclusions")
        .select("id, worker_id, weekly, version")
        .eq("organisation_id", ctx.organisationId),
    );
    const latest = new Map<string, { version: number; weekly: boolean }>();
    for (const e of data ?? []) {
      if (e.version > (latest.get(e.worker_id)?.version ?? 0)) latest.set(e.worker_id, e);
    }
    for (const w of workers) if (latest.get(w.id)?.weekly) paidWeekly.push(w.name);
  }
  const attention = enabled ? await loadWeeklyAttention(ctx.supabase, ctx.organisationId) : null;
  // Last week: Monday to Sunday.
  const back = (new Date(`${ctx.today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(ctx.today, -back - 7);

  return (
    <details data-testid="weekly-pay" className="rounded-xl border border-line p-5">
      <summary className="cursor-pointer list-none type-h3 marker:hidden">
        Weekly pay
        <span className="mt-1 block font-sans text-sm font-normal text-fg-muted">
          For people paid by the day or the hour. A week runs Monday to Sunday, and a different
          person approves it.
        </span>
      </summary>
      <div className="mt-4 flex flex-col gap-6">
        {enabled ? (
          <>
            <p className="m-0 text-sm">
              {paidWeekly.length === 0
                ? "Nobody is paid by the week yet."
                : `Paid by the week: ${paidWeekly.join(", ")}.`}
            </p>
            <WeeklyWarnings attention={attention} show={["unpaid", "leavers", "claims"]} />
            {paidWeekly.length > 0 ? <WeeklyRunForm monday={monday} payDate={ctx.today} /> : null}
            {workers.length > 0 ? <WeeklyPersonForm workers={workers} cycles={cycles} /> : null}
            <p className="m-0 max-w-prose text-sm text-fg-muted">
              The monthly run leaves weekly people out and lists them by name. Expense claims, loans
              and recurring items are not paid on a weekly run. Someone already paid by the month
              this year moves over from 1 January. Confirm the weekly PAYE, pension and NHF with
              your adviser.
            </p>
          </>
        ) : null}
        {owner ? <WeeklySwitchForm enabled={enabled} /> : null}
      </div>
    </details>
  );
}
