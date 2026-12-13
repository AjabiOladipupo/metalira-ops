import { z } from "zod";

import { ADMIN_ROLES } from "@/lib/admin/roles";
import { fullNameSchema } from "@/server/identity/names";
import { newPasswordSchema } from "@/server/identity/schemas";

/** Slice AP.1: the admin portal's form input, parsed at the server boundary. */

export const adminEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, "Enter an email address")
  .max(320, "Email address must be 320 characters or fewer")
  .pipe(z.email("Enter a valid email address"));

const password = z.string().min(1, "Enter your password").max(72, "Use 72 characters or fewer");
const code = z
  .string()
  .trim()
  .regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app");
const role = z.enum(ADMIN_ROLES, { message: "Choose a role" });
/** A join link's token: 32 bytes, base64url. */
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const adminSignInSchema = z.object({ email: adminEmailSchema, password });
export const adminJoinSignInSchema = z.object({ token, password });
export const adminJoinCreateSchema = z.object({
  token,
  fullName: fullNameSchema,
  password: newPasswordSchema,
});
export const adminTotpEnrolSchema = z.object({ factorId: z.uuid(), code });
export const adminTotpCodeSchema = z.object({ code });
export const adminAddSchema = z.object({ email: adminEmailSchema, role });
export const adminChangeRoleSchema = z.object({ userId: z.uuid(), role });
export const adminRemoveSchema = z.object({ userId: z.uuid() });
export const adminRequestSchema = z.object({ requestId: z.uuid() });
export const adminInviteIdSchema = z.object({ inviteId: z.uuid() });
