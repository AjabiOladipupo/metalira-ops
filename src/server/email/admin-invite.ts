import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { sendEmail, type SendEmailResult } from "./send";
import { AdminInviteEmail, adminInviteSubject } from "./templates/admin-invite";

/**
 * Slice AP.1: the admin portal invite. The invite id and the token's hash prefix make the
 * idempotency key, so a retry of one link never sends twice and a resend (a new token) does.
 */
const adminInviteSchema = z.object({
  to: z.email(),
  inviteId: z.uuid(),
  tokenHashPrefix: z.string().regex(/^[0-9a-f]{16}$/),
  roleLabel: z.string().min(1).max(40),
  joinUrl: z.url(),
  expires: z.string().min(1).max(40),
});

export async function sendAdminInviteEmail(
  input: z.input<typeof adminInviteSchema>,
): Promise<SendEmailResult> {
  const data = adminInviteSchema.parse(input);
  return sendEmail({
    to: data.to,
    subject: adminInviteSubject,
    react: createElement(AdminInviteEmail, {
      roleLabel: data.roleLabel,
      joinUrl: data.joinUrl,
      expires: data.expires,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "admin_invite" }],
    idempotencyKey: `admin-invite/${data.inviteId}/${data.tokenHashPrefix}`,
  });
}
