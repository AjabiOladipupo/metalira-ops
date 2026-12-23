import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { CHAT_REPORT_SUBJECT, ChatReportEmail } from "@/server/email/templates/chat-report";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice 14.6: tells the people who handle chat reports that one waits. Once a report, at most 5 reports a
 * company a day and 2 from one person (`claim_chat_report_email`, the secret key only), never the person
 * it is about nor the one who made it. No name, no words, no reason. Runs after the report is saved
 * and never undoes it; logs error names only. The one place here with the secret key: it asks
 * for people to email and reads no chat.
 */
export async function emailReport(reportId: string): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const { data, error } = await admin.rpc("claim_chat_report_email", { p_report_id: reportId });
    if (error) throw new Error(`claim ${error.code}`);
    await send(admin, data, `chat-report/${reportId}`);
  } catch (error) {
    console.error("chat.report_email_failed:", error instanceof Error ? error.name : "unknown");
  }
}

/** The hourly job: one email a company a day for the reports nobody was told of. Counts only. */
export async function emailReportsUntold(): Promise<{ told: number }> {
  const admin = createAdminSupabase();
  const { data, error } = await admin.rpc("claim_chat_report_catch_up");
  if (error) throw new Error(`Could not list untold chat reports (${error.code})`);
  const day = new Date().toISOString().slice(0, 10);
  return { told: await send(admin, data, `chat-reports-untold/${day}`) };
}

async function send(
  admin: ReturnType<typeof createAdminSupabase>,
  people: readonly { organisation_id: string; user_id: string }[],
  key: string,
): Promise<number> {
  const appUrl = emailAppUrl();
  let told = 0;
  for (const { organisation_id: organisationId, user_id: userId } of people) {
    try {
      const { data: org } = await admin
        .from("organisations")
        .select("name")
        .eq("id", organisationId)
        .maybeSingle();
      const { data: found } = await admin.auth.admin.getUserById(userId);
      const to = found.user?.email;
      if (!to || !found.user?.email_confirmed_at || !z.email().safeParse(to).success) continue;
      await sendEmail({
        to,
        subject: CHAT_REPORT_SUBJECT,
        react: createElement(ChatReportEmail, {
          organisationName: emailDisplayName(org?.name ?? null),
          reportsUrl: `${appUrl}/app/chat/reports`,
          appUrl,
        }),
        tags: [{ name: "type", value: "message_report" }],
        idempotencyKey: `${key}/${organisationId}/${userId}`,
      });
      told += 1;
    } catch (error) {
      // One person's address doesn't stop the others.
      console.error("chat.report_email_failed:", error instanceof Error ? error.name : "unknown");
    }
  }
  return told;
}
