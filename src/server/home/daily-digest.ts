import "server-only";

import { createHash } from "node:crypto";
import { createElement } from "react";
import { z } from "zod";

import { accessFromRole, hasAnyPack, type Access, type AppArea } from "@/lib/access";
import { companyAreasOff } from "@/lib/admin/modules";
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
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { canAccessHref } from "@/lib/nav";
import type { Modules } from "@/lib/modules";
import { isRole } from "@/lib/roles";
import { periodFor } from "@/lib/timesheets/minutes";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { DailyDigestEmail } from "@/server/email/templates/daily-digest";
import { createAdminSupabase } from "@/server/supabase/admin";

import { MANAGER_PACKS } from "./email-preference";
import { approvalStanding, todayPlan, type ApprovalStanding } from "./today";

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
 * Caps: one `public.claim_manager_email` a person and day (kind `daily_digest`, a reference made
 * from the company, the day and the person), passed the digest's own ceilings (`DIGEST_CAPS`: 20
 * a company and 60 overall in 24 hours, counted with every other manager and worker email). They
 * sit below the shared ceilings (30 and 80), so the morning emails can never use the last 10
 * and 20 places a day: approval, security and incident emails always have room. A company with
 * more managers than that gets the digest for the first 20 by id; the rest keep their separate
 * emails (a manager is spared an email only when the digest really goes to them, see
 * `usersCoveredByDigest`).
 *
 * Logs counts and error names only.
 */

type Admin = ReturnType<typeof createAdminSupabase>;

/** The digest's own ceilings inside the shared email caps: they leave 10 and 20 for the rest. */
export const DIGEST_CAPS = { perCompany: 20, overall: 60 } as const satisfies Record<
  keyof typeof INBOX_EMAIL_CAPS,
  number
>;

/** Managers emailed in one company in a day (the same as the per-company ceiling). */
export const DIGEST_MAX_PER_COMPANY = DIGEST_CAPS.perCompany;

const MAX_COMPANIES = 2000;
const PAGE = 500;
/** No new company is started this long after the cron run began (the route allows 60 s). */
export const DIGEST_BUDGET_MS = 50_000;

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
  "id, name, timezone, pay_cycle_start_day, shifts_enabled, people_enabled, payroll_enabled, projects_enabled, revenue_enabled, costs_enabled, stores_enabled, app_mode" as const;

type CompanyRow = {
  id: string;
  name: string;
  timezone: string;
  pay_cycle_start_day: number;
  shifts_enabled: boolean;
  people_enabled: boolean;
  payroll_enabled: boolean;
  projects_enabled: boolean;
  revenue_enabled: boolean;
  costs_enabled: boolean;
  stores_enabled: boolean;
  app_mode: string;
};

function companyOf(row: CompanyRow): DigestCompany {
  return {
    id: row.id,
    name: row.name,
    today: todayIn(row.timezone || "Africa/Lagos"),
    payCycleStartDay: row.pay_cycle_start_day,
    modules: {
      shifts: row.shifts_enabled,
      people: row.people_enabled,
      payroll: row.payroll_enabled,
    },
    appMode: appModeOf(row.app_mode),
  };
}

/** The areas a company has switched off, as the session builds a member's access with them. */
function areasOff(row: CompanyRow): AppArea[] {
  return companyAreasOff(row);
}

async function readCompany(
  admin: Admin,
  organisationId: string,
): Promise<{ company: DigestCompany; off: AppArea[] } | null> {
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
  off: readonly AppArea[],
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
          [...off],
        )
      : accessFromRole(m.role, undefined, [...off]);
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
): DigestPlan {
  const home = todayPlan(access, modules, standing);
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

/** Turns the database function's answer into the digest's facts for the keys asked for. */
export function digestFacts(
  keys: ReadonlySet<DigestKey>,
  counts: Record<string, number>,
  previousPeriodStart: string,
  leaveHref: string,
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
  return {
    home: {
      payRuns: single("pay_runs"),
      bankChanges: single("bank_changes"),
      companyBank: single("company_bank"),
      timesheets,
      leave: single("leave"),
      certificates: single("certificates"),
      workerInvites: single("worker_invites"),
      managerInvites: single("manager_invites"),
      overdueTasks: single("tasks"),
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
  });
  if (error) throw new Error(`Could not count for the morning email (${error.code})`);
  const parsed = countsSchema.safeParse(data);
  if (!parsed.success) throw new Error("Could not read the morning email counts");
  return { counts: parsed.data, previousPeriodStart: previous.start };
}

/** Managers who get the digest in one company: on, with a row to show, the first 20 by id. */
export function digestRecipients(
  members: readonly DigestMember[],
  company: Pick<DigestCompany, "modules" | "appMode">,
): { member: DigestMember; plan: DigestPlan }[] {
  return members
    .filter((m) => m.on)
    .map((member) => ({
      member,
      plan: digestPlan(member.access, company.modules, member.standing, company.appMode),
    }))
    .filter((r) => r.plan.keys.size > 0)
    .sort((a, b) => a.member.userId.localeCompare(b.member.userId))
    .slice(0, DIGEST_MAX_PER_COMPANY);
}

/**
 * Of `userIds` (managers of one company about to get a separate email of kind `replaced`), the
 * ones the morning email really goes to and carries that email's news for: the email is skipped
 * for them. Everyone else keeps the separate email. Fails open: a read that fails spares nobody.
 */
export async function usersCoveredByDigest(
  organisationId: string,
  userIds: readonly string[],
  replaced: ReplacedEmail,
  admin: Admin = createAdminSupabase({ channel: "system" }),
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  try {
    const found = await readCompany(admin, organisationId);
    if (!found) return new Set();
    const members = await loadDigestMembers(admin, organisationId, found.off);
    const key = DIGEST_REPLACES[replaced];
    const wanted = new Set(userIds);
    return new Set(
      digestRecipients(members, found.company)
        .filter((r) => wanted.has(r.member.userId) && r.plan.keys.has(key))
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
  options: { startedAt?: number; now?: () => number; budgetMs?: number } = {},
): Promise<DailyDigestResult> {
  const now = options.now ?? Date.now;
  const startedAt = options.startedAt ?? now();
  const deadline = startedAt + (options.budgetMs ?? DIGEST_BUDGET_MS);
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
      const members = await loadDigestMembers(admin, organisationId, found.off);
      const recipients = digestRecipients(members, company);
      if (recipients.length === 0) continue;
      result.companies += 1;

      for (const { member, plan } of recipients) {
        try {
          const { counts, previousPeriodStart } = await readCounts(admin, company, member, plan);
          // `{}` is a person who isn't a manager of the company (any more) or a banned company.
          if (Object.keys(counts).length === 0) {
            result.skipped += 1;
            continue;
          }
          const list = buildDigest(
            digestFacts(plan.keys, counts, previousPeriodStart, plan.leaveHref),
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
          const claim = await admin.rpc("claim_manager_email", {
            p_organisation_id: organisationId,
            p_kind: "daily_digest",
            p_ref_id: ref,
            p_recipients: 1,
            p_org_cap: DIGEST_CAPS.perCompany,
            p_global_cap: DIGEST_CAPS.overall,
          });
          if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
          if (!claim.data) {
            result.skipped += 1;
            continue;
          }
          const name = emailDisplayName(company.name);
          await sendEmail({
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
              settingsUrl: `${appUrl}/app/settings/account`,
              appUrl,
            }),
            tags: [{ name: "type", value: "daily_digest" }],
            idempotencyKey: `daily-digest/${ref}`,
          });
          result.emailed += 1;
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
