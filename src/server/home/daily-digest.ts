import "server-only";

import { createHash } from "node:crypto";
import { createElement } from "react";
import { z } from "zod";

import {
  accessFromRole,
  billingOff,
  canSeeArea,
  hasAnyPack,
  type Access,
  type CompanyOff,
} from "@/lib/access";
import { companyOff } from "@/lib/admin/modules";
import { appModeOf, shownIn, type AppMode } from "@/lib/app-mode";
import { CERTIFICATE_EDITORS } from "@/lib/certificates/presets";
import {
  DIGEST_HOME_KEYS,
  DIGEST_REPLACES,
  buildDigest,
  digestSubject,
  type DigestFacts,
  type DigestKey,
  type ReplacedEmail,
} from "@/lib/daily-digest";
import { addDays, todayIn } from "@/lib/dates";
import { canAccessHref } from "@/lib/nav";
import type { PayPeriod } from "@/lib/home/today";
import { remindersFrom, type ReminderId } from "@/lib/reminders";
import type { Modules } from "@/lib/modules";
import { isRole } from "@/lib/roles";
import { periodFor } from "@/lib/timesheets/minutes";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { DailyDigestEmail } from "@/server/email/templates/daily-digest";
import { createAdminSupabase } from "@/server/supabase/admin";

import { MANAGER_PACKS } from "./email-preference";
import { payWindow } from "./reminders";
import { approvalStanding, REMINDER_ROWS, todayPlan, type ApprovalStanding } from "./today";

/**
 * The manager's morning email, "Today at <company>" (slice 11.14, docs/PHASE_11.md "11.14"), and
 * the rule that spares a manager the emails it replaces.
 *
 * What it is: for each manager who has it on (the default; `manager_email_preferences`) and has
 * at least one row to show, one email at the daily 06:00 run listing the same rows as Home's
 * "Needs you today" for them, as counts and links (src/lib/daily-digest.ts). Which rows a person
 * has comes from the same plan as Home (`todayPlan`: the row's screen must open for them by their
 * role packs, areas and the company's modules, approvals only for roles that approve and not
 * while an owner hasn't confirmed them) plus three rows Home doesn't have (certificates expiring,
 * low stock, probations) because the emails they replace carried them. Those rows are left out in
 * Simple mode where their screen is hidden (the old email then still goes).
 *
 * Where the counts come from: the run has no signed-in person, and Home's reads run under the
 * person's own session, so the counts come from one database function (public.daily_digest_facts,
 * secret key only) that works each count out from the person's own membership by the same rule as
 * Home, and answers `{}` for anyone who isn't a manager of that company. The server names the
 * keys it wants, so a count the person's plan doesn't include isn't worked out. Nothing signs in
 * as the person; no name, amount or personal number is read.
 *
 * Claims (review M1): the digest has its own claim, `public.claim_daily_digest_email`, outside the
 * shared caps that payroll, leave, worker and security emails depend on (30 a company and 80
 * overall in 24 hours; the digest's rows are left out of that count). It grants one email for each
 * reference made from the company, the day and the person, at most 60 a company in 24 hours
 * (`DIGEST_DAY_CEILING`) and at most `digestPlatformCap()` across all companies in 24 hours
 * (re-review M-1), both enforced in the database. It is asked first (nothing written), the email
 * is sent, and only then is the claim recorded, so a failed send never burns a claim and a row in
 * `manager_emails` of kind `daily_digest` means the email went. A company with more managers than
 * 20 gets the digest for the first 20 by id; the rest keep their separate emails.
 *
 * Sparing the old emails (review M1, M3): the morning run goes first in the daily cron and notes,
 * for each manager whose email really went (a send that returned `sent`), which rows it carried
 * (`DigestCoverage`). The five replaced emails are spared only for a manager and row in that note:
 * nothing is spared for one who wasn't emailed, whose row had nothing in it, whose send or claim
 * failed, or when no note is passed (they all go as before). The line manager's step-1 leave
 * email, sent when the request is made, has no run to ask: it is spared only when today's digest
 * for that person was already recorded and their plan has the leave row (the request is then in
 * tomorrow's); before that it goes, and the morning email lists the request again. Never for
 * urgent leave (re-review, owner-facing default): a request whose leave starts within 2 days of
 * today in the company's time zone, or already started, always gets the immediate email. When in
 * doubt the old email is sent.
 *
 * Logs counts and error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

/** Managers emailed in one company in a day. */
export const DIGEST_MAX_PER_COMPANY = 20;

