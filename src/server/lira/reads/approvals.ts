import "server-only";

import { hasAnyPack } from "@/lib/access";
import type { LiraLink } from "@/lib/lira";
import type { ManagerRole } from "@/lib/roles";
import { viewerAccess, type ReadContext } from "@/server/capabilities/types";
import type { TimesheetSummary } from "@/server/workforce/timesheets-data";

import {
  distinctLinks,
  mayDecide,
  mayRead,
  readSection,
  registryLookup,
  screen,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";
import type { PersonRef } from "@/lib/payroll/checks";

import {
  countPayRunsWaiting,
  countPendingRequests,
  namePendingRequests,
  type NamedRequestKind,
  type PendingRequestKind,
} from "./data";

/**
 * `lira.approvals_waiting`: what waits on this person's decision (docs/LIRA.md stage 2
 * decision 8): timesheet days, leave (step 1 or HR), a submitted pay run, bank-detail changes,
 * the company bank account, staff ID corrections and owner changes.
 *
 * An item appears only when the person's role may make that decision (the role list of the
 * capability that decides it) and its screen is in a part that is on and opens for them.
 * Requests they raised themselves are not counted: nobody decides their own. Counts and links,
 * and since slice L2.R (owner decision B) the names and staff IDs of the workers a bank-detail
 * change or staff ID correction is about (at most 30, with how many more). Never the account,
 * its digits or the new staff ID. Lira never approves any of them: the person opens the screen
 * and decides there.
 */

export interface ApprovalItem {
  key: string;
  label: string;
  count: number | null;
  /** True when the count couldn't be read just now. */
  unavailable?: true;
  /** Whose request it is, oldest first (bank-detail changes and staff ID corrections). */
  people?: PersonRef[];
  /** Requests waiting beyond the names listed. */
  more?: number;
}

export interface ApprovalsWaiting {
  /** Items waiting across the list (unavailable items count as none). */
  total: number;
  items: ApprovalItem[];
  note: string;
  links: LiraLink[];
}

export interface ApprovalsDeps {
  lookup?: CapabilityLookup;
  countRequests?: typeof countPendingRequests;
  countPayRuns?: typeof countPayRunsWaiting;
  nameRequests?: typeof namePendingRequests;
}

const PEOPLE_APPROVALS: LiraLink = {
  href: "/app/people/approvals",
  label: "Bank-detail approvals",
};
const COMPANY_BANK: LiraLink = {
  href: "/app/settings/bank-account",
  label: "Company bank account",
};
const OWNERS: LiraLink = { href: "/app/settings/team", label: "Team and owners" };

/** The two-person requests and the capability whose roles decide each. */
const REQUESTS: readonly {
  key: string;
  label: string;
  kind: PendingRequestKind;
  decide: string;
  link: LiraLink;
  /** Narrower than the capability's roles, where the database decides who may. */
  only?: readonly ManagerRole[];
  /** The request is about one worker, who may be named. */
  named?: NamedRequestKind;
}[] = [
  {
    key: "bankDetailChanges",
    label: "Bank-detail changes",
    kind: "bank_detail_change",
    decide: "bank_changes.decide",
    link: PEOPLE_APPROVALS,
    named: "bank_detail_change",
  },
  {
    key: "companyBankAccount",
    label: "Company bank account change",
    kind: "company_bank",
    decide: "company_bank.decide",
    link: COMPANY_BANK,
  },
  {
    key: "staffIdCorrections",
    label: "Staff ID corrections",
    kind: "staff_id",
    decide: "staff_ids.decide_correction",
    link: PEOPLE_APPROVALS,
    named: "staff_id",
  },
  {
    key: "ownerChanges",
    label: "Owner changes",
    kind: "owner_change",
    decide: "owners.decide_change",
    link: OWNERS,
    // The spec lets every manager call it, and the database lets only another owner decide.
    only: ["owner"],
  },
];

/** Open days (pending or disputed) the person can read; the screen says which they may decide. */
export const TIMESHEET_DAYS_LABEL = "Timesheet days open";

export const APPROVALS_NOTE =
  "Lira never approves. Open each screen to decide; nobody decides a request they raised.";

async function guarded<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    return await run();
  } catch {
    return null;
  }
}

