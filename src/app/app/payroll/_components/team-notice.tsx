import Link from "next/link";

import {
  APPROVER_TAX_NOTE,
  PAYROLL_TEAM_RULE,
  payrollTeamFix,
  type PayrollTeam,
} from "@/lib/setup/readiness";

/**
 * "Nobody can release this yet" (slice 13.1): shown on Payroll and on a run's Submit step while the
 * company's people can't take a run to release, from the same check as Home's "Get ready for
 * payroll". It only explains: the database decides every approval and release.
 */
export function PayrollTeamNotice({
  team,
  blocked = null,
  canOpenTeam,
}: {
  team: PayrollTeam | null;
  /** Why nobody left can finish this saved run (`payroll_run_finishable`), on its Submit step. */
  blocked?: string | null;
  canOpenTeam: boolean;
}) {
  if (!team?.gap && !blocked) return null;
  return (
    <div
      role="note"
      data-testid="payroll-team-notice"
      className="flex flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3 text-sm"
    >
      <p className="m-0 font-semibold">
        {team?.gap
          ? "Your team can't release a payroll run yet"
          : "Nobody can finish this run as it is"}
      </p>
      <p className="m-0">
        {/* The team's own gap comes first: it is the one to put right. */}
        {team?.gap ? `${PAYROLL_TEAM_RULE} ${payrollTeamFix(team.gap)}` : blocked}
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

/** Payroll, with no run saved yet: what the person who approves must keep off (review M1). */
export function PayrollApproverTaxNote({ team }: { team: PayrollTeam | null }) {
  if (!team?.approverKeepsOffTax) return null;
  return (
    <p className="m-0 text-sm text-fg-muted" data-testid="payroll-approver-tax-note">
      {APPROVER_TAX_NOTE}
    </p>
  );
}
