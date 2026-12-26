import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { formatNaira, toKobo } from "@/lib/money";
import { describeOwnerChange, isOwnerChangeKind } from "@/lib/owners";
import { ROLE_LABELS, isRole } from "@/lib/roles";
import { emailDisplayName, sendOwnerChangeEmail } from "@/server/email/team";
import type { OwnerChangeEvent } from "@/server/email/templates/owner-change";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Owner-change emails (slice 1.13): every owner change, and every request, rejection and
 * withdrawal, emails all owners of the company with a confirmed address, plus the owner removed
 * or demoted (they are no longer an owner once it is done). Reads with the secret key: owners'
 * addresses live in Supabase Auth. Names that look like a web address are left out
 * (emailDisplayName). Addresses are never logged; failures are logged by error name only.
 * Sent with `after()` from the actions, so the change never waits for email.
 */

type Admin = SupabaseClient<Database>;

export interface OwnerNoticeDeps {
  admin: Admin;
  send: typeof sendOwnerChangeEmail;
}

function logFailure(what: string, error: unknown) {
  console.error(`owners.${what}:`, error instanceof Error ? error.name : "unknown");
}

/**
 * The owner's confirmed address, or null when they have none (nothing to send). A failed read
 * throws, so the caller counts it as a failed send and retries (CR.2 review L1).
 */
async function confirmedEmail(admin: Admin, userId: string): Promise<string | null> {
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error) throw new Error(`Could not read the address: ${error.name}`);
  const user = data.user;
  return user?.email && user.email_confirmed_at ? user.email : null;
}

/** Per-recipient bookkeeping for a recorded notice: who already got it, and marking who did. */
interface RecipientLedger {
  skip: ReadonlySet<string>;
  sent: (recipientId: string) => Promise<void>;
}

async function ownerIds(admin: Admin, organisationId: string): Promise<string[]> {
  const { data, error } = await admin
    .from("memberships")
    .select("user_id")
    .eq("organisation_id", organisationId)
    .eq("role", "owner");
  if (error) throw new Error(`Could not read owners: ${error.code}`);
  return (data ?? []).map((m) => m.user_id);
}

async function nameOf(admin: Admin, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data } = await admin
    .from("profiles")
    .select("full_name")
    .eq("user_id", userId)
    .maybeSingle();
  return emailDisplayName(data?.full_name?.trim() || null);
}

async function sendAll(
  deps: OwnerNoticeDeps,
  recipients: Iterable<string>,
  build: (to: string, recipientId: string) => Parameters<typeof sendOwnerChangeEmail>[0],
  failures?: { count: number },
  ledger?: RecipientLedger,
): Promise<number> {
  let sent = 0;
  for (const recipientId of new Set(recipients)) {
    if (ledger?.skip.has(recipientId)) continue;
    try {
      const to = await confirmedEmail(deps.admin, recipientId);
      if (!to) continue;
      const result = await deps.send(build(to, recipientId));
      if (result.status === "sent") {
        sent += 1;
        await ledger?.sent(recipientId);
      } else if (failures) {
        // Not sent (no email key configured): a retrying sweep tries again within its 7 days
        // rather than marking the row done (re-review L-3).
        failures.count += 1;
      }
    } catch (error) {
      logFailure("notice_failed", error);
      if (failures) failures.count += 1;
    }
  }
  return sent;
}

