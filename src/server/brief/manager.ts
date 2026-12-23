import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack } from "@/lib/access";
import { managerBrief, BRIEF_SHIFT_DAYS, type Brief, type BriefOn } from "@/lib/brief";
import { CERTIFICATE_EDITORS } from "@/lib/certificates/presets";
import { addDays } from "@/lib/dates";
import { canAccessHref } from "@/lib/nav";
import { lastSafeBankDay } from "@/lib/payroll/bank-cutoff";
import { mondayOf } from "@/lib/roster";
import { coverageByDay } from "@/lib/roster-coverage";
import type { Say } from "@/lib/words";
import { readTodayList } from "@/server/home/list";
import type { ManagerMembership } from "@/server/identity/active-org";
import type { getCompany } from "@/server/identity/company-data";
import { canPreparePayroll } from "@/server/payroll/runs";
import { loadHolidaysBefore, loadNextPayPeriod } from "@/server/payroll/next-pay-day";
import { BANK_CHANGE_APPROVERS } from "@/server/people/bank-changes";
import { loadExpiringCertificates } from "@/server/people/certificates-data";
import { loadLeaveRequests } from "@/server/people/leave-data";
import { BOARD_READERS, loadAttendanceBoard } from "@/server/workforce/attendance-board";
import { loadRosterSiteWeeks } from "@/server/workforce/roster-data";
import { loadCompanyClock, loadMyPublishedShifts } from "@/server/workforce/roster-publish-data";
import type { Database } from "@/types/db";

import { BRIEF_READ_MS, part } from "./within";

type Client = SupabaseClient<Database>;

/** Certificates are looked for this far ahead, then kept by each type's own warning days. */
const CERTIFICATE_DAYS = 400;

/**
 * A manager's morning brief (slice ML.1): Home's own "Needs you today" list, then who is away, gaps
 * and dates close by. Every read is the screen's own, as the signed-in person under their own access,
 * and only for a screen that opens for them. Each has its own time limit.
 */
export async function loadManagerBrief(input: {
  supabase: Client;
  userId: string;
  active: ManagerMembership;
  company: NonNullable<Awaited<ReturnType<typeof getCompany>>>;
  state: BriefOn;
  words: () => Promise<Say>;
}): Promise<Brief> {
  const { supabase, userId, active, company, state } = input;
  const { access, organisationId: org } = active;
  const { today } = state;
  const opens = (href: string) => canAccessHref(access, href, company.modules);
  // A brief on a Friday also speaks for the days off after it.
  const to = state.nextDay && state.nextDay > addDays(today, 1) ? state.nextDay : addDays(today, 1);

  const [needs, shifts, attendance, away, gaps, bankDay, certificates] = await Promise.all([
    readTodayList(userId, active, company, input.words, BRIEF_READ_MS),
    part(company.modules.shifts, "shifts", async () => {
      const [{ timeZone }, mine] = await Promise.all([
        loadCompanyClock(supabase, org),
        loadMyPublishedShifts(supabase, today, addDays(today, BRIEF_SHIFT_DAYS)),
      ]);
      return { timeZone, shifts: mine.filter((s) => s.organisationId === org) };
    }),
    part(opens("/app/attendance") && hasAnyPack(access, BOARD_READERS), "attendance", async () => {
      const { rows } = await loadAttendanceBoard(supabase, org);
      return {
        late: rows.filter((r) => r.status === "late").length,
        noShow: rows.filter((r) => r.status === "no_show").length,
      };
    }),
    part(opens("/app/leave") || opens("/app/team"), "leave", async () => {
      const rows = await loadLeaveRequests(supabase, org, {
        statuses: ["approved"],
        from: today,
        to: today,
      });
      const names = new Map(rows.map((r) => [r.workerId, r.workerName]));
      return {
        names: [...names.values()].sort((a, b) => a.localeCompare(b, "en")),
        href: opens("/app/leave") ? "/app/leave" : "/app/team?tab=leave",
      };
    }),
    part(opens("/app/roster"), "rota", async () => {
      const weeks = [...new Set([mondayOf(today), mondayOf(to)])];
      const read = await Promise.all(
        weeks.map((week) => loadRosterSiteWeeks(supabase, org, today, week)),
      );
      const open = read
        .flatMap((w) => w.sites.flatMap((s) => coverageByDay(s.week)))
        .filter((d) => d.date >= today && d.date <= to)
        .reduce((sum, d) => sum + d.open, 0);
      return { open, to };
    }),
    part(
      opens("/app/people/approvals") &&
        (canPreparePayroll(access) || hasAnyPack(access, BANK_CHANGE_APPROVERS)),
      "bank_day",
      async () => {
        const { payDate } = await loadNextPayPeriod(
          supabase,
          org,
          today,
          company.payCycleStartDay,
          company.payDay,
        );
        return {
          payDate,
          last: lastSafeBankDay(payDate, await loadHolidaysBefore(supabase, org, payDate)),
        };
      },
    ),
    part(
      hasAnyPack(access, CERTIFICATE_EDITORS) && opens("/app/people/certificates"),
      "certificates",
      async () => {
        const rows = await loadExpiringCertificates(supabase, org, today, {
          to: addDays(today, CERTIFICATE_DAYS),
        });
        return {
          expired: rows.filter((r) => r.state === "expired").length,
          expiring: rows.filter((r) => r.state === "expiring").length,
        };
      },
    ),
  ]);

  return managerBrief({ today, needs, shifts, attendance, away, gaps, bankDay, certificates });
}
