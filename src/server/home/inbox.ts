import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Access } from "@/lib/access";
import { addDays, formatDate } from "@/lib/dates";
import { INBOX_PER_KIND, oldestFirst, type InboxKey } from "@/lib/manager-inbox";
import type { ExpenseTagOptions, ReviewClaim } from "@/lib/expenses";
import type { ExtraWaiting } from "@/lib/extra-approvals";
import type { Modules } from "@/lib/modules";
import { runTitle } from "@/lib/payroll/run-format";
import { claimStatusLine, extraLines, shiftLine } from "@/lib/shift-swaps";
import { periodFor } from "@/lib/timesheets/minutes";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { describeHrDecision } from "@/server/capabilities/leave-previews";
import { organisationToday } from "@/server/business/contracts-data";
import { listPayRunsWaiting, notInFilter } from "@/server/lira/reads/data";
import { loadBankChanges } from "@/server/people/bank-changes";
import {
  loadApprovalsBarred,
  loadExtraWaiting,
  loadLeaveWaitingFor,
} from "@/server/people/extra-approvals";
import { formatNaira } from "@/lib/money";
import { loadPurchases } from "@/server/business/purchases";
import { loadExpenseClaims, loadExpenseTagOptions } from "@/server/people/expenses";
import {
  loadLeaveRequests,
  previewHrDecision,
  type LeaveRequestRow,
} from "@/server/people/leave-data";
import { loadOwnWorkerIds } from "@/server/people/own-records";
import { readAllPages } from "@/server/supabase/read-all";
import { extraShiftCosts, loadSwapBoard } from "@/server/workforce/shift-swaps";
import { loadTimesheetSettings } from "@/server/workforce/timesheets-data";
import type { Say } from "@/lib/words";
import type { Database } from "@/types/db";

import { loadStanding, NOT_CONFIRMED, timesheetScope, todayPlan } from "./today";

/**
 * The manager inbox (slice 4.1b): the items behind Home's approval rows, read as the signed-in
 * person under their own RLS, only for the kinds Home would show them (`todayPlan`: role, module,
 * area and the owner's confirmation) and only the ones they may decide, so never their own request.
 * Nothing here approves anything: leave, expense claims and shift requests carry the screens' own
 * forms, and everything else is a link to its own page.
 */

type Client = SupabaseClient<Database>;

export type InboxItem = { key: string; since: string; name: string } & (
  | {
      kind: "leave";
      row: LeaveRequestRow;
      /** Slice 4.6: this person can only decline it. */
      barred: boolean;
      /** What HR's approval does, as the request's page shows it; null at the manager's step. */
      preview: CapabilityPreview | null;
    }
  | { kind: "expense_claims"; claim: ReviewClaim; options: ExpenseTagOptions }
  | { kind: "extra_approvals"; request: ExtraWaiting }
  | {
      kind: "shift_swaps";
      claim: { id: string; worker_name: string; problem: string | null };
      detail: string;
      lines: string[];
    }
  | {
      kind: "purchases" | "pay_runs" | "bank_changes" | "company_bank" | "timesheets";
      detail: string;
      href: string;
      action: string;
    }
);

export interface Inbox {
  /** Oldest first. */
  items: InboxItem[];
  /** How many more of a kind there are than listed, and where to see them. */
  more: { kind: InboxKey; count: number; href: string }[];
  /** Kinds that couldn't be read just now. */
  unavailable: InboxKey[];
  costWriter: boolean;
  finance: boolean;
}

interface Kind {
  items: InboxItem[];
  total: number;
  href: string;
}

export interface InboxInput {
  supabase: Client;
  organisationId: string;
  userId: string;
  access: Access;
  modules: Modules;
  say: Say;
}

const CHUNK = 100;

function kindOf(all: InboxItem[], href: string): Kind {
  return { items: oldestFirst(all).slice(0, INBOX_PER_KIND), total: all.length, href };
}

