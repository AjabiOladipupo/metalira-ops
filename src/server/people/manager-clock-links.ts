import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  ManagerClockLinkEmail,
  ManagerClockLinkOwnerEmail,
  managerClockLinkOwnerSubject,
  managerClockLinkSubject,
  soleOwnerSelfLinkSubject,
} from "@/server/email/templates/manager-clock-link";
import { SOLE_OWNER_LINK_STATES, type SoleOwnerLinkOption } from "@/lib/sole-owner-link";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Manager clock-in links (slice MC.1, owner decisions 5 Dec 2026).
 *
 * A manager who is also an employee clocks in from their normal manager login once it is linked
 * to their own employee record:
 * - an owner, super admin, HR or admin starts the link on the employee page, only when a manager
 *   login in the company signs in with the record's email (public.start_manager_clock_link);
 * - the manager accepts it once, from their own session, on My time > link
 *   (public.accept_manager_clock_link sets memberships.worker_id; roles and packs never change);
 * - the starters cancel a link still waiting, and the manager may decline it;
 * - an owner or super admin unlinks it, never their own, and never on a day with punches.
 *
 * Every rule is the database's (MLMC1 to MLMC9); these specs add the role, area and Zod checks
 * at the boundary. Each row change is audited by the database's triggers. The email to the
 * manager goes once per link, inside the shared manager email caps (kind `manager_clock_link`).
 */

type Client = SupabaseClient<Database>;

/** Start and cancel a link (owner decision 1). */
export const MANAGER_CLOCK_LINK_STARTERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/** Unlink (owner decision 1): owner or super admin, on screen only. */
export const MANAGER_CLOCK_LINK_UNLINKERS = [
  "owner",
  "super_admin",
] as const satisfies readonly ManagerRole[];

const FAILED = "That wasn't saved. Try again in a minute.";

/** The database's refusals as plain sentences (never its own message). */
export const MANAGER_CLOCK_LINK_REFUSALS: Readonly<Record<string, string>> = {
  MLMC1: "Your role can't change clock-in links.",
  MLMC2: "No manager login in this company signs in with this employee's email.",
  MLMC3: "This employee already has a login of their own.",
  MLMC4: "That manager login is already linked, or has a link waiting.",
  MLMC5: "This employee has left, so their record can't be linked.",
  MLMC6: "You can't link or unlink your own login. Ask another owner, HR or admin.",
  MLMC7: "This link isn't waiting any more. Refresh the page.",
  MLMC8: "They clocked in or out today, or are still clocked in. Unlink tomorrow.",
  MLMCA: "This record was asked to link 3 times today. Try again tomorrow.",
  MLMCB: "This employee record is new or its email changed in the last 7 days. Link it after that.",
  MLMCC: "The person who asked can't link logins any more. Ask HR to start it again.",
  MLMCD: "Clock-in links are made on screen, not through Lira.",
  MLMCE: "Only an owner can link or unlink an owner's or super admin's login.",
  MLMCF: "That manager login's email changed in the last 7 days. Link it after that.",
  // Slice MC.3: the sole owner's one-step link to their own record.
  MLMCG:
    "Your company has more than one owner. Ask another owner to link your login on your employee page.",
  MLMCH: "Enter your password again to link your own record.",
  MLMCI:
    "Your password was reset or changed, or you signed in with an emailed link, in the last 14 days. Link your record after that.",
  // Review fix L3 (5 Dec 2026): FP.3's other solo closures.
  MLMCJ:
    "An owner, super admin or finance user was removed or given another role in the last 30 days. Link your record after that.",
  MLMCK:
    "A bank account change was cancelled from an emailed link in the last 30 days. Link your record after that.",
  MLMCL:
    "You became an owner of this company less than 7 days ago. Link your record after that.",
  // Review fix L1: more than one record uses the owner's sign-in email.
  MLMCM:
    "More than one employee record uses the email you sign in with. Change the email on the one that isn't yours.",
};

