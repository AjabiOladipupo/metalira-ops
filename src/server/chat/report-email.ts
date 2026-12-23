import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "@/server/email/config";
import { sendEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { CHAT_REPORT_SUBJECT, ChatReportEmail } from "@/server/email/templates/chat-report";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice 14.6: tells the people who handle chat reports that one waits. Once a report and at most 5 reports
 * a company a day (`claim_chat_report_email`, the secret key only), never the person it is about nor
 * the one who made it. No name, no words, no reason. Runs after the report is saved and never undoes
 * it; logs error names only. The one place here with the secret key: it asks
 * for people to email and reads no chat.
 */
export async function emailReport(reportId: string): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const { data, error } = await admin.rpc("claim_chat_report_email", { p_report_id: reportId });
    if (error) throw new Error(`claim ${error.code}`);
    const organisationId = data[0]?.organisation_id;
    if (!organisationId) return;
    const { data: org } = await admin
      .from("organisations")
      .select("name")
      .eq("id", organisationId)
      .maybeSingle();
    const appUrl = emailAppUrl();
    for (const [i, { user_id: userId }] of data.entries()) {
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
        idempotencyKey: `chat-report/${reportId}/${i}`,
      });
    }
  } catch (error) {
    console.error("chat.report_email_failed:", error instanceof Error ? error.name : "unknown");
  }
}