/**
 * The most morning emails a company gets in any 24 hours, enforced by `claim_daily_digest_email`
 * (a mirror of the number there, for the docs and tests). It is more than two days of
 * `DIGEST_MAX_PER_COMPANY`, so yesterday's emails can't starve today's.
 */
export const DIGEST_DAY_CEILING = 60;

/**
 * The most morning emails all companies together get in any 24 hours (re-review M-1). Without it
 * the per-company ceiling never binds (the run sends at most 20 a company), so many trial
 * companies could use up the account's daily Resend quota (100 on Free) and starve payroll,
 * security, invite and worker emails. Kept apart from the shared 80 so those are never starved
 * by it; 40 by default (under Resend Free's 100), set with `DAILY_DIGEST_PLATFORM_CAP` when the
 * plan grows. The database clamps whatever is passed to 0 to 5,000, so a wrong value can't
 * switch the limit off.
 */
export const DEFAULT_DIGEST_PLATFORM_CAP = 40;
export const MAX_DIGEST_PLATFORM_CAP = 5000;

export function digestPlatformCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.DAILY_DIGEST_PLATFORM_CAP?.trim();
  if (!raw || !/^\d{1,6}$/.test(raw)) return DEFAULT_DIGEST_PLATFORM_CAP;
  return Math.min(Number(raw), MAX_DIGEST_PLATFORM_CAP);
}

/** Leave starting this many days from today or sooner is urgent: its immediate email always goes. */
export const URGENT_LEAVE_DAYS = 2;

const MAX_COMPANIES = 2000;
const PAGE = 500;
/**
 * No new company or manager is started this long after the cron run began. The morning run goes
 * first (the old senders need to know what it sent), so it leaves the rest of the route's 60 s
 * to them; a manager it didn't reach keeps the separate emails.
 */
export const DIGEST_BUDGET_MS = 20_000;