function fromDbError(error: PostgrestError): never {
  const message = error.code ? MANAGER_CLOCK_LINK_REFUSALS[error.code] : undefined;
  if (error.code === "MLMC1" || error.code === "MLMCE" || error.code === "42501") {
    throw new MutationError("forbidden", message ?? MANAGER_CLOCK_LINK_REFUSALS.MLMC1!);
  }
  // Slice MC.3: a sign-in that isn't fresh shows on the password field.
  if (error.code === "MLMCH" && message) {
    throw new MutationError("invalid", message, { password: message });
  }
  if (message) throw new MutationError("invalid", message);
  if (error.code?.startsWith("MLAR")) {
    throw new MutationError("forbidden", "Your role doesn't show People.");
  }
  throw new Error(`Database refused the clock-in link (${error.code ?? "unknown"})`);
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export const workerLinkSchema = z.object({
  workerId: z.uuid({ error: FAILED }),
});

export const linkIdSchema = z.object({
  linkId: z.uuid({ error: FAILED }),
});

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

/** "Let <name> clock in with their manager login", on the employee page. */
export const startManagerClockLinkSpec: MutationSpec<
  typeof workerLinkSchema,
  { linkId: string; expiresAt: string }
> = {
  schema: workerLinkSchema,
  roles: MANAGER_CLOCK_LINK_STARTERS,
  module: "people",
  area: "people",
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase.rpc("start_manager_clock_link", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
    });
    if (error) fromDbError(error);
    const parsed = z.object({ link_id: z.uuid(), expires_at: z.string() }).parse(row);
    return { linkId: parsed.link_id, expiresAt: parsed.expires_at };
  },
};

/** Cancel a link still waiting (the starters, on the employee page). */
export const cancelManagerClockLinkSpec: MutationSpec<typeof linkIdSchema, void> = {
  schema: linkIdSchema,
  roles: MANAGER_CLOCK_LINK_STARTERS,
  module: "people",
  area: "people",
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_manager_clock_link", {
      p_organisation_id: organisationId,
      p_link_id: data.linkId,
    });
    if (error) fromDbError(error);
  },
};

/** Unlink (owner or super admin): the record goes back to having no login. */
export const unlinkManagerClockLinkSpec: MutationSpec<typeof workerLinkSchema, void> = {
  schema: workerLinkSchema,
  roles: MANAGER_CLOCK_LINK_UNLINKERS,
  module: "people",
  area: "people",
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("unlink_manager_clock_link", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
    });
    if (error) fromDbError(error);
  },
};

/**
 * The manager accepts a link waiting for them. Any manager may call it: the database accepts only
 * the link's own manager, on the membership it names, in the link's company (which may not be
 * the company active in the app). No area: a person's own clock-in belongs to none.
 */
export const acceptManagerClockLinkSpec: MutationSpec<
  typeof linkIdSchema,
  { organisationId: string; workerId: string }
> = {
  schema: linkIdSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, data }) => {
    const { data: row, error } = await supabase.rpc("accept_manager_clock_link", {
      p_link_id: data.linkId,
    });
    if (error) fromDbError(error);
    const parsed = z.object({ organisation_id: z.uuid(), worker_id: z.uuid() }).parse(row);
    return { organisationId: parsed.organisation_id, workerId: parsed.worker_id };
  },
};

/** The manager declines a link waiting for them (in whichever company it is). */
export const declineManagerClockLinkSpec: MutationSpec<typeof linkIdSchema, void> = {
  schema: linkIdSchema,
  roles: MANAGER_ROLES,
  area: null,
  run: async ({ supabase, data }) => {
    // Their own link, read under RLS (a manager reads only the links naming them, whatever their
    // role shows); the database checks it again.
    const { data: link, error: readError } = await supabase
      .from("manager_clock_links")
      .select("organisation_id")
      .eq("id", data.linkId)
      .maybeSingle();
    if (readError) throw new Error(`Could not read the link (${readError.code})`);
    if (!link) throw new MutationError("invalid", MANAGER_CLOCK_LINK_REFUSALS.MLMC7!);
    const { error } = await supabase.rpc("cancel_manager_clock_link", {
      p_organisation_id: link.organisation_id,
      p_link_id: data.linkId,
    });
    if (error) fromDbError(error);
  },
};