export async function approvalsWaiting(
  readCtx: ReadContext,
  deps: ApprovalsDeps = {},
): Promise<ApprovalsWaiting> {
  const ctx: CompositeContext = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const countRequests = deps.countRequests ?? countPendingRequests;
  const countPayRuns = deps.countPayRuns ?? countPayRunsWaiting;
  const nameRequests = deps.nameRequests ?? namePendingRequests;
  const { supabase, organisationId } = ctx;
  const userId = ctx.viewer.userId;

  const jobs: Promise<{ item: ApprovalItem; link: LiraLink | null } | null>[] = [];

  // Timesheet days: the people who approve them, from the timesheets read they can run. The
  // summary counts every open day the person can read, their own included, not only the days
  // they may decide, so it is labelled "open", never "to approve".
  const approve = lookup("timesheets.approve");
  if (approve && hasAnyPack(viewerAccess(ctx.viewer), approve.roles)) {
    jobs.push(
      readSection<TimesheetSummary>(ctx, lookup, "timesheets.summary").then((r) =>
        r.status === "hidden"
          ? null
          : {
              item:
                r.status === "ok"
                  ? {
                      key: "timesheetDays",
                      label: TIMESHEET_DAYS_LABEL,
                      count: r.data.pending + r.data.disputed,
                    }
                  : {
                      key: "timesheetDays",
                      label: TIMESHEET_DAYS_LABEL,
                      count: null,
                      unavailable: true,
                    },
              link: screenFor(ctx, "timesheets.summary"),
            },
      ),
    );
  }

  // Leave: requests at the step this person decides (line manager's step 1, or HR's).
  const decidesLeave = ["leave.decide_line_manager", "leave.decide_hr"].some((n) =>
    lookup(n) ? hasAnyPack(viewerAccess(ctx.viewer), lookup(n)!.roles) : false,
  );
  if (decidesLeave) {
    jobs.push(
      readSection<{ waitingForYou: number }>(ctx, lookup, "leave.summary").then((r) =>
        r.status === "hidden"
          ? null
          : {
              item:
                r.status === "ok"
                  ? { key: "leave", label: "Leave requests", count: r.data.waitingForYou }
                  : { key: "leave", label: "Leave requests", count: null, unavailable: true },
              link: screenFor(ctx, "leave.summary"),
            },
      ),
    );
  }

  // A submitted pay run: the approvers who can also read the run.
  const runRead = lookup("payroll.run_summary");
  if (
    runRead &&
    (await mayRead(ctx, runRead)) &&
    mayDecide(ctx, lookup("payroll.approve_run"), "/app/payroll")
  ) {
    jobs.push(
      guarded(() => countPayRuns(supabase, organisationId, userId)).then((count) => ({
        item: {
          key: "payRuns",
          label: "Pay runs to approve",
          count,
          ...(count === null ? { unavailable: true as const } : {}),
        },
        link: screenFor(ctx, "payroll.run_summary"),
      })),
    );
  }

  for (const r of REQUESTS) {
    if (!mayDecide(ctx, lookup(r.decide), r.link.href)) continue;
    if (r.only && !hasAnyPack(viewerAccess(ctx.viewer), r.only)) continue;
    const named = r.named;
    jobs.push(
      guarded(() => countRequests(supabase, organisationId, userId, r.kind)).then(async (count) => {
        // Names only when there is something to name; a failed name read leaves the count.
        const people =
          named && count !== null && count > 0
            ? await guarded(() => nameRequests(supabase, organisationId, userId, named))
            : null;
        return {
          item: {
            key: r.key,
            label: r.label,
            count,
            ...(count === null ? { unavailable: true as const } : {}),
            ...(people && count !== null
              ? { people, more: Math.max(0, count - people.length) }
              : {}),
          },
          link: screen(ctx, r.link),
        };
      }),
    );
  }

  const done = (await Promise.all(jobs)).filter(
    (x): x is { item: ApprovalItem; link: LiraLink | null } => x !== null,
  );
  return {
    total: done.reduce((s, d) => s + (d.item.count ?? 0), 0),
    items: done.map((d) => d.item),
    note: APPROVALS_NOTE,
    links: distinctLinks(done.filter((d) => (d.item.count ?? 0) > 0).map((d) => d.link)),
  };
}
