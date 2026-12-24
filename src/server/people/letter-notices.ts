import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { INBOX_EMAIL_CAPS } from "@/lib/inbox";
import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import {
  LetterDeclinedEmail,
  letterDeclinedSubject,
} from "@/server/email/templates/letter-declined";
import { createAdminSupabase } from "@/server/supabase/admin";
import { emailWorkerNotice } from "@/server/workforce/notify";

import type { LetterNotice } from "./letters";

/**
 * Emails about letters (slice 2.2a). The database already added each person's inbox item. An email says
 * only that something waits in the app: never the letter's name, what it says, a person's name or an
 * amount, and it carries no file. Within the shared caps for emails; the notice in the app is always there.
 */
const WORDS = {
  sent: {
    kind: "letter",
    title: "You have a letter to read",
    body: "Sign in to the app to open it.",
  },
  reminder: {
    kind: "letter_reminder",
    title: "A letter is waiting for you",
    body: "Sign in to the app to open it and answer it.",
  },
} as const;

/** How many people one run looks at: the day's email caps are far below it. */
const MOST = 200;

export async function emailLetterNotices(
  notices: readonly LetterNotice[],
  which: keyof typeof WORDS,
): Promise<number> {
  let emailed = 0;
  const full = new Set<string>();
  for (const n of notices.slice(0, MOST)) {
    if (full.has(n.organisationId)) continue;
    try {
      const sent = await emailWorkerNotice(
        { organisationId: n.organisationId, workerId: n.workerId },
        n.itemId,
        { ...WORDS[which], link: "/m/letters" },
      );
      if (sent === "sent") emailed += 1;
      // The day's emails are used up: nobody after this one gets one today.
      if (sent === "skipped_cap") full.add(n.organisationId);
    } catch (error) {
      console.error("letters.email_failed:", error instanceof Error ? error.name : "unknown");
    }
  }
  return emailed;
}

/** The notices of what was just sent, newest first, for the emails after a send. */
export async function emailNewLetters(organisationId: string, count: number): Promise<number> {
  const { data, error } = await createAdminSupabase({ channel: "system" })
    .from("letters")
    .select("worker_id, inbox_item_id, workers!inner ( email )")
    .eq("organisation_id", organisationId)
    .eq("status", "sent")
    .not("workers.email", "is", null)
    .gt("sent_at", new Date(Date.now() - 10 * 60_000).toISOString())
    .order("sent_at", { ascending: false })
    .limit(Math.min(count, MOST));
  if (error) {
    console.error("letters.email_list_failed:", error.code);
    return 0;
  }
  return emailLetterNotices(
    data.map((l) => ({ organisationId, workerId: l.worker_id, itemId: l.inbox_item_id })),
    "sent",
  );
}

/** Tells whoever sent a letter, at once, that somebody doesn't agree to it. */
export async function emailLetterDeclined(organisationId: string, letterId: string): Promise<void> {
  try {
    const admin = createAdminSupabase({ channel: "system" });
    const { data: letter, error } = await admin
      .from("letters")
      .select("id, sent_by, organisations ( name )")
      .eq("organisation_id", organisationId)
      .eq("id", letterId)
      .eq("status", "declined")
      .maybeSingle();
    if (error) throw new Error(error.code);
    if (!letter) return;
    // Still a manager of the company: somebody who left it is told nothing.
    const { data: member } = await admin
      .from("memberships")
      .select("id, role")
      .eq("organisation_id", organisationId)
      .eq("user_id", letter.sent_by)
      .maybeSingle();
    if (!member || member.role === "worker") return;
    const { data: user } = await admin.auth.admin.getUserById(letter.sent_by);
    const to = user.user?.email;
    if (!to || !user.user?.email_confirmed_at || !z.email().safeParse(to).success) return;
    const claim = await admin.rpc("claim_manager_email", {
      p_organisation_id: organisationId,
      p_kind: "letter_declined",
      p_ref_id: letterId,
      p_recipients: 1,
      p_org_cap: INBOX_EMAIL_CAPS.perCompany,
      p_global_cap: INBOX_EMAIL_CAPS.overall,
    });
    if (claim.error) throw new Error(claim.error.code);
    if (!claim.data) return;
    const appUrl = emailAppUrl();
    await sendEmail({
      to,
      subject: letterDeclinedSubject(),
      react: createElement(LetterDeclinedEmail, {
        organisationName: emailDisplayName(letter.organisations?.name ?? null),
        lettersUrl: `${appUrl}/app/people/letters?list=declined`,
        appUrl,
      }),
      tags: [{ name: "type", value: "letter_declined" }],
      idempotencyKey: `letter-declined/${letterId}`,
    });
  } catch (error) {
    console.error(
      "letters.declined_email_failed:",
      error instanceof Error ? error.name : "unknown",
    );
  }
}