async function leaveItems({ supabase, organisationId }: InboxInput): Promise<Kind> {
  const mine = (
    await loadLeaveRequests(supabase, organisationId, {
      statuses: ["pending_line_manager", "pending_hr"],
    })
  ).filter((r) => r.canDecideStep1 || r.canDecideStep2);
  // Slice 4.2a: HR's approval waits for the extra one; it isn't listed until that is given.
  const held = await loadLeaveWaitingFor(
    supabase,
    organisationId,
    mine.filter((r) => r.canDecideStep2).map((r) => r.id),
  );
  const rows = mine.filter((r) => !held.has(r.id));
  const barred = await loadApprovalsBarred(
    supabase,
    organisationId,
    "leave",
    rows.map((r) => r.id),
  );
  const oldest = rows
    .map((r) => ({ r, since: r.createdAt }))
    .sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  const items = await Promise.all(
    oldest.slice(0, INBOX_PER_KIND).map(async ({ r, since }): Promise<InboxItem> => ({
      kind: "leave",
      key: `leave:${r.id}`,
      since,
      name: r.workerName,
      row: r,
      barred: barred.has(r.id),
      preview: r.canDecideStep2
        ? await previewHrDecision(supabase, organisationId, {
            requestId: r.id,
            decision: "approved",
            note: null,
            certificateSeen: true,
          })
            .then(describeHrDecision)
            .catch((error: unknown) => ({
              summary:
                error instanceof Error ? error.message : "This can't be approved as it stands.",
              changes: [],
            }))
        : null,
    })),
  );
  return { items, total: rows.length, href: "/app/leave" };
}

async function claimItems({ supabase, organisationId }: InboxInput): Promise<
  Kind & {
    costWriter: boolean;
    finance: boolean;
  }
> {
  const href = "/app/expenses";
  const none = { items: [], total: 0, href, costWriter: false, finance: false };
  const count = await supabase.rpc("expense_claims_to_decide", {
    p_organisation_id: organisationId,
  });
  if (count.error) throw new Error(`Could not count the claims (${count.error.code})`);
  if (!count.data) return none;
  // The list is newest first, so every waiting claim is read to find the oldest.
  const rows: ReviewClaim[] = [];
  let flags = { costWriter: false, finance: false };
  for (let page = 1; page <= 20; page++) {
    const read = await loadExpenseClaims(supabase, organisationId, {
      group: "waiting",
      page,
      size: CHUNK,
    });
    flags = { costWriter: read.costWriter, finance: read.finance };
    rows.push(...read.rows);
    if (read.rows.length < CHUNK) break;
  }
  const yours = rows
    .filter((c) => c.can && !(c.extraWaiting && (c.can === "finance" || !c.needsFinance)))
    .sort((a, b) => Date.parse(a.sentAt) - Date.parse(b.sentAt));
  const items = await Promise.all(
    yours.slice(0, INBOX_PER_KIND).map(async (claim): Promise<InboxItem> => ({
      kind: "expense_claims",
      key: `claim:${claim.id}`,
      since: claim.sentAt,
      name: claim.workerName,
      claim,
      options: await loadExpenseTagOptions(supabase, organisationId, claim.id),
    })),
  );
  return { items, total: yours.length, href, ...flags };
}

async function extraItems({ supabase, organisationId }: InboxInput): Promise<Kind> {
  const waiting = await loadExtraWaiting(supabase, organisationId);
  return kindOf(
    waiting.map((request) => ({
      kind: "extra_approvals",
      key: `extra:${request.id}`,
      since: request.since,
      name: request.worker_name,
      request,
    })),
    "/app/inbox",
  );
}

async function shiftItems({ supabase, organisationId, access }: InboxInput): Promise<Kind> {
  const href = "/app/roster/swaps";
  const count = await supabase.rpc("shift_claims_waiting", { p_organisation_id: organisationId });
  if (count.error) throw new Error(`Could not count the shift requests (${count.error.code})`);
  if (!count.data) return { items: [], total: 0, href };
  const board = await loadSwapBoard(supabase, organisationId);
  if (!board.enabled) return { items: [], total: 0, href };
  const waiting = board.offers.flatMap((offer) =>
    offer.claims
      .filter((c) => c.can_decide && c.status === "waiting")
      .map((claim) => ({ offer, claim })),
  );
  const costs = await extraShiftCosts(
    supabase,
    organisationId,
    access,
    waiting.flatMap((w) => w.claim.check?.extra ?? []),
  );
  const all = waiting.map(({ offer, claim }): InboxItem => {
    const parts = [
      `Asked for ${shiftLine(offer.shift, board.time_zone)}`,
      offer.from_name ? `offered by ${offer.from_name}` : "open shift",
      claim.swap ? `in return for ${shiftLine(claim.swap, board.time_zone)}` : "",
      claim.status === "waiting" ? "" : claimStatusLine(claim),
    ];
    return {
      kind: "shift_swaps",
      key: `shift:${claim.id}`,
      since: claim.created_at ?? offer.shift.starts_at,
      name: claim.worker_name,
      claim: {
        id: claim.id,
        worker_name: claim.worker_name,
        problem: claim.check?.problem ?? null,
      },
      detail: parts.filter(Boolean).join(" · "),
      lines: extraLines(claim.check?.extra ?? [], costs),
    };
  });
  // The board shows 50 offers at most; the database's count may be higher.
  const kind = kindOf(all, href);
  return { ...kind, total: Math.max(kind.total, count.data) };
}