/**
 * Slice MC.3 (owner, 5 Dec 2026): the company's only owner links their own login to their own
 * employee record in one step. Owner only; the database also wants exactly one owner (MLMCG), a
 * password typed in the last 5 minutes (MLMCH, FP.3's fresh sign-in) and no password reset or
 * emailed sign-in link in the last 14 days (MLMCI), plus every MC.1 rule on the record. Run with
 * the client that has just signed in again (manager-clock-link-actions.ts). No area: a person's
 * own record belongs to none, as accepting a link.
 */
export const linkOwnRecordSoleOwnerSpec: MutationSpec<
  typeof workerLinkSchema,
  { linkId: string; workerId: string; ownPayRates: number; ownOpenAdjustments: number }
> = {
  schema: workerLinkSchema,
  roles: ["owner"],
  area: null,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase.rpc("link_own_clock_record_sole_owner", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
    });
    if (error) fromDbError(error);
    const parsed = z
      .object({
        link_id: z.uuid(),
        worker_id: z.uuid(),
        own_pay_rates: z.number().int().nonnegative().optional(),
        own_open_adjustments: z.number().int().nonnegative().optional(),
      })
      .parse(row);
    return {
      linkId: parsed.link_id,
      workerId: parsed.worker_id,
      ownPayRates: parsed.own_pay_rates ?? 0,
      ownOpenAdjustments: parsed.own_open_adjustments ?? 0,
    };
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const soleOwnerOptionSchema = z.object({
  state: z.enum(SOLE_OWNER_LINK_STATES),
  worker_id: z.uuid().optional(),
  worker_name: z.string().nullable().optional(),
  staff_id: z.string().nullable().optional(),
  other_deciders: z.number().int().nonnegative().optional(),
});

/** Reads the database's answer; null when it isn't one. */
export function parseSoleOwnerLinkOption(data: unknown): SoleOwnerLinkOption | null {
  const parsed = soleOwnerOptionSchema.safeParse(data);
  if (!parsed.success) return null;
  return {
    state: parsed.data.state,
    workerId: parsed.data.worker_id ?? null,
    workerName: parsed.data.worker_name ?? null,
    staffId: parsed.data.staff_id ?? null,
    otherDeciders: parsed.data.other_deciders ?? null,
  };
}

/**
 * Slice MC.3: whether the signed-in owner may link their own record in one step, for which record
 * (name and staff ID), and if not, why. Null for anyone who isn't an owner of the company, or
 * when it can't be read.
 */
export async function loadSoleOwnerLinkOption(
  supabase: Client,
  organisationId: string,
): Promise<SoleOwnerLinkOption | null> {
  const { data, error } = await supabase.rpc("sole_owner_clock_link_option", {
    p_organisation_id: organisationId,
  });
  if (error || data === null) return null;
  return parseSoleOwnerLinkOption(data);
}

export const MANAGER_CLOCK_LINK_STATES = [
  "linked",
  "pending",
  "eligible",
  "no_match",
  "has_login",
  "manager_linked",
  "self",
  "ended",
] as const;

export type ManagerClockLinkStateName = (typeof MANAGER_CLOCK_LINK_STATES)[number];

const stateSchema = z.object({
  state: z.enum(MANAGER_CLOCK_LINK_STATES),
  link_id: z.uuid().optional(),
  manager_name: z.string().nullable().optional(),
  expires_at: z.string().optional(),
  accepted_at: z.string().nullable().optional(),
  self: z.boolean().optional(),
});

export interface ManagerClockLinkState {
  state: ManagerClockLinkStateName;
  linkId: string | null;
  managerName: string | null;
  expiresAt: string | null;
  acceptedAt: string | null;
  /** The link names the viewer's own login. */
  self: boolean;
}

/**
 * The employee page's view of one record's link, for owner, super admin, admin and HR (who see
 * People). Null when the record wasn't found.
 */
