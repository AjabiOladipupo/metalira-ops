import Link from "next/link";

import { StatusDot } from "@/components/status";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDayCount } from "@/lib/leave/days";
import { formatLeaveSpan, isLeaveStatus, STATUS_LABELS, statusTone } from "@/lib/leave/requests";
import { loadBalances } from "@/server/people/leave-data";
import { loadLeaveSetup } from "@/server/people/leave-setup-data";
import type { PeoplePageContext } from "@/server/people/page-context";
import { HR_FILE_READERS } from "@/server/people/queries";

import { Section } from "./display";

/**
 * Whether this viewer reads the person's leave: an HR file reader whose role shows Leave, or whose
 * own team they are in. The database decides the rows again (RLS on leave_requests).
 */
export async function leaveReadable(ctx: PeoplePageContext, workerId: string): Promise<boolean> {
  if (!hasAnyPack(ctx.access, HR_FILE_READERS)) return false;
  if (canSeeArea(ctx.access, "leave")) return true;
  const team = await ctx.supabase.rpc("my_reportees", { p_organisation_id: ctx.organisationId });
  return team.data?.some((r) => r.id === workerId) ?? false;
}

/**
 * The person page's Leave section (slice 4.4; its own section since 13.5): this year's balance by
 * type and the worker's requests, newest first. Read as the viewer: owner, admin and hr see
 * everyone, a line manager their reportees (RLS on leave_requests and public.leave_balances); shown
 * only when `leaveReadable`.
 */
export async function PersonLeave({ ctx, workerId }: { ctx: PeoplePageContext; workerId: string }) {
  const { supabase, organisationId, today } = ctx;
  const leaveShown = canSeeArea(ctx.access, "leave");
  const year = Number(today.slice(0, 4));
  const [setup, balances, requests] = await Promise.all([
    loadLeaveSetup(supabase, organisationId),
    loadBalances(supabase, organisationId, year, [workerId]).catch(() => []),
    supabase
      .from("leave_requests")
      .select("id, start_date, end_date, days, half, status, leave_types ( name, counting )")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("start_date", { ascending: false })
      .limit(20),
  ]);
  const rows = requests.data ?? [];
  const types = setup.types.filter((t) => t.status === "active");
  return (
    <Section id="leave" title={`Leave ${year}`}>
      <div data-testid="hr-file-leave" className="flex flex-col gap-3 text-sm">
        {balances.length > 0 ? (
          <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-2">
            {types.map((t) => {
              const b = balances.find((row) => row.leaveTypeId === t.id);
              if (!b) return null;
              return (
                <div key={t.id} className="flex flex-col gap-0.5 rounded-lg bg-surface px-3 py-2">
                  <dt className="text-xs text-fg-muted">{t.name}</dt>
                  <dd className="m-0 font-semibold tabular-nums">
                    {b.balance} left of {b.granted + b.carried + b.adjusted}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : (
          <p className="m-0 text-fg-muted">No leave balance yet.</p>
        )}
        {rows.length === 0 ? (
          <p className="m-0 text-fg-muted">No leave requests yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {rows.map((r) => {
              const status = isLeaveStatus(r.status) ? r.status : "cancelled";
              const counting =
                r.leave_types?.counting === "calendar_days" ? "calendar_days" : "working_days";
              return (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 last:border-b-0"
                >
                  {leaveShown ? (
                    <Link
                      href={`/app/leave/${r.id}`}
                      className="text-signal no-underline hover:underline"
                    >
                      {r.leave_types?.name ?? "Leave"} ·{" "}
                      {formatLeaveSpan(r.start_date, r.end_date, r.half)}
                    </Link>
                  ) : (
                    <span>
                      {r.leave_types?.name ?? "Leave"} ·{" "}
                      {formatLeaveSpan(r.start_date, r.end_date, r.half)}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1.5 text-fg-muted">
                    <StatusDot tone={statusTone(status)} />
                    {STATUS_LABELS[status]} · {formatDayCount(r.days, counting)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Section>
  );
}