async function payRunItems({ supabase, organisationId, userId, say }: InboxInput): Promise<Kind> {
  const runs = await listPayRunsWaiting(supabase, organisationId, userId);
  return kindOf(
    runs.map((r) => ({
      kind: "pay_runs",
      key: `run:${r.id}`,
      since: r.submittedAt ?? r.createdAt,
      name: runTitle(r, say),
      detail: `Waiting for approval · pay day ${formatDate(r.payDate)}`,
      href: `/app/payroll/${r.id}`,
      action: "Open the pay run",
    })),
    "/app/payroll",
  );
}

async function purchaseItems({ supabase, organisationId }: InboxInput): Promise<Kind> {
  const waiting = await loadPurchases(supabase, organisationId, { list: "to_decide" });
  return kindOf(
    waiting.map((r) => ({
      kind: "purchases",
      key: `purchase:${r.id}`,
      since: r.sentAt,
      name: r.requestedByName,
      detail: `${r.title} · ${formatNaira(r.amountKobo)} · needed by ${formatDate(r.neededBy)}`,
      href: "/app/purchases?list=to_decide",
      action: "Open the request",
    })),
    "/app/purchases?list=to_decide",
  );
}

async function bankItems({ supabase, organisationId, userId }: InboxInput): Promise<Kind> {
  const [changes, own] = await Promise.all([
    loadBankChanges(supabase, organisationId, { statuses: ["pending"] }),
    loadOwnWorkerIds(supabase, organisationId, userId),
  ]);
  return kindOf(
    changes
      .filter((c) => c.requestedBy !== userId && !own.includes(c.workerId))
      .map((c) => ({
        kind: "bank_changes",
        key: `bank:${c.id}`,
        since: c.createdAt,
        name: c.workerName,
        detail: `Bank detail change asked by ${c.requestedByName}`,
        href: "/app/people/approvals",
        action: "Check the change",
      })),
    "/app/people/approvals",
  );
}

async function companyBankItems({ supabase, organisationId, userId }: InboxInput): Promise<Kind> {
  const href = "/app/settings/bank-account";
  const { data, error } = await supabase
    .from("organisation_bank_accounts")
    .select("id, created_at")
    .eq("organisation_id", organisationId)
    .eq("status", "pending")
    .neq("requested_by", userId);
  if (error) throw new Error(`Could not read the bank account (${error.code})`);
  return kindOf(
    (data ?? []).map((a) => ({
      kind: "company_bank",
      key: `company-bank:${a.id}`,
      since: a.created_at,
      name: "Company bank account",
      detail: "A new account is waiting for approval",
      href,
      action: "Check the account",
    })),
    href,
  );
}

/** One item for each person and pay period with days this person may decide (as Home counts). */
async function hoursItems({ supabase, organisationId, userId, access }: InboxInput): Promise<Kind> {
  const today = await organisationToday(supabase, organisationId);
  const [{ payCycleStartDay }, scope] = await Promise.all([
    loadTimesheetSettings(supabase, organisationId),
    timesheetScope(supabase, organisationId, userId, access),
  ]);
  const current = periodFor(today, payCycleStartDay);
  const previous = periodFor(addDays(current.start, -1), payCycleStartDay);
  const last = current.end < addDays(today, -1) ? current.end : addDays(today, -1);

  const read = (ids: readonly string[] | null) =>
    readAllPages<{ id: string; worker_id: string; work_date: string }>(
      (after, limit) => {
        let query = supabase
          .from("timesheet_lines")
          .select("id, worker_id, work_date")
          .eq("organisation_id", organisationId)
          .in("status", ["pending", "disputed"])
          .gte("work_date", previous.start)
          .lte("work_date", last)
          .order("id")
          .limit(limit);
        if (ids) query = query.in("worker_id", [...ids]);
        else if (scope.kind === "all" && scope.notIn) {
          query = query.not("worker_id", "in", scope.notIn);
        }
        return after ? query.gt("id", after) : query;
      },
      (row) => row.id,
    );
  const chunks =
    scope.kind === "all"
      ? [null]
      : Array.from({ length: Math.ceil(scope.ids.length / CHUNK) }, (_, i) =>
          scope.ids.slice(i * CHUNK, (i + 1) * CHUNK),
        );
  const groups = new Map<string, { workerId: string; start: string; from: string; days: number }>();
  for (const chunk of chunks) {
    const { data, error } = await read(chunk);
    if (error) throw new Error(`Could not read timesheet days (${error.code})`);
    for (const d of data) {
      const start = d.work_date < current.start ? previous.start : current.start;
      const group = groups.get(`${d.worker_id}:${start}`);
      if (!group) {
        groups.set(`${d.worker_id}:${start}`, {
          workerId: d.worker_id,
          start,
          from: d.work_date,
          days: 1,
        });
      } else {
        group.days += 1;
        if (d.work_date < group.from) group.from = d.work_date;
      }
    }
  }
  const oldest = [...groups.values()].sort((a, b) => a.from.localeCompare(b.from));
  const shown = oldest.slice(0, INBOX_PER_KIND);
  const names = await workerNames(
    supabase,
    organisationId,
    scope,
    shown.map((g) => g.workerId),
  );
  return {
    items: shown.map((g): InboxItem => {
      const person = names.get(g.workerId);
      return {
        kind: "timesheets",
        key: `hours:${g.workerId}:${g.start}`,
        since: g.from,
        name: person?.name ?? "Someone in your team",
        detail: `${g.days} ${g.days === 1 ? "day" : "days"} of hours to approve, from ${formatDate(g.from)}`,
        href: `/app/timesheets?period=${g.start}${person ? `&q=${encodeURIComponent(person.staffId)}` : ""}`,
        action: "Check the hours",
      };
    }),
    total: oldest.length,
    href: "/app/timesheets",
  };
}

