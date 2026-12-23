import "server-only";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { addDays, formatDate } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { planName } from "@/lib/subscriptions/plans";

/**
 * The sidebar's plan card (slice 9.4). Every manager sees the plan and, when the account is
 * read-only, that new work is paused (so a refusal is never a surprise). Money words (an invoice
 * due, the grace period) go only to owners and super admins, as the proposal says; billing readers
 * (owner, super admin, Finance) get the link to Settings > Your Metalira plan. Read through
 * `my_subscription_status`, the status only.
 */

const BANNER_ROLES = ["owner", "super_admin"] as const;
const READERS = ["owner", "super_admin", "finance"] as const;

export async function subscriptionCard(
  organisationId: string,
  access: Access,
): Promise<{ planName: string; caption?: string; href?: string }> {
  const supabase = await createServerSupabase();
  const [{ data }, hold] = await Promise.all([
    supabase.rpc("my_subscription_status", { p_organisation_id: organisationId }),
    supabase.rpc("my_company_hold", { p_organisation_id: organisationId }),
  ]);
  const row = data?.[0];
  if (!row) return { planName: "Trial" };
  // Slice AP.3: suspended by Metalira support (read-only, whatever the subscription says).
  if (hold.data === "suspend") {
    return {
      planName: planName(row.plan_code),
      caption: "Paused by Metalira support. New work is paused.",
    };
  }
  const href =
    hasAnyPack(access, READERS) && canSeeArea(access, "settings")
      ? "/app/settings/subscription"
      : undefined;
  const money = hasAnyPack(access, BANNER_ROLES);
  switch (row.status) {
    case "trialing":
      return {
        planName: "Trial",
        caption: `Complete plan until ${formatDate(addDays(row.trial_ends_on, -1))}.`,
        href,
      };
    case "read_only":
      if (row.plan_cancelled) {
        // Slice 11.16: a cancel that has ended. Not "until paid": there is nothing to pay yet.
        return {
          planName: "No plan",
          caption: money
            ? "Plan cancelled. Choose a plan to start again."
            : "Plan cancelled. New work is paused. Ask an owner.",
          href,
        };
      }
      return {
        planName: planName(row.plan_code),
        caption: money ? "Read-only until paid." : "New work is paused. Ask an owner.",
        href,
      };
    case "past_due":
    case "grace":
      return {
        planName: planName(row.plan_code),
        caption: money ? "Invoice due. Pay to keep full access." : undefined,
        href,
      };
    case "cancelled":
      return { planName: planName(row.plan_code), caption: "Account closed.", href };
    default:
      return { planName: planName(row.plan_code), href };
  }
}
