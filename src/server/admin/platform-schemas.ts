import { z } from "zod";

import { PLATFORM_FEATURES } from "@/lib/admin/features";

import { adminReasonSchema } from "./schemas";

/**
 * Slice AP.4: the platform tools' form input, parsed at the server boundary (the database checks
 * every rule again). Times are typed in Lagos time (UTC+1, no daylight saving) and sent as
 * instants.
 */

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/** "2026-12-20T09:30" typed in Lagos time, as an ISO instant; null when empty. */
export function lagosLocalToIso(value: string | undefined | null): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (!LOCAL_TIME.test(v)) return "invalid";
  const ms = Date.parse(`${v}:00+01:00`);
  return Number.isNaN(ms) ? "invalid" : new Date(ms).toISOString();
}

/** An ISO instant as the form's Lagos "YYYY-MM-DDTHH:mm". */
export function isoToLagosLocal(iso: string): string {
  return new Date(Date.parse(iso) + 60 * 60 * 1000).toISOString().slice(0, 16);
}

/** The form's default end: 7 days from now, in Lagos time. */
export function defaultAnnouncementEnd(): string {
  return isoToLagosLocal(new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString());
}

/** No HTML, no links, no control characters: the banner is plain text. */
const NO_MARKUP = /[<>]|:\/\/|www\.|\]\(|mailto:|javascript:/i;

const plain = (min: number, max: number, what: string, lines: boolean) =>
  z
    .string()
    .transform((v) => v.replace(/\r/g, "").trim())
    .pipe(
      z
        .string()
        .min(min, `${what}: at least ${min} characters`)
        .max(max, `${what}: at most ${max} characters`)
        .refine((v) => !NO_MARKUP.test(v), `${what}: plain text only, no links`)
        .refine(
          (v) => !(lines ? /[\x00-\x09\x0b-\x1f\x7f]/ : /[\x00-\x1f\x7f]/).test(v),
          `${what}: plain text only`,
        ),
    );

const instant = (what: string, required: boolean) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      const iso = lagosLocalToIso(v);
      if (iso === "invalid" || (required && iso === null)) {
        ctx.addIssue({ code: "custom", message: `Enter the ${what} as a date and time` });
        return z.NEVER;
      }
      return iso;
    });

export const announcementSchema = z
  .object({
    title: plain(3, 80, "Title", false),
    body: plain(1, 500, "Message", true),
    level: z.enum(["info", "warning"], { message: "Choose info or warning" }),
    audience: z.enum(["all", "companies"], { message: "Choose who sees it" }),
    companies: z.array(z.uuid("Choose companies from the list")).max(50, "At most 50 companies"),
    startsAt: instant("start", false),
    endsAt: instant("end", true),
  })
  .refine((v) => v.audience === "all" || v.companies.length > 0, {
    message: "Choose at least one company",
    path: ["companies"],
  });

export const announcementIdSchema = z.object({ announcementId: z.uuid() });

const featureFields = {
  feature: z.enum(PLATFORM_FEATURES, { message: "Choose a feature" }),
  paused: z.enum(["true", "false"]).transform((v) => v === "true"),
  reason: adminReasonSchema,
};

/**
 * Review L5: the scope is explicit. "company" needs the company; "all" (every company) comes only
 * from the System page's form and never carries a company.
 */
export const featureSchema = z.discriminatedUnion("scope", [
  z.object({
    scope: z.literal("company"),
    organisationId: z.uuid("No such company"),
    ...featureFields,
  }),
  z.object({
    scope: z.literal("all"),
    organisationId: z.literal("", { message: "Every company has no company" }).optional(),
    ...featureFields,
  }),
]);

export const maintenanceSchema = z.discriminatedUnion("active", [
  z.object({
    active: z.literal("true"),
    message: plain(3, 300, "Message", false),
    endsAt: instant("end", false),
  }),
  z.object({ active: z.literal("false") }),
]);