/** Line managers can't read `workers`: their team's names come from `my_reportees`. */
async function workerNames(
  supabase: Client,
  organisationId: string,
  scope: Awaited<ReturnType<typeof timesheetScope>>,
  ids: readonly string[],
): Promise<Map<string, { name: string; staffId: string }>> {
  if (ids.length === 0) return new Map();
  const { data, error } =
    scope.kind === "all"
      ? await supabase
          .from("workers")
          .select("id, first_name, last_name, staff_id")
          .eq("organisation_id", organisationId)
          .in(
            "id",
            [...new Set(ids)].filter((id) => notInFilter([id])),
          )
      : await supabase.rpc("my_reportees", { p_organisation_id: organisationId });
  if (error) throw new Error(`Could not read names (${error.code})`);
  return new Map(
    (data ?? []).map((w) => [
      w.id,
      { name: `${w.first_name} ${w.last_name}`, staffId: w.staff_id },
    ]),
  );
}

/** Never throws: a kind that fails is listed in `unavailable`, never shown as nothing waiting. */
export async function loadInbox(input: InboxInput): Promise<Inbox> {
  const { supabase, organisationId, userId, access, modules } = input;
  const standing = await loadStanding(supabase, organisationId, userId).catch(() => null);
  const plan = todayPlan(access, modules, standing ?? NOT_CONFIRMED);
  // An unread standing hides the approvals (fail closed) and says they couldn't be checked.
  const unavailable: InboxKey[] = [];
  if (!standing) {
    const full = todayPlan(access, modules, {
      payrollConfirmationPending: false,
      bankApprovalPending: false,
    });
    for (const key of ["pay_runs", "bank_changes", "company_bank"] as const) {
      if (full.has(key) && !plan.has(key)) unavailable.push(key);
    }
  }
  async function read<T extends Kind>(key: InboxKey, run: (i: InboxInput) => Promise<T>) {
    if (!plan.has(key)) return null;
    try {
      return await run(input);
    } catch (e) {
      console.error(`inbox.read_failed: ${key} ${e instanceof Error ? e.name : "unknown"}`);
      unavailable.push(key);
      return null;
    }
  }
  const [claims, ...others] = await Promise.all([
    read("expense_claims", claimItems),
    read("leave", leaveItems),
    read("shift_swaps", shiftItems),
    read("pay_runs", payRunItems),
    read("bank_changes", bankItems),
    read("company_bank", companyBankItems),
    read("timesheets", hoursItems),
    read("extra_approvals", extraItems),
    read("purchases", purchaseItems),
  ]);
  const keys = [
    "leave",
    "shift_swaps",
    "pay_runs",
    "bank_changes",
    "company_bank",
    "timesheets",
    "extra_approvals",
    "purchases",
  ] as const;
  const kinds: { kind: InboxKey; read: Kind | null }[] = [
    { kind: "expense_claims", read: claims },
    ...keys.map((kind, i) => ({ kind, read: others[i] ?? null })),
  ];
  return {
    items: oldestFirst(kinds.flatMap((k) => k.read?.items ?? [])),
    more: kinds.flatMap(({ kind, read: k }) =>
      k && k.total > k.items.length
        ? [{ kind, count: k.total - k.items.length, href: k.href }]
        : [],
    ),
    unavailable,
    costWriter: claims?.costWriter ?? false,
    finance: claims?.finance ?? false,
  };
}
