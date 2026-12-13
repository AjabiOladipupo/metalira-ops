import { z } from "zod";

import {
  COMPANY_LABELS,
  CUSTOM_LABEL_PATTERN,
  PLATFORM_MODULE_IDS,
  PROVISION_MODULE_IDS,
  provisionModulesProblem,
} from "@/lib/admin/modules";
import { ADMIN_ROLES } from "@/lib/admin/roles";
import { PLAN_CODES } from "@/lib/subscriptions/plans";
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
export const adminSignInSchema = z.object({ email: adminEmailSchema, password });
export const adminJoinSignInSchema = z.object({ password });
export const adminJoinCreateSchema = z.object({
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

// ---------------------------------------------------------------------------------------------
// Slice AP.3: actions on a company
// ---------------------------------------------------------------------------------------------

const organisationId = z.uuid("No such company");
export const adminReasonSchema = z
  .string()
  .trim()
  .min(3, "Give a reason of at least 3 characters")
  .max(500, "Keep the reason to 500 characters");

export const companyIdSchema = z.object({ organisationId });
export const companyReasonSchema = z.object({ organisationId, reason: adminReasonSchema });

export const extendTrialSchema = z.object({
  organisationId,
  days: z.coerce.number().int("Whole days").min(1, "At least 1 day").max(90, "At most 90 days"),
  reason: adminReasonSchema,
});

const committedWorkers = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? Number(v) : null))
  .pipe(z.number().int().min(0).max(1_000_000).nullable());

export const setPlanSchema = z
  .object({
    organisationId,
    plan: z.enum(PLAN_CODES, { message: "Choose a plan" }),
    cycle: z.enum(["monthly", "annual"], { message: "Choose monthly or annual" }),
    committedWorkers,
    reason: adminReasonSchema,
  })
  .refine((v) => v.cycle === "annual" || v.committedWorkers === null, {
    message: "Monthly billing has no committed workers",
    path: ["committedWorkers"],
  });

/**
 * A discount typed as a percentage with at most two decimal places ("12.5"), as integer basis
 * points (1,250). Never a float: the digits are read as text.
 */
export function percentToBps(value: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const whole = Number(m[1]);
  const fraction = Number((m[2] ?? "").padEnd(2, "0"));
  const bps = whole * 100 + fraction;
  return bps <= 10_000 ? bps : null;
}

export const setDiscountSchema = z.object({
  organisationId,
  percent: z.string().transform((v, ctx) => {
    const bps = percentToBps(v);
    if (bps === null) {
      ctx.addIssue({ code: "custom", message: "Give 0 to 100, with at most 2 decimal places" });
      return z.NEVER;
    }
    return bps;
  }),
  reason: adminReasonSchema.max(200, "Keep the reason to 200 characters"),
});

export const creditInvoiceSchema = z.object({
  organisationId,
  invoiceNumber: z
    .string()
    .trim()
    .regex(/^MLS-[0-9]{6,}$/, "Choose an invoice"),
  reason: adminReasonSchema.max(300, "Keep the reason to 300 characters"),
});

export const reviewPaymentSchema = z.object({
  paymentId: z.uuid("Choose a payment"),
  note: adminReasonSchema,
});

export const setModuleSchema = z.object({
  organisationId,
  module: z.enum(PLATFORM_MODULE_IDS, { message: "Choose a module" }),
  change: z.enum(["add", "remove"], { message: "Add or remove" }),
  reason: adminReasonSchema,
});

export const addLabelSchema = z
  .object({
    organisationId,
    kind: z.enum(COMPANY_LABELS, { message: "Choose a label" }),
    text: z.string().trim().max(40, "40 characters at most").optional(),
  })
  .refine((v) => v.kind !== "custom" || CUSTOM_LABEL_PATTERN.test(v.text ?? ""), {
    message: "Type the label: letters, numbers and spaces",
    path: ["text"],
  });

export const removeLabelSchema = z.object({ organisationId, labelId: z.uuid() });

export const addNoteSchema = z.object({
  organisationId,
  body: z.string().trim().min(1, "Write the note").max(2000, "2,000 characters at most"),
});

export const provisionSchema = z
  .object({
    name: z.string().trim().min(1, "Enter the company's name").max(200, "200 characters at most"),
    businessType: z.enum(["workforce", "services"], { message: "Choose what the business does" }),
    ownerName: fullNameSchema,
    ownerEmail: adminEmailSchema,
    trialDays: z.coerce
      .number()
      .int("Whole days")
      .min(1, "At least 1 day")
      .max(90, "At most 90 days"),
    plan: z.union([z.literal(""), z.enum(PLAN_CODES)]).transform((v) => (v === "" ? null : v)),
    cycle: z
      .union([z.literal(""), z.enum(["monthly", "annual"])])
      .transform((v) => (v === "" ? null : v)),
    committedWorkers,
    modules: z.array(z.enum(PROVISION_MODULE_IDS)),
    test: z.boolean(),
  })
  .refine((v) => provisionModulesProblem(v.modules) === null, {
    message: "Shifts and Payroll need People",
    path: ["modules"],
  })
  .refine((v) => (v.plan === null) === (v.cycle === null), {
    message: "Choose a plan and monthly or annual, or neither",
    path: ["cycle"],
  })
  .refine((v) => v.cycle === "annual" || v.committedWorkers === null, {
    message: "Only annual billing has committed workers",
    path: ["committedWorkers"],
  });
