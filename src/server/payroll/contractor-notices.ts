import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  ContractorAccountEmail,
  contractorAccountSubject,
} from "@/server/email/templates/contractor-account";
import { recipientsSeeingArea } from "@/server/identity/area-members";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Emails owners and confirmed Finance when a contractor's bank account is entered and again when it
 * is approved (slice 3.10). Runs after the change is saved (from `after()`), with the secret key
 * because manager addresses live in Supabase Auth; the change is read back by id. Never to the person
 * who did it. Inside the shared manager email caps. Never undoes anything; logs error names only.
 */
const MAX_RECIPIENTS = 5;

export async function notifyContractorAccount(
  organisationId: string,
  changeId: string,
  event: "requested" | "approved",
): Promise<number> {
  try {
    z.uuid().parse(organisationId);
    z.uuid().parse(changeId);
    const admin = createAdminSupabase({ channel: "system" });
    const { data: change, error } = await admin
      .from("contractor_bank_changes")
      .select("contractor_id, account_number_last4, status, requested_by, decided_by")
      .eq("organisation_id", organisationId)
      .eq("id", changeId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the account (${error.code})`);
    if (!change || change.status !== (event === "requested" ? "pending" : "approved")) return 0;
    const actor = event === "requested" ? change.requested_by : change.decided_by!;
    const [contractor, org, members, profile] = await Promise.all([
      admin
        .from("contractors")
        .select("name")
        .eq("organisation_id", organisationId)
        .eq("id", change.contractor_id)
        .single(),
      admin.from("organisations").select("name").eq("id", organisationId).single(),
      admin
        .from("memberships")
        .select("user_id, packs, payroll_approver_confirmed_at")
        .eq("organisation_id", organisationId)
        .overlaps("packs", ["owner", "super_admin", "finance"])
        .order("created_at"),
      admin.from("profiles").select("full_name").eq("user_id", actor).maybeSingle(),
    ]);
    if (contractor.error)
      throw new Error(`Could not read the contractor (${contractor.error.code})`);
    if (members.error) throw new Error(`Could not read the members (${members.error.code})`);
    const approvers = members.data
      .filter(
        (m) =>
          m.packs?.some((p) => p === "owner" || p === "super_admin") ||
          m.payroll_approver_confirmed_at,
      )
      .map((m) => m.user_id)
      .filter((id) => id !== actor);
    const users = (
      await recipientsSeeingArea(admin, organisationId, "payroll", [...new Set(approvers)])
    ).slice(0, MAX_RECIPIENTS);
    const addresses: string[] = [];
    for (const userId of users) {
      const { data: user } = await admin.auth.admin.getUserById(userId);
      const to = user.user?.email;
      if (to && user.user?.email_confirmed_at && z.email().safeParse(to).success)
        addresses.push(to);
    }
    if (addresses.length === 0) return 0;

    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: organisationId,
      p_kind: `contractor_account_${event}`,
      p_ref_id: changeId,
      p_recipients: addresses.length,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(`Could not check the email caps (${claim.error.code})`);
    if (!claim.data) return 0;

    const appUrl = emailAppUrl();
    const contractorName = emailDisplayName(contractor.data.name) ?? "a contractor";
    let sent = 0;
    for (const [i, to] of addresses.entries()) {
      try {
        await sendEmail({
          to,
          subject: contractorAccountSubject(event, contractorName),
          react: createElement(ContractorAccountEmail, {
            event,
            organisationName: emailDisplayName(org.data?.name ?? null),
            contractorName,
            actorName: emailDisplayName(profile.data?.full_name ?? null),
            last4: change.account_number_last4,
            contractorUrl: `${appUrl}/app/payroll/contractors/${change.contractor_id}`,
            appUrl,
          }),
          tags: [{ name: "type", value: `contractor_account_${event}` }],
          idempotencyKey: `contractor-account-${event}/${changeId}/${i}`,
        });
        sent += 1;
      } catch (e) {
        console.error("contractors.account_email_failed:", e instanceof Error ? e.name : "unknown");
      }
    }
    return sent;
  } catch (e) {
    console.error("contractors.account_notice_failed:", e instanceof Error ? e.name : "unknown");
    return 0;
  }
}
