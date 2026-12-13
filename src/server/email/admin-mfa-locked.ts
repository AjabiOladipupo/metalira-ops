import "server-only";

import { createHash } from "node:crypto";

import { createElement } from "react";
import { z } from "zod";

import { emailAppUrl } from "./config";
import { sendEmail, type SendEmailResult } from "./send";
import { AdminMfaLockedEmail, adminMfaLockedSubject } from "./templates/admin-mfa-locked";

const schema = z.object({
  to: z.email(),
  lockId: z.uuid(),
  lockedEmail: z.email(),
  until: z.string().min(1).max(40),
});

/** Slice AP.1 (review M2): one email an owner admin a lock; the lock and recipient make the key. */
export async function sendAdminMfaLockedEmail(
  input: z.input<typeof schema>,
): Promise<SendEmailResult> {
  const data = schema.parse(input);
  return sendEmail({
    to: data.to,
    subject: adminMfaLockedSubject,
    react: createElement(AdminMfaLockedEmail, {
      lockedEmail: data.lockedEmail,
      until: data.until,
      appUrl: emailAppUrl(),
    }),
    tags: [{ name: "type", value: "admin_mfa_locked" }],
    idempotencyKey: `admin-mfa-locked/${data.lockId}/${createHash("sha256").update(data.to).digest("hex").slice(0, 16)}`,
  });
}