export async function loadManagerClockLinkState(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<ManagerClockLinkState | null> {
  const { data, error } = await supabase.rpc("manager_clock_link_state", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
  });
  if (error) throw new Error(`Could not read the clock-in link (${error.code})`);
  if (data === null) return null;
  const parsed = stateSchema.parse(data);
  return {
    state: parsed.state,
    linkId: parsed.link_id ?? null,
    managerName: parsed.manager_name ?? null,
    expiresAt: parsed.expires_at ?? null,
    acceptedAt: parsed.accepted_at ?? null,
    self: parsed.self ?? parsed.state === "self",
  };
}

const myLinkSchema = z.object({
  id: z.uuid(),
  organisation_id: z.uuid(),
  organisation_name: z.string(),
  worker_name: z.string(),
  staff_id: z.string().nullable(),
  requested_by_name: z.string().nullable(),
  requested_at: z.string(),
  expires_at: z.string(),
});

export interface MyManagerClockLink {
  id: string;
  organisationId: string;
  organisationName: string;
  workerName: string;
  staffId: string | null;
  requestedByName: string | null;
  requestedAt: string;
  expiresAt: string;
}

/** The links waiting for the signed-in manager, in every company, newest first. */
export async function loadMyManagerClockLinks(supabase: Client): Promise<MyManagerClockLink[]> {
  const { data, error } = await supabase.rpc("my_manager_clock_links");
  if (error) throw new Error(`Could not read your links (${error.code})`);
  return z
    .array(myLinkSchema)
    .parse(data ?? [])
    .map((r) => ({
      id: r.id,
      organisationId: r.organisation_id,
      organisationName: r.organisation_name,
      workerName: r.worker_name,
      staffId: r.staff_id,
      requestedByName: r.requested_by_name,
      requestedAt: r.requested_at,
      expiresAt: r.expires_at,
    }));
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

const emailFactsSchema = z.object({
  link_id: z.uuid(),
  organisation_id: z.uuid(),
  organisation_name: z.string().nullable(),
  manager_user_id: z.uuid(),
  manager_name: z.string().nullable(),
  requested_by_name: z.string().nullable(),
  expires_at: z.string(),
});

/** The day a link's 14 days end, in Lagos ("19 Dec 2026"). */
export function linkExpiryDay(expiresAt: string): string {
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(expiresAt));
  return formatDate(day);
}

/**
 * Emails the manager a link to accept, once per link, inside the shared manager email caps. Runs
 * after the start is saved (from `after()`), with the secret key because the manager's address
 * lives in Supabase Auth; every fact comes from the saved link, never from input. Returns whether
 * it was sent. Never undoes anything; logs error names and codes only.
 */