/** Emails the owners about one owner change request and what happened to it. Never throws. */
export async function notifyOwnerChange(
  changeId: string,
  event: Exclude<OwnerChangeEvent, "joined">,
  actorId: string,
  deps?: Partial<OwnerNoticeDeps>,
): Promise<number> {
  try {
    const all: OwnerNoticeDeps = {
      admin: deps?.admin ?? createAdminSupabase(),
      send: deps?.send ?? sendOwnerChangeEmail,
    };
    const { data: change, error } = await all.admin
      .from("owner_changes")
      .select(
        "id, organisation_id, kind, target_user_id, invite_email, new_role, requested_by, single_owner",
      )
      .eq("id", changeId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the change: ${error.code}`);
    if (!change || !isOwnerChangeKind(change.kind)) return 0;

    const { data: org } = await all.admin
      .from("organisations")
      .select("name")
      .eq("id", change.organisation_id)
      .maybeSingle();
    if (!org) return 0;

    const [targetName, requesterName, actorName] = await Promise.all([
      nameOf(all.admin, change.target_user_id),
      nameOf(all.admin, change.requested_by),
      nameOf(all.admin, actorId),
    ]);
    // An invited address is never shown in the email: the owners check it in Team settings.
    const summary =
      change.kind === "invite"
        ? "Invite someone as an owner (check the address in Team settings before approving)"
        : describeOwnerChange({
            kind: change.kind,
            targetName,
            inviteEmail: null,
            newRoleLabel:
              change.new_role && isRole(change.new_role) ? ROLE_LABELS[change.new_role] : null,
            requesterName,
            selfDemotion: change.kind === "demote" && change.target_user_id === change.requested_by,
          });

    const recipients = await ownerIds(all.admin, change.organisation_id);
    // A removed or demoted owner hears about it too, though they are no longer an owner.
    if (change.target_user_id && (change.kind === "remove" || change.kind === "demote")) {
      recipients.push(change.target_user_id);
    }
    return await sendAll(all, recipients, (to, recipientId) => ({
      to,
      idempotencyKey: `owner-change/${change.id}/${event}/${recipientId}`,
      organisationName: org.name,
      event,
      summary,
      actorName,
      singleOwner: change.single_owner,
    }));
  } catch (error) {
    logFailure("notice_failed", error);
    return 0;
  }
}

/** Emails the owners that someone accepted an owner invite and is now an owner. Never throws. */
export async function notifyOwnerJoined(
  organisationId: string,
  newOwnerId: string,
  deps?: Partial<OwnerNoticeDeps>,
): Promise<number> {
  try {
    const all: OwnerNoticeDeps = {
      admin: deps?.admin ?? createAdminSupabase(),
      send: deps?.send ?? sendOwnerChangeEmail,
    };
    const { data: org } = await all.admin
      .from("organisations")
      .select("name")
      .eq("id", organisationId)
      .maybeSingle();
    if (!org) return 0;
    const actorName = await nameOf(all.admin, newOwnerId);
    return await sendAll(all, await ownerIds(all.admin, organisationId), (to, recipientId) => ({
      to,
      idempotencyKey: `owner-joined/${organisationId}/${newOwnerId}/${recipientId}`,
      organisationName: org.name,
      event: "joined",
      summary: "A new owner joined",
      actorName,
      singleOwner: false,
    }));
  } catch (error) {
    logFailure("notice_failed", error);
    return 0;
  }
}

/**
 * Sensitive grants every owner hears about: admin, finance and HR (owner decision, 19 Nov 2026)
 * and super admin (CR.2, 3 Dec 2026). Super admins are not emailed; only owners are.
 */
const OWNER_GRANTED = new Set(["super_admin", "admin", "finance", "hr"]);

/**
 * Emails every owner that a member is now a super admin or has the admin, finance or HR role
 * (an invite accepted, or a role change), since those roles approve bank account and
 * bank-detail changes. Only for those grants; never throws. `eventId` keys the send as
 * role-given/<eventId>/<pack>/<recipient> (one notice per grant, pack and recipient).
 */
export async function notifyOwnerGrantedRole(
  organisationId: string,
  memberUserId: string,
  role: string,
  actorId: string | null,
  eventId: string,
  deps?: Partial<OwnerNoticeDeps>,
  failures?: { count: number },
  needsPayrollConfirmation = false,
  ledger?: RecipientLedger,
): Promise<number> {
  if (!OWNER_GRANTED.has(role) || !isRole(role)) return 0;
  try {
    const all: OwnerNoticeDeps = {
      admin: deps?.admin ?? createAdminSupabase(),
      send: deps?.send ?? sendOwnerChangeEmail,
    };
    const { data: org, error: orgError } = await all.admin
      .from("organisations")
      .select("name")
      .eq("id", organisationId)
      .maybeSingle();
    // A failed read is a failed send (retried); only a company that isn't there sends nothing.
    if (orgError) throw new Error(`Could not read the company: ${orgError.code}`);
    if (!org) return 0;
    const [memberName, actorName] = await Promise.all([
      nameOf(all.admin, memberUserId),
      nameOf(all.admin, actorId),
    ]);
    const summary = `${memberName ?? "A team member"} is now ${ROLE_LABELS[role]}`;
    return await sendAll(
      all,
      await ownerIds(all.admin, organisationId),
      (to, recipientId) => ({
        to,
        idempotencyKey: `role-given/${eventId}/${role}/${recipientId}`,
        organisationName: org.name,
        event: "role_given",
        summary,
        actorName,
        singleOwner: false,
        needsPayrollConfirmation: (role === "finance" || role === "hr") && needsPayrollConfirmation,
      }),
      failures,
      ledger,
    );
  } catch (error) {
    logFailure("notice_failed", error);
    if (failures) failures.count += 1;
    return 0;
  }
}

/**
 * Sends every sensitive grant the database recorded (public.role_grant_notices, written by a
 * trigger on memberships whatever path made the change; CR.2 review M1), for one company or
 * (null, cron only) all of them. Each row is keyed by its id, each owner emailed is recorded
 * on the row (a retry skips them), and the row is marked sent once every owner's email went; a
 * failed send or a failed read of an address or the company is retried for 7 days. Never
 * throws; returns emails sent.
 */
export async function sendRoleGrantNotices(
  organisationId: string | null,
  deps?: Partial<OwnerNoticeDeps>,
): Promise<number> {
  let sent = 0;
  try {
    const admin = deps?.admin ?? createAdminSupabase();
    const { data: due, error } = await admin.rpc("role_grant_notices_due", {
      p_organisation_id: organisationId as string,
    });
    if (error) throw new Error(`Could not read grant notices: ${error.code}`);
    for (const row of due ?? []) {
      const failures = { count: 0 };
      sent += await notifyOwnerGrantedRole(
        row.organisation_id,
        row.member_user_id,
        row.pack,
        row.actor_id,
        row.id,
        { ...deps, admin },
        failures,
        row.needs_payroll_confirmation,
        {
          // Owners already emailed for this row aren't emailed again on a retry (review L2).
          skip: new Set(row.sent_to ?? []),
          sent: async (recipientId) => {
            const { error: markError } = await admin.rpc("mark_role_grant_notice_recipient", {
              p_id: row.id,
              p_recipient: recipientId,
            });
            if (markError) throw new Error(`Could not mark the owner emailed: ${markError.code}`);
          },
        },
      );
      if (failures.count > 0) continue;
      const { error: markError } = await admin.rpc("mark_role_grant_notice_sent", { p_id: row.id });
      if (markError) logFailure("grant_notice_mark_failed", markError);
    }
  } catch (error) {
    logFailure("grant_notices_failed", error);
  }
  return sent;
}

/** "Leave now also needs an HR approver, for more than 5 days." */
function describeStep(
  row: {
    kind: string;
    enabled: boolean;
    approver_role: string | null;
    over_days: number | null;
    over_kobo: number | null;
  },
  person: string | null,
): string {
  const what = row.kind === "leave" ? "Leave" : "Expense claims";
  if (!row.enabled) return `${what}: the extra approval step is off.`;
  const who =
    row.approver_role && isRole(row.approver_role)
      ? `the ${ROLE_LABELS[row.approver_role]} role`
      : (person ?? "a named manager");
  const size =
    row.over_days !== null
      ? ` for requests over ${row.over_days} days`
      : row.over_kobo !== null
        ? ` for claims over ${formatNaira(toKobo(row.over_kobo))}`
        : " for every request";
  return `${what}: an extra approval by ${who}${size}.`;
}

/**
 * Slice 4.2a: emails every owner about each change to the extra approval step not yet told, and
 * marks it. The action sends straight after saving; the daily job retries for 7 days. Never throws.
 */
export async function sendApprovalStepNotices(deps?: Partial<OwnerNoticeDeps>): Promise<number> {
  let sent = 0;
  try {
    const all: OwnerNoticeDeps = {
      admin: deps?.admin ?? createAdminSupabase(),
      send: deps?.send ?? sendOwnerChangeEmail,
    };
    const { data: due, error } = await all.admin
      .from("approval_extra_steps")
      .select(
        "id, organisation_id, kind, enabled, approver_role, approver_membership_id, over_days, over_kobo, set_by",
      )
      .is("notified_at", null)
      .gt("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString())
      .order("created_at")
      .limit(100);
    if (error) throw new Error(`Could not read approval changes: ${error.code}`);
    for (const row of due ?? []) {
      const failures = { count: 0 };
      try {
        const { data: org, error: orgError } = await all.admin
          .from("organisations")
          .select("name")
          .eq("id", row.organisation_id)
          .single();
        if (orgError) throw new Error(`Could not read the company: ${orgError.code}`);
        const member = row.approver_membership_id
          ? await all.admin
              .from("memberships")
              .select("user_id")
              .eq("id", row.approver_membership_id)
              .maybeSingle()
          : null;
        const [actorName, person] = await Promise.all([
          nameOf(all.admin, row.set_by),
          nameOf(all.admin, member?.data?.user_id ?? null),
        ]);
        sent += await sendAll(
          all,
          await ownerIds(all.admin, row.organisation_id),
          (to, recipientId) => ({
            to,
            idempotencyKey: `approval-steps/${row.id}/${recipientId}`,
            organisationName: org.name,
            event: "approval_steps",
            summary: describeStep(row, person),
            actorName,
            singleOwner: false,
          }),
          failures,
        );
      } catch (error) {
        logFailure("approval_step_notice_failed", error);
        continue;
      }
      if (failures.count > 0) continue;
      const { error: markError } = await all.admin
        .from("approval_extra_steps")
        .update({ notified_at: new Date().toISOString() })
        .eq("id", row.id);
      if (markError) logFailure("approval_step_mark_failed", markError);
    }
  } catch (error) {
    logFailure("approval_step_notices_failed", error);
  }
  return sent;
}

/**
 * Slice 4.3c: emails every owner about each change to a manager's branches not yet told. The
 * database marks the membership when the limit is changed, by the screen or directly. The action
 * sends straight after saving; the daily job retries for 7 days. Never throws.
 */
export async function sendBranchLimitNotices(deps?: Partial<OwnerNoticeDeps>): Promise<number> {
  let sent = 0;
  try {
    const all: OwnerNoticeDeps = {
      admin: deps?.admin ?? createAdminSupabase(),
      send: deps?.send ?? sendOwnerChangeEmail,
    };
    const { data: due, error } = await all.admin
      .from("memberships")
      .select("id, organisation_id, user_id, branch_limited, branch_notice_at, branch_notice_by")
      .gt("branch_notice_at", new Date(Date.now() - 7 * 86_400_000).toISOString())
      .order("branch_notice_at")
      .limit(100);
    if (error) throw new Error(`Could not read branch limit changes: ${error.code}`);
    for (const row of due ?? []) {
      const failures = { count: 0 };
      const changedAt = row.branch_notice_at;
      if (!changedAt) continue;
      try {
        const [org, branches] = await Promise.all([
          all.admin.from("organisations").select("name").eq("id", row.organisation_id).single(),
          all.admin.from("manager_branches").select("site_id").eq("membership_id", row.id),
        ]);
        if (org.error) throw new Error(`Could not read the company: ${org.error.code}`);
        if (branches.error) throw new Error(`Could not read branches: ${branches.error.code}`);
        const sites = await all.admin
          .from("sites")
          .select("name")
          .eq("organisation_id", row.organisation_id)
          .in(
            "id",
            (branches.data ?? []).map((b) => b.site_id),
          )
          .order("name");
        if (sites.error) throw new Error(`Could not read branches: ${sites.error.code}`);
        const [person, actorName] = await Promise.all([
          nameOf(all.admin, row.user_id),
          nameOf(all.admin, row.branch_notice_by),
        ]);
        const who = person ?? "A manager";
        const places = (sites.data ?? [])
          .map((s) => emailDisplayName(s.name) ?? "a branch")
          .join(", ");
        const summary = (
          row.branch_limited
            ? `${who} now sees only: ${places || "no branch"}.`
            : `${who} now sees the whole company again.`
        ).slice(0, 400);
        sent += await sendAll(
          all,
          await ownerIds(all.admin, row.organisation_id),
          (to, recipientId) => ({
            to,
            idempotencyKey: `branch-limit/${row.id}/${Date.parse(changedAt)}/${recipientId}`,
            organisationName: org.data.name,
            event: "branch_limit",
            summary,
            actorName,
            singleOwner: false,
          }),
          failures,
        );
      } catch (error) {
        logFailure("branch_limit_notice_failed", error);
        continue;
      }
      if (failures.count > 0) continue;
      // A later change keeps its own mark.
      const { error: markError } = await all.admin
        .from("memberships")
        .update({ branch_notice_at: null })
        .eq("id", row.id)
        .eq("branch_notice_at", changedAt);
      if (markError) logFailure("branch_limit_mark_failed", markError);
    }
  } catch (error) {
    logFailure("branch_limit_notices_failed", error);
  }
  return sent;
}