/** A stable reference for one manager's email on one day (a version-8 style UUID). */
export function digestRef(organisationId: string, today: string, userId: string): string {
  const hex = createHash("sha256")
    .update(`daily_digest|${organisationId}|${today}|${userId}`)
    .digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface DigestCompany {
  id: string;
  name: string | null;
  today: string;
  payCycleStartDay: number;
  payDay?: number;
  /** Slice 4.5: the reminders switched on. */
  reminders?: ReadonlySet<ReminderId>;
  modules: Modules;
  appMode: AppMode;
}

export interface DigestMember {
  userId: string;
  access: Access;
  standing: ApprovalStanding;
  /** The morning email is on: the person's latest choice, else the default (on). */
  on: boolean;
}

const COMPANY_COLUMNS =
  "id, name, timezone, pay_cycle_start_day, pay_day, reminders_on, shifts_enabled, people_enabled, payroll_enabled, billing_enabled, projects_enabled, revenue_enabled, costs_enabled, stores_enabled, modules_locked, app_mode" as const;

type CompanyRow = {
  id: string;
  name: string;
  timezone: string;
  pay_cycle_start_day: number;
  pay_day: number;
  reminders_on: string[] | null;
  shifts_enabled: boolean;
  people_enabled: boolean;
  payroll_enabled: boolean;
  billing_enabled: boolean;
  projects_enabled: boolean;
  revenue_enabled: boolean;
  costs_enabled: boolean;
  stores_enabled: boolean;
  modules_locked: string[] | null;
  app_mode: string;
};

function companyOf(row: CompanyRow): DigestCompany {
  return {
    id: row.id,
    name: row.name,
    today: todayIn(row.timezone || "Africa/Lagos"),
    payCycleStartDay: row.pay_cycle_start_day,
    payDay: row.pay_day,
    reminders: remindersFrom(row.reminders_on),
    modules: {
      shifts: row.shifts_enabled,
      people: row.people_enabled,
      payroll: row.payroll_enabled,
    },
    appMode: appModeOf(row.app_mode),
  };
}

/** The areas a company has switched off, as the session builds a member's access with them. */
function areasOff(row: CompanyRow): CompanyOff {
  return companyOff(row);
}

async function readCompany(
  admin: Admin,
  organisationId: string,
): Promise<{ company: DigestCompany; off: CompanyOff } | null> {
  const { data, error } = await admin
    .from("organisations")
    .select(COMPANY_COLUMNS)
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  if (!data) return null;
  return { company: companyOf(data), off: areasOff(data) };
}

/**
 * The company's managers with their access, approval standing and morning-email choice. Built the
 * way the session builds them (src/server/identity/session.ts): a built-in kind's packs are
 * fixed, a custom role's come from its row and its areas, and a company's switched-off areas hide
 * for everyone. Only members holding a manager pack.
 */
export async function loadDigestMembers(
  admin: Admin,
  organisationId: string,
  off: CompanyOff,
): Promise<DigestMember[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id, role, packs, custom_role_id, payroll_approver_confirmed_at")
    .eq("organisation_id", organisationId)
    .overlaps("packs", [...MANAGER_PACKS]);
  if (error) throw new Error(`Could not read managers (${error.code})`);
  const members = data ?? [];
  if (members.length === 0) return [];

  const customIds = [
    ...new Set(members.flatMap((m) => (m.custom_role_id ? [m.custom_role_id] : []))),
  ];
  const roles = new Map<string, { name: string; areas: string[]; liraEnabled: boolean }>();
  if (customIds.length > 0) {
    const found = await admin
      .from("custom_roles")
      .select("id, name, areas, lira_enabled")
      .eq("organisation_id", organisationId)
      .in("id", customIds);
    if (found.error) throw new Error(`Could not read roles (${found.error.code})`);
    for (const r of found.data ?? []) {
      roles.set(r.id, { name: r.name, areas: r.areas, liraEnabled: r.lira_enabled });
    }
  }

  const prefs = await admin
    .from("manager_email_preferences")
    .select("user_id, daily_email")
    .eq("organisation_id", organisationId)
    .order("set_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(5000);
  if (prefs.error) throw new Error(`Could not read email settings (${prefs.error.code})`);
  // The first row seen for a person is their latest.
  const choice = new Map<string, boolean>();
  for (const p of prefs.data ?? [])
    if (!choice.has(p.user_id)) choice.set(p.user_id, p.daily_email);

  return members.flatMap((m): DigestMember[] => {
    if (!isRole(m.role)) return [];
    const packs = (m.packs ?? []).filter(isRole);
    const custom = m.custom_role_id ? roles.get(m.custom_role_id) : undefined;
    const access = m.custom_role_id
      ? accessFromRole(
          "custom",
          custom
            ? {
                role: { id: m.custom_role_id, name: custom.name },
                packs,
                areas: custom.areas,
                liraEnabled: custom.liraEnabled,
              }
            : undefined,
          off,
        )
      : accessFromRole(m.role, undefined, off);
    return [
      {
        userId: m.user_id,
        access,
        standing: approvalStanding(m.packs ?? [], m.payroll_approver_confirmed_at),
        on: choice.get(m.user_id) ?? true,
      },
    ];
  });
}

export interface DigestPlan {
  keys: ReadonlySet<DigestKey>;
  /** Where the leave row's button goes: Leave, or My team for a line manager without Leave. */
  leaveHref: string;
}

/**
 * The rows a manager's morning email may carry: Home's rows the digest can count
 * (`DIGEST_HOME_KEYS`) by Home's own `todayPlan`, plus the leave row for a line manager who
 * decides from My team, and the three extra rows by their screens' access and the company's mode.
 */
export function digestPlan(
  access: Access,
  modules: Modules,
  standing: ApprovalStanding,
  appMode: AppMode,
  reminders: ReadonlySet<ReminderId> = new Set(),
): DigestPlan {
  const home = todayPlan(access, modules, standing, reminders);
  const keys = new Set<DigestKey>(DIGEST_HOME_KEYS.filter((k) => home.has(k)));
  let leaveHref = "/app/leave";
  // A line manager of any role decides step 1 from My team (slice U.5); a role with no Leave
  // pages (Finance) still gets the leave email today, so the digest must carry it.
  if (!keys.has("leave") && canAccessHref(access, "/app/team", modules)) {
    keys.add("leave");
    leaveHref = "/app/team?tab=leave";
  }
  if (
    hasAnyPack(access, CERTIFICATE_EDITORS) &&
    canAccessHref(access, "/app/people/certificates", modules)
  ) {
    keys.add("cert_expiring");
  }
  if (canAccessHref(access, "/app/stores", modules) && shownIn(appMode, "/app/stores")) {
    keys.add("low_stock");
  }
  if (
    hasAnyPack(access, ["owner", "super_admin", "hr"]) &&
    canAccessHref(access, "/app/people/probation", modules)
  ) {
    keys.add("probations");
  }
  return { keys, leaveHref };
}

const countsSchema = z.record(z.string(), z.number());

/** Where each key's count sits in the database function's answer. */
function num(counts: Record<string, number>, key: string): number | null {
  const value = counts[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Slice 4.5: a reminder with no count from the database (its pay day is far off) is no row. */
function reminderFacts(
  keys: ReadonlySet<DigestKey>,
  counts: Record<string, number>,
  window: PayPeriod | null,
): Partial<DigestFacts["home"]> {
  const of = (key: DigestKey, field: string) => (keys.has(key) ? num(counts, field) : null);
  const rota = of("remind_rota", "rota_unpublished");
  const hours = of("remind_hours", "hours_before_payday");
  const noRate = of("remind_pay", "pay_no_rate");
  const noBank = of("remind_pay", "pay_no_bank");
  return {
    remindRota: rota === null ? undefined : { count: rota, names: [] },
    remindHours:
      hours === null || !window
        ? undefined
        : {
            days: hours,
            payDate: window.payDate,
            href: `/app/timesheets?period=${window.start}`,
          },
    remindLeave: of("remind_leave", "leave_waiting") ?? undefined,
    remindContracts: of("remind_contracts", "contract_ending") ?? undefined,
    remindPay:
      noRate === null || noBank === null || !window
        ? undefined
        : { noRate, noBank, payDate: window.payDate },
  };
}

/** Turns the database function's answer into the digest's facts for the keys asked for. */
export function digestFacts(
  keys: ReadonlySet<DigestKey>,
  counts: Record<string, number>,
  previousPeriodStart: string,
  leaveHref: string,
  /** Slice 4.5: the pay period the "before pay day" reminders are about, inside the window. */
  window: PayPeriod | null = null,
): DigestFacts {
  const has = (key: DigestKey) => keys.has(key);
  const single = (key: DigestKey) => (has(key) ? num(counts, key) : undefined);
  let timesheets: DigestFacts["home"]["timesheets"];
  if (has("timesheets")) {
    const last = num(counts, "timesheets_last");
    const current = num(counts, "timesheets_this");
    timesheets =
      last === null || current === null
        ? null
        : {
            days: last + current,
            lastPeriodDays: last,
            href: last > 0 ? `/app/timesheets?period=${previousPeriodStart}` : "/app/timesheets",
          };
  }
  let certExpiring: DigestFacts["certExpiring"];
  if (has("cert_expiring")) {
    const expiring = num(counts, "cert_expiring");
    const expired = num(counts, "cert_expired");
    certExpiring = expiring === null || expired === null ? null : { expiring, expired };
  }
  // Slice 2.1: the database answers only for a company with Documents on, so no count is no row.
  const toCheck = has("staff_documents") ? num(counts, "documents_waiting") : null;
  const runningOut = has("staff_documents") ? num(counts, "documents_expiring") : null;
  const staffDocuments =
    toCheck === null || runningOut === null
      ? undefined
      : { waiting: toCheck, expiring: runningOut };
  // Slice 2.2a: signed or read since yesterday, not agreed to, and late.
  const late = has("letters") ? num(counts, "letters_late") : null;
  const declined = has("letters") ? num(counts, "letters_declined") : null;
  const paused = has("letters") ? num(counts, "letters_paused") : null;
  const answered = has("letters") ? num(counts, "letters_answered") : null;
  const letters =
    late === null || declined === null || paused === null || answered === null
      ? undefined
      : {
          late,
          declined,
          paused,
          answered,
          // Slice 2.2b: there only for an owner, a super admin and HR.
          offersAnswered: num(counts, "offers_answered") ?? 0,
          offersNoAnswer: num(counts, "offers_no_answer") ?? 0,
        };
  // Slice 2.4: with people who left, and what somebody says is wrong.
  const left = has("equipment") ? num(counts, "equipment_leavers") : null;
  const wrong = has("equipment") ? num(counts, "equipment_wrong") : null;
  const equipment = left === null || wrong === null ? undefined : { leavers: left, wrong };
  // Slice 2.3: their own late tasks.
  const listTasks = has("checklists") ? num(counts, "checklist_tasks") : null;
  const listPeople = has("checklists") ? num(counts, "checklist_people") : null;
  const checklists =
    listTasks === null || listPeople === null
      ? undefined
      : { tasks: listTasks, people: listPeople };
  return {
    home: {
      payRuns: single("pay_runs"),
      bankChanges: single("bank_changes"),
      companyBank: single("company_bank"),
      timesheets,
      leave: single("leave"),
      certificates: single("certificates"),
      staffDocuments,
      letters,
      equipment,
      checklists,
      handPayments: single("hand_payments"),
      workerInvites: single("worker_invites"),
      managerInvites: single("manager_invites"),
      overdueTasks: single("tasks"),
      ...reminderFacts(keys, counts, window),
    },
    leaveHref,
    certExpiring,
    lowStock: single("low_stock"),
    probations: single("probations"),
  };
}

/** The counts for one manager from the database (secret key, one call). */
async function readCounts(
  admin: Admin,
  company: DigestCompany,
  member: DigestMember,
  plan: DigestPlan,
  peopleViewers: readonly string[],
  window: PayPeriod | null,
): Promise<{ counts: Record<string, number>; previousPeriodStart: string }> {
  const current = periodFor(company.today, company.payCycleStartDay);
  const previous = periodFor(addDays(current.start, -1), company.payCycleStartDay);
  const yesterday = addDays(company.today, -1);
  const { data, error } = await admin.rpc("daily_digest_facts", {
    p_organisation_id: company.id,
    p_user_id: member.userId,
    p_keys: [...plan.keys],
    p_decides_all: hasAnyPack(member.access, ["owner", "admin", "ops_manager"]),
    p_prev_from: previous.start,
    p_prev_to: previous.end < yesterday ? previous.end : yesterday,
    p_cur_from: current.start,
    p_cur_to: yesterday,
    p_people_viewers: [...peopleViewers],
  });
  if (error) throw new Error(`Could not count for the morning email (${error.code})`);
  const parsed = countsSchema.safeParse(data);
  if (!parsed.success) throw new Error("Could not read the morning email counts");
  // Slice 4.5: the reminders' own counts, only for a manager with a reminder row. A company on
  // hold or a person no longer a manager answered `{}` above and gets none either.
  const reminderKeys = [...plan.keys].flatMap((k) =>
    k in REMINDER_ROWS ? [REMINDER_ROWS[k as keyof typeof REMINDER_ROWS]] : [],
  );
  if (reminderKeys.length === 0 || Object.keys(parsed.data).length === 0) {
    return { counts: parsed.data, previousPeriodStart: previous.start };
  }
  const reminded = await admin.rpc("reminder_digest_counts", {
    p_organisation_id: company.id,
    p_user_id: member.userId,
    p_keys: reminderKeys,
    p_decides_all: hasAnyPack(member.access, ["owner", "admin", "ops_manager"]),
    p_hours_from: window?.start,
    p_hours_to: window ? (window.end < yesterday ? window.end : yesterday) : undefined,
    p_pay_start: window?.start,
    p_pay_end: window?.end,
  });
  if (reminded.error) {
    // The rest of the email still goes; the reminders are on Home.
    console.error("home.daily_digest_reminders_failed:", reminded.error.code);
    return { counts: parsed.data, previousPeriodStart: previous.start };
  }
  const extra = countsSchema.safeParse(reminded.data);
  return {
    counts: { ...parsed.data, ...(extra.success ? extra.data : {}) },
    previousPeriodStart: previous.start,
  };
}

/** Managers who get the digest in one company: on, with a row to show, the first 20 by id. */
export function digestRecipients(
  members: readonly DigestMember[],
  company: Pick<DigestCompany, "modules" | "appMode" | "reminders">,
): { member: DigestMember; plan: DigestPlan }[] {
  return members
    .filter((m) => m.on)
    .map((member) => ({
      member,
      plan: digestPlan(
        member.access,
        company.modules,
        member.standing,
        company.appMode,
        company.reminders,
      ),
    }))
    .filter((r) => r.plan.keys.size > 0)
    .sort((a, b) => a.member.userId.localeCompare(b.member.userId))
    .slice(0, DIGEST_MAX_PER_COMPANY);
}

/**
 * The rows each manager's morning email carried, per company, for emails that really went in this
 * cron run. The old senders in the same run read it to decide whom to spare.
 */
export type DigestCoverage = Map<string, Map<string, Set<DigestKey>>>;

export function createDigestCoverage(): DigestCoverage {
  return new Map();
}

function noteCoverage(
  coverage: DigestCoverage,
  organisationId: string,
  userId: string,
  keys: readonly DigestKey[],
) {
  const company = coverage.get(organisationId) ?? new Map<string, Set<DigestKey>>();
  company.set(userId, new Set(keys));
  coverage.set(organisationId, company);
}

/** Of `userIds`, the managers with a recorded morning email for today (the claim rows). */
async function recordedToday(
  admin: Admin,
  organisationId: string,
  today: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  const byRef = new Map(userIds.map((u) => [digestRef(organisationId, today, u), u] as const));
  if (byRef.size === 0) return new Set();
  const { data, error } = await admin
    .from("manager_emails")
    .select("ref_id")
    .eq("organisation_id", organisationId)
    .eq("kind", "daily_digest")
    .in("ref_id", [...byRef.keys()]);
  if (error) throw new Error(`Could not read the morning emails (${error.code})`);
  return new Set(
    (data ?? []).flatMap((r) => {
      const user = byRef.get(r.ref_id);
      return user ? [user] : [];
    }),
  );
}

/**
 * Of `userIds` (managers of one company about to get a separate email of kind `replaced`), the
 * ones this email is skipped for, because the morning email really went to them with that email's
 * news in it. Everyone else keeps the separate email. Never spares on a guess: a read that fails,
 * a person not emailed, a row that wasn't in the email, or a send that failed all spare nobody.
 *
 * With `coverage` (the cron run's note of what the digest carried), that note decides, for any
 * kind. Without it, only the line manager's step-1 leave email can be spared, from today's
 * recorded claims (see the file's header); every other kind is sent.
 */
export async function usersCoveredByDigest(
  organisationId: string,
  userIds: readonly string[],
  replaced: ReplacedEmail,
  admin: Admin = createAdminSupabase({ channel: "system" }),
  coverage?: DigestCoverage,
  /** For `leave_step1`: the request's first day of leave (a request starting soon is never spared). */
  leaveStartDate?: string,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const key = DIGEST_REPLACES[replaced];
  if (coverage) {
    const company = coverage.get(organisationId);
    return new Set(userIds.filter((u) => company?.get(u)?.has(key) === true));
  }
  if (replaced !== "leave_step1") return new Set();
  try {
    const found = await readCompany(admin, organisationId);
    if (!found) return new Set();
    if (leaveStartDate && leaveStartDate <= addDays(found.company.today, URGENT_LEAVE_DAYS)) {
      return new Set();
    }
    const recorded = await recordedToday(admin, organisationId, found.company.today, userIds);
    if (recorded.size === 0) return new Set();
    const members = await loadDigestMembers(admin, organisationId, found.off);
    return new Set(
      digestRecipients(members, found.company)
        .filter((r) => recorded.has(r.member.userId) && r.plan.keys.has(key))
        .map((r) => r.member.userId),
    );
  } catch (error) {
    console.error(
      "home.daily_digest_cover_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return new Set();
  }
}

export interface DailyDigestResult {
  companies: number;
  emailed: number;
  skipped: number;
  failed: number;
  /** True when the run stopped starting companies for time. */
  outOfTime: boolean;
}

async function confirmedEmail(admin: Admin, userId: string): Promise<string | null> {
  const { data: user } = await admin.auth.admin.getUserById(userId);
  const to = user.user?.email;
  if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) return to;
  return null;
}

/** Company ids in the order this day's run takes them: spread by a hash so no company always waits. */
export function orderCompanies(ids: readonly string[], day: string): string[] {
  const key = (id: string) => createHash("sha256").update(`${day}|${id}`).digest("hex");
  return [...ids].sort((a, b) => key(a).localeCompare(key(b)));
}

export async function runDailyDigest(
  options: {
    startedAt?: number;
    now?: () => number;
    budgetMs?: number;
    /** Filled with what each email that went carried, for the old senders that run after. */
    coverage?: DigestCoverage;
  } = {},
): Promise<DailyDigestResult> {
  const now = options.now ?? Date.now;
  const startedAt = options.startedAt ?? now();
  const deadline = startedAt + (options.budgetMs ?? DIGEST_BUDGET_MS);
  const coverage = options.coverage;
  const platformCap = digestPlatformCap();
  const admin = createAdminSupabase({ channel: "system" });
  const result: DailyDigestResult = {
    companies: 0,
    emailed: 0,
    skipped: 0,
    failed: 0,
    outOfTime: false,
  };
  const appUrl = emailAppUrl();

  // Company ids, by key, in pages.
  const ids: string[] = [];
  for (let after: string | null = null; ids.length < MAX_COMPANIES;) {
    let query = admin.from("organisations").select("id").order("id").limit(PAGE);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(`Could not list companies (${error.code})`);
    const rows = data ?? [];
    ids.push(...rows.map((r) => r.id));
    if (rows.length < PAGE) break;
    after = rows[rows.length - 1]!.id;
  }

  for (const organisationId of orderCompanies(ids, new Date(now()).toISOString().slice(0, 10))) {
    if (now() >= deadline) {
      result.outOfTime = true;
      break;
    }
    try {
      const found = await readCompany(admin, organisationId);
      if (!found) continue;
      const { company } = found;
      // A suspended or banned company gets no morning email (review M2). A failed read stops
      // this company: the email is never sent on a guess.
      const hold = await admin.rpc("company_hold_of", { p_organisation_id: organisationId });
      if (hold.error) throw new Error(`Could not check the company (${hold.error.code})`);
      if (hold.data) continue;
      const members = await loadDigestMembers(admin, organisationId, found.off);
      const recipients = digestRecipients(members, company);
      if (recipients.length === 0) continue;
      result.companies += 1;
      // Who can see People, for the probations row (the old reminder's own filter).
      const peopleViewers = members
        .filter((m) => canSeeArea(m.access, "people"))
        .map((m) => m.userId);

      // Slice 4.5: the pay period the "before pay day" reminders speak about, once a company.
      const window = recipients.some(
        (r) => r.plan.keys.has("remind_hours") || r.plan.keys.has("remind_pay"),
      )
        ? await payWindow(
            admin,
            organisationId,
            company.today,
            company.payCycleStartDay,
            company.payDay ?? 25,
          ).catch(() => null)
        : null;

      for (const { member, plan } of recipients) {
        // The time limit is checked for each manager, not only each company (review L1): one
        // large company can't run past the route's limit. Who is left keeps the separate emails.
        if (now() >= deadline) {
          result.outOfTime = true;
          break;
        }
        try {
          const { counts, previousPeriodStart } = await readCounts(
            admin,
            company,
            member,
            plan,
            peopleViewers,
            window,
          );
          // `{}` is a person who isn't a manager of the company (any more) or a company on hold.
          if (Object.keys(counts).length === 0) {
            result.skipped += 1;
            continue;
          }
          const list = buildDigest(
            digestFacts(plan.keys, counts, previousPeriodStart, plan.leaveHref, window),
          );
          // Nothing waiting: no email. A count that couldn't be read is not "nothing waiting",
          // and the email still lists what it could.
          if (list.rows.length === 0) {
            result.skipped += 1;
            continue;
          }
          const to = await confirmedEmail(admin, member.userId);
          if (!to) {
            result.skipped += 1;
            continue;
          }
          const ref = digestRef(organisationId, company.today, member.userId);
          // Ask first, send, then record (review M1): a failed send never burns the claim.
          const ask = await admin.rpc("claim_daily_digest_email", {
            p_organisation_id: organisationId,
            p_ref_id: ref,
            p_record: false,
            p_platform_cap: platformCap,
          });
          if (ask.error) throw new Error(`Could not check the email limit (${ask.error.code})`);
          if (!ask.data) {
            result.skipped += 1;
            continue;
          }
          const name = emailDisplayName(company.name);
          const sent = await sendEmail({
            to,
            subject: digestSubject(list.rows.length, name),
            react: createElement(DailyDigestEmail, {
              organisationName: name,
              rows: list.rows.map((r) => ({
                figure: r.figure,
                title: r.title,
                sentence: r.sentence,
                href: `${appUrl}${r.action.href}`,
                label: r.action.label,
              })),
              homeUrl: `${appUrl}/app`,
              settingsUrl: `${appUrl}/app/settings/account?company=${organisationId}#morning-email`,
              appUrl,
              billing: !billingOff(member.access),
            }),
            tags: [{ name: "type", value: "daily_digest" }],
            idempotencyKey: `daily-digest/${ref}`,
          });
          // Only an email that went counts and spares the old ones (a skipped send, with no mail
          // service set up, did not go).
          if (sent.status !== "sent") {
            result.skipped += 1;
            continue;
          }
          result.emailed += 1;
          if (coverage) {
            noteCoverage(
              coverage,
              organisationId,
              member.userId,
              list.rows.map((r) => r.key),
            );
          }
          try {
            const recorded = await admin.rpc("claim_daily_digest_email", {
              p_organisation_id: organisationId,
              p_ref_id: ref,
              p_record: true,
              p_platform_cap: platformCap,
            });
            if (recorded.error || !recorded.data) {
              console.error("home.daily_digest_record_failed:", recorded.error?.code ?? "refused");
            }
          } catch (recordError) {
            console.error(
              "home.daily_digest_record_failed:",
              recordError instanceof Error ? recordError.name : "unknown",
            );
          }
        } catch (personError) {
          result.failed += 1;
          console.error(
            "home.daily_digest_email_failed:",
            personError instanceof Error ? personError.name : "unknown",
          );
        }
      }
    } catch (companyError) {
      result.failed += 1;
      console.error(
        "home.daily_digest_failed:",
        companyError instanceof Error ? companyError.name : "unknown",
      );
    }
  }
  return result;
}
