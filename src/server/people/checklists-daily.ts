import "server-only";

import { createHash } from "node:crypto";

import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  ChecklistTasksEmail,
  checklistTasksSubject,
} from "@/server/email/templates/checklist-tasks";
import { createAdminSupabase } from "@/server/supabase/admin";

const answerSchema = z.object({
  repaired: z.number(),
  started: z.number(),
  caught_up: z.number(),
  closed: z.number(),
  failed: z.number(),
  more: z.boolean(),
});
const tellSchema = z.array(
  z.object({
    user_id: z.uuid(),
    tasks: z.number(),
    people: z.number(),
    lists: z.array(z.uuid()),
  }),
);
type Tell = z.output<typeof tellSchema>[number];

export interface ChecklistsDailyResult {
  /** Lists the database couldn't start when somebody was added or ended, started now (System health counts them). */
  repaired: number;
  /** Lists left for the morning because many people were added or ended at once. */
  started: number;
  caughtUp: number;
  closed: number;
  failed: number;
  emailed: number;
}

/** At most this many calls for one company: 100 people's lists each. */
const MOST_CALLS = 25;
const COMPANIES = 500;

/**
 * Checklists' own morning job, 05:40 (slice 2.3). Company by company, in calls of a second or two so that
 * nobody waits for one: the database puts lists right and closes old ones. Then each manager named on new
 * lists gets one email for all of theirs, and is marked as told once it went. Stops at `deadline`;
 * the next day takes what is left.
 */
export async function runChecklistsDaily(deadline: number): Promise<ChecklistsDailyResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const result = { repaired: 0, started: 0, caughtUp: 0, closed: 0, failed: 0, emailed: 0 };
  let after: string | undefined;
  while (Date.now() < deadline) {
    const { data: companies, error } = await admin.rpc("checklists_companies", {
      p_after: after,
      p_limit: COMPANIES,
    });
    if (error) throw new Error(`Could not list the companies with checklists (${error.code})`);
    for (const organisationId of companies ?? []) {
      if (Date.now() >= deadline) break;
      let ok = true;
      for (let i = 0; i < MOST_CALLS && (i === 0 || Date.now() < deadline); i += 1) {
        const { data, error: failed } = await admin.rpc("checklists_daily", {
          p_organisation_id: organisationId,
        });
        if (failed) {
          // One company's trouble never stops the next one's.
          console.error("checklists.company_failed:", failed.code);
          result.failed += 1;
          ok = false;
          break;
        }
        const day = answerSchema.parse(data);
        result.repaired += day.repaired;
        result.started += day.started;
        result.caughtUp += day.caught_up;
        result.closed += day.closed;
        result.failed += day.failed;
        if (!day.more) break;
      }
      if (!ok || Date.now() >= deadline) continue;
      const { data: tell, error: unread } = await admin.rpc("checklists_to_tell", {
        p_organisation_id: organisationId,
      });
      if (unread) {
        console.error("checklists.to_tell_failed:", unread.code);
        result.failed += 1;
        continue;
      }
      for (const n of tellSchema.parse(tell)) {
        if (Date.now() >= deadline) break;
        const outcome = await emailTasks(admin, organisationId, n);
        if (outcome === "sent") result.emailed += 1;
        if (outcome === "later") continue;
        // Only now, so an email that didn't go is tried again tomorrow.
        const { error: unmarked } = await admin.rpc("checklists_told", {
          p_organisation_id: organisationId,
          p_user_id: n.user_id,
          p_checklist_ids: n.lists,
        });
        if (unmarked) console.error("checklists.told_failed:", unmarked.code);
      }
    }
    if ((companies ?? []).length < COMPANIES) break;
    after = companies!.at(-1);
  }
  return result;
}

/**
 * The same news on the same day has the same reference, so two runs at once send one email. The day is in
 * it because a reference is claimed once for good: an email that didn't go is tried again tomorrow.
 */
export function tellRef(
  organisationId: string,
  n: Pick<Tell, "user_id" | "lists">,
  now = new Date(),
) {
  const h = createHash("sha256")
    .update(
      [organisationId, n.user_id, now.toISOString().slice(0, 10), ...[...n.lists].sort()].join("/"),
    )
    .digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function emailTasks(
  admin: ReturnType<typeof createAdminSupabase>,
  organisationId: string,
  n: Tell,
): Promise<"sent" | "nowhere" | "later"> {
  try {
    const ref = tellRef(organisationId, n);
    const { data: user, error: unread } = await admin.auth.admin.getUserById(n.user_id);
    if (unread && unread.status !== 404) throw new Error("user");
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) {
      // No address to write to: there is nothing to try again.
      return "nowhere";
    }
    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: organisationId,
      p_kind: "checklist_tasks",
      p_ref_id: ref,
      p_recipients: 1,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(claim.error.code);
    // The day's emails are used up.
    if (!claim.data) return "later";
    const { data: org } = await admin
      .from("organisations")
      .select("name")
      .eq("id", organisationId)
      .maybeSingle();
    const appUrl = emailAppUrl();
    const sent = await sendEmail({
      to,
      subject: checklistTasksSubject(n.tasks),
      react: createElement(ChecklistTasksEmail, {
        organisationName: emailDisplayName(org?.name ?? null),
        tasks: n.tasks,
        people: n.people,
        listUrl: `${appUrl}/app/people/checklists?list=mine`,
        appUrl,
      }),
      tags: [{ name: "type", value: "checklist_tasks" }],
      idempotencyKey: `checklist-tasks/${ref}`,
    });
    return sent.status === "sent" ? "sent" : "later";
  } catch (error) {
    console.error("checklists.email_failed:", error instanceof Error ? error.name : "unknown");
    return "later";
  }
}
