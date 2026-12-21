import Link from "next/link";

import { PAYROLL_TEAM_RULE, payrollTeamFix, type PayrollTeam } from "@/lib/setup/readiness";

/**
 * "Nobody can release this yet" (slice 13.1): shown on Payroll and on a run's Submit step while the
 * company's people can't take a run to release, from the same check as Home's "Get ready for
 * payroll". It only explains: the database decides every approval and release.
 */
export function PayrollTeamNotice({
  team,
  canOpenTeam,
}: {
  team: PayrollTeam | null;
  canOpenTeam: boolean;
}) {
  if (!team?.gap) return null;
  return (
    <div
      role="note"
      data-testid="payroll-team-notice"
      className="flex flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3 text-sm"
    >
      <p className="m-0 font-semibold">Your team can&apos;t release a payroll run yet</p>
      <p className="m-0">
        {PAYROLL_TEAM_RULE} {payrollTeamFix(team.gap)}
      </p>
      {canOpenTeam ? (
        <Link href="/app/settings/team" className="inline-flex min-h-11 w-fit items-center">
          Open Team
        </Link>
      ) : (
        <p className="m-0 text-fg-muted">An owner does this in Settings &gt; Team.</p>
      )}
    </div>
  );
}