export async function emailManagerClockLink(linkId: string): Promise<boolean> {
  try {
    z.uuid().parse(linkId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin.rpc("manager_clock_link_email", { p_link_id: linkId });
    if (error) throw new Error(`Could not read the link (${error.code})`);
    if (data === null) return false;
    const facts = emailFactsSchema.parse(data);

    const { data: user } = await admin.auth.admin.getUserById(facts.manager_user_id);
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) return false;

    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: facts.organisation_id,
      p_kind: "manager_clock_link",
      p_ref_id: facts.link_id,
      p_recipients: 1,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
    if (!claim.data) return false;

    const appUrl = emailAppUrl();
    const organisationName = emailDisplayName(facts.organisation_name);
    await sendEmail({
      to,
      subject: managerClockLinkSubject(organisationName),
      react: createElement(ManagerClockLinkEmail, {
        organisationName,
        managerName: emailDisplayName(facts.manager_name),
        requestedByName: emailDisplayName(facts.requested_by_name),
        expiresOn: linkExpiryDay(facts.expires_at),
        linkUrl: `${appUrl}/app/my-time/link`,
        appUrl,
      }),
      tags: [{ name: "type", value: "manager_clock_link" }],
      idempotencyKey: `manager-clock-link/${facts.link_id}`,
    });
    return true;
  } catch (error) {
    console.error(
      "people.manager_clock_link_email_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return false;
  }
}

const ownerNoticeSchema = z.object({
  link_id: z.uuid(),
  organisation_id: z.uuid(),
  organisation_name: z.string().nullable(),
  manager_name: z.string().nullable(),
  manager_role: z.enum(["owner", "super_admin"]),
  worker_id: z.uuid(),
  worker_name: z.string().nullable(),
  staff_id: z.string().nullable(),
  // Slice MC.3: the sole owner linked their own login in one step.
  self_linked: z.boolean().optional(),
  // Review fix L2: only this user gets the self-link wording.
  manager_user_id: z.uuid().optional(),
  // Money review L1: pay items on the record that the linked manager made themselves.
  own_pay_rates: z.number().int().nonnegative().optional(),
  own_open_adjustments: z.number().int().nonnegative().optional(),
  owner_user_ids: z.array(z.uuid()),
});

/**
 * Review fix L2: true only when the link was the manager's own one-step link and this recipient is
 * that manager. Any other owner, or a notice without the manager's user id, gets MC.1's wording.
 */
export function selfLinkWordingFor(
  facts: { self_linked?: boolean; manager_user_id?: string },
  recipientUserId: string,
): boolean {
  return (
    facts.self_linked === true &&
    facts.manager_user_id !== undefined &&
    facts.manager_user_id === recipientUserId
  );
}

/** The owners one notice goes to at most (the shared caps take 1 to 10 recipients). */
const OWNER_NOTICE_LIMIT = 10;

/**
 * Security review M2: once an owner's or super admin's login accepts a link, every owner is
 * emailed (up to 10), once per link (slice MC.3: the sole owner's own one-step link too), inside the shared manager email caps. Runs from `after()`
 * with the secret key (addresses live in Supabase Auth); every fact comes from the saved link.
 * Any other link sends nothing. Returns how many emails went out; logs error names only.
 */
export async function emailOwnersOfLinkedOwner(linkId: string): Promise<number> {
  try {
    z.uuid().parse(linkId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data, error } = await admin.rpc("manager_clock_link_owner_notice", {
      p_link_id: linkId,
    });
    if (error) throw new Error(`Could not read the link (${error.code})`);
    if (data === null) return 0;
    const facts = ownerNoticeSchema.parse(data);

    const recipients: { to: string; userId: string }[] = [];
    for (const userId of facts.owner_user_ids.slice(0, OWNER_NOTICE_LIMIT)) {
      const { data: user } = await admin.auth.admin.getUserById(userId);
      const to = user.user?.email;
      if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success) {
        recipients.push({ to, userId });
      }
    }
    if (recipients.length === 0) return 0;

    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: facts.organisation_id,
      p_kind: "manager_clock_link_owner",
      p_ref_id: facts.link_id,
      p_recipients: recipients.length,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
    if (!claim.data) return 0;

    const appUrl = emailAppUrl();
    const organisationName = emailDisplayName(facts.organisation_name);
    let sent = 0;
    for (const { to, userId } of recipients) {
      // Review fix L2: the self-link wording ("your login") only for the owner who linked; every
      // other owner gets MC.1's wording, which names the manager.
      const selfLinked = selfLinkWordingFor(facts, userId);
      await sendEmail({
        to,
        subject: selfLinked
          ? soleOwnerSelfLinkSubject(organisationName)
          : managerClockLinkOwnerSubject(organisationName),
        react: createElement(ManagerClockLinkOwnerEmail, {
          organisationName,
          managerName: emailDisplayName(facts.manager_name),
          roleLabel: facts.manager_role === "owner" ? "an owner" : "a super admin",
          workerName: emailDisplayName(facts.worker_name),
          staffId: facts.staff_id,
          selfLinked,
          ownPayRates: facts.own_pay_rates ?? 0,
          ownOpenAdjustments: facts.own_open_adjustments ?? 0,
          workerUrl: `${appUrl}/app/people/${facts.worker_id}`,
          appUrl,
        }),
        tags: [{ name: "type", value: "manager_clock_link_owner" }],
        idempotencyKey: `manager-clock-link-owner/${facts.link_id}/${sent}`,
      });
      sent += 1;
    }
    return sent;
  } catch (error) {
    console.error(
      "people.manager_clock_link_owner_email_failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return 0;
  }
}
