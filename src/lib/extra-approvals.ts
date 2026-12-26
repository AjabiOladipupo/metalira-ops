import { z } from "zod";

/** Slice 4.2a: the extra approval step on leave and expense claims. Pure names and shapes. */

export const EXTRA_KINDS = ["leave", "expense"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];

export const EXTRA_ROLES = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
] as const;

const who = {
  kind: z.string(),
  id: z.uuid(),
  since: z.string(),
  worker_name: z.string(),
  staff_id: z.string(),
};

export const extraWaitingSchema = z.array(
  z.discriminatedUnion("kind", [
    z.object({
      ...who,
      kind: z.literal("leave"),
      leave_type: z.string(),
      start_date: z.string(),
      end_date: z.string(),
      days: z.number(),
      half: z.string().nullable(),
      counting: z.string(),
      reason: z.string().nullable(),
    }),
    z.object({
      ...who,
      kind: z.literal("expense"),
      category: z.string(),
      amount_kobo: z.string(),
      spent_on: z.string(),
      note: z.string(),
    }),
  ]),
);
export type ExtraWaiting = z.infer<typeof extraWaitingSchema>[number];

export const extraSetupSchema = z.object({
  rules: z.array(
    z.object({
      kind: z.enum(EXTRA_KINDS),
      enabled: z.boolean(),
      role: z.string().nullable(),
      membership_id: z.string().nullable(),
      over_days: z.number().nullable(),
      over_kobo: z.string().nullable(),
      label: z.string(),
    }),
  ),
  people: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type ExtraSetup = z.infer<typeof extraSetupSchema>;

/** Slice 4.6: said where Approve is off because of an earlier approval. */
export const BARRED_APPROVAL_TEXT =
  "You, or someone for you, approved an earlier step, so a different person approves this one. You can still decline.";
