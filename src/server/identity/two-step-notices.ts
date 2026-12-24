import "server-only";

import { formatDateTime } from "@/lib/dates";
import { errorSummary } from "@/lib/observability/scrub";
import { sendTwoStepEmail, type TwoStepEmailInput } from "@/server/email/two-step";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice 2.6a: who hears about a change to somebody's two-step sign-in. The person always; the owners of
 * their companies when it was reset or locked, and when support's 3 days start. A link goes to the person only.
 * Sent after the change is saved; best effort, never throws. True: the person's own email went (review N7).
 */
export async function notifyTwoStep(
  kind: TwoStepEmailInput["kind"],
  userId: string,
  eventId: string,
  options: { owners?: boolean; at?: string; link?: string } = {},
): Promise<boolean> {
  let personTold = false;
  try {
    const { data, error } = await createAdminSupabase().rpc("two_step_people", {
      p_user_id: userId,
    });
    if (error) throw new Error(error.code);
    for (const person of data ?? []) {
      if (!person.is_person && !options.owners) continue;
      try {
        const sent = await sendTwoStepEmail({
          kind,
          to: person.email,
          toPerson: person.is_person,
          personName: person.person_name,
          eventId,
          at: options.at,
          link: person.is_person ? options.link : undefined,
        });
        if (person.is_person) personTold = sent.status === "sent";
      } catch (sendError) {
        console.error("identity.two_step_email_failed:", errorSummary(sendError));
      }
    }
  } catch (error) {
    console.error("identity.two_step_notice_failed:", errorSummary(error));
  }
  return personTold;
}

/** Phone apps added or removed that nobody was told about, however it was done. */
export async function sendTwoStepDeviceNotices(): Promise<number> {
  try {
    const { data, error } = await createAdminSupabase().rpc("two_step_device_notices");
    if (error) throw new Error(error.code);
    for (const event of data ?? []) {
      await notifyTwoStep(
        event.kind === "added" ? "device_added" : "device_removed",
        event.user_id,
        event.event_id,
      );
    }
    return (data ?? []).length;
  } catch (error) {
    console.error("identity.two_step_device_notices_failed:", errorSummary(error));
    return 0;
  }
}

/** The rule now asks less of people: every owner of the company hears (review L3). */
export async function notifyRuleRelaxed(organisationId: string, eventId: string): Promise<void> {
  try {
    const { data, error } = await createAdminSupabase().rpc("two_step_owner_emails", {
      p_organisation_id: organisationId,
    });
    if (error) throw new Error(error.code);
    for (const to of data ?? []) {
      await sendTwoStepEmail({
        kind: "rule_relaxed",
        to,
        toPerson: false,
        personName: "",
        eventId,
      });
    }
  } catch (error) {
    console.error("identity.two_step_rule_notice_failed:", errorSummary(error));
  }
}

/** Locks nobody was told about yet; the database hands each out once, one a login a day. */
export async function sendTwoStepLockNotices(): Promise<number> {
  try {
    const { data, error } = await createAdminSupabase().rpc("two_step_lock_notices");
    if (error) throw new Error(error.code);
    for (const lock of data ?? []) {
      await notifyTwoStep("locked", lock.user_id, lock.lock_id, {
        owners: true,
        at: formatDateTime(lock.locked_until),
      });
    }
    return (data ?? []).length;
  } catch (error) {
    console.error("identity.two_step_lock_notices_failed:", errorSummary(error));
    return 0;
  }
}
