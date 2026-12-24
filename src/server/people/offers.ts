import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { LETTER_KEEPERS } from "@/lib/letters";
import { parseNairaToKobo } from "@/lib/money";
import { MAX_OFFER_REASON, offerPreviewSchema, type OfferPreview } from "@/lib/offers";
import { refusalText } from "@/lib/refusals";
import { hasPersonalNumber } from "@/lib/worker-requests";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

/**
 * Job offers on the manager's side (slice 2.2b; docs/PHASE_12_WAVE_2.md "What 2.2b built"): owner, super admin
 * and HR. Every rule is the database's; each spec is one call to it. None returns a link: that goes to the person's
 * email alone (offer-notices.ts).
 */
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const short = (max: number, what: string) =>
  z.preprocess(
    blankToNull,
    z
      .string()
      .trim()
      .max(max, `Keep the ${what} to ${max} characters.`)
      .regex(/^[^\p{Cc}<>{}]*$/u, "Use plain text.")
      .nullable()
      .default(null),
  );
const why = (message: string) =>
  z
    .string(message)
    .trim()
    .min(1, message)
    .max(MAX_OFFER_REASON, `Keep it to ${MAX_OFFER_REASON} characters.`)
    .regex(/^[^\p{Cc}<>]*$/u, "Use plain text on one line.")
    .refine((v) => !hasPersonalNumber(v), "Leave personal numbers out.");

export function fromOfferDbError(error: PostgrestError): never {
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check what you typed: something in it isn't allowed.");
  }
  if (["42501", "MLAR1", "MLLTA"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (/^(MLJF[2-9]|MLLT[2-9])$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  const plain = refusalText(error.code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

const personFields = {
  templateId: z.uuid("Choose the letter."),
  firstName: z.string("Type their first name.").trim().min(1, "Type their first name.").max(100),
  lastName: z.string("Type their last name.").trim().min(1, "Type their last name.").max(100),
  email: z
    .string("Enter their email address.")
    .trim()
    .toLowerCase()
    .min(1, "Enter their email address.")
    .max(254, "Enter a valid email address.")
    .pipe(z.email("Enter a valid email address.")),
  jobTitle: short(100, "job title"),
  department: short(100, "department"),
  lineManager: short(200, "line manager's name"),
  startDate: z.preprocess(
    blankToNull,
    z.iso.date("Check the start date.").nullable().default(null),
  ),
  pay: z.preprocess(
    blankToNull,
    z
      .string()
      .transform((v, ctx) => {
        try {
          const kobo = parseNairaToKobo(v);
          if (kobo > 0n) return kobo.toString();
        } catch {
          // Said below.
        }
        ctx.addIssue({ code: "custom", message: "Enter the pay in naira, for example 150,000." });
        return z.NEVER;
      })
      .nullable()
      .default(null),
  ),
  payPer: z.enum(["month", "day", "hour"]).default("month"),
};
type Person = z.output<z.ZodObject<typeof personFields>>;
const personArgs = (d: Person) => ({
  first_name: d.firstName,
  last_name: d.lastName,
  email: d.email,
  job_title: d.jobTitle,
  department: d.department,
  line_manager: d.lineManager,
  start_date: d.startDate,
  pay_kobo: d.pay,
  pay_per: d.payPer,
});

const base = { area: "people", module: "people", roles: LETTER_KEEPERS } as const;

export const previewOfferSchema = z.object(personFields);
export const previewOfferSpec: MutationSpec<typeof previewOfferSchema, OfferPreview> = {
  ...base,
  schema: previewOfferSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { data: seen, error } = await supabase.rpc("offer_preview", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId,
      p_person: personArgs(data),
    });
    if (error) fromOfferDbError(error);
    return offerPreviewSchema.parse(seen);
  },
};

export const sendOfferSchema = z.object({
  ...personFields,
  /** The wording the sender looked at: a change since is refused. */
  versionId: z.uuid("Look at the offer first."),
});
const sentSchema = z.object({ id: z.uuid(), link_id: z.uuid() });
export const sendOfferSpec: MutationSpec<typeof sendOfferSchema, { id: string; linkId: string }> = {
  ...base,
  schema: sendOfferSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { data: sent, error } = await supabase.rpc("send_offer", {
      p_organisation_id: organisationId,
      p_template_id: data.templateId,
      p_version_id: data.versionId,
      p_person: personArgs(data),
    });
    if (error) fromOfferDbError(error);
    const row = sentSchema.parse(sent);
    return { id: row.id, linkId: row.link_id };
  },
};

const offerId = z.uuid("Choose the offer.");
export const offerLinkSchema = z.object({ offerId });
export const offerLinkSpec: MutationSpec<typeof offerLinkSchema, { linkId: string }> = {
  ...base,
  schema: offerLinkSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { data: linkId, error } = await supabase.rpc("ask_offer_link", {
      p_organisation_id: organisationId,
      p_offer_id: data.offerId,
    });
    if (error) fromOfferDbError(error);
    return { linkId: linkId! };
  },
};

export const withdrawOfferSchema = z.object({
  offerId,
  wrongAddress: z.boolean().default(false),
  reason: why("Say why."),
});
export const withdrawOfferSpec: MutationSpec<typeof withdrawOfferSchema, null> = {
  ...base,
  schema: withdrawOfferSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("withdraw_offer", {
      p_organisation_id: organisationId,
      p_offer_id: data.offerId,
      p_reason: data.reason,
      p_wrong_address: data.wrongAddress,
    });
    if (error) fromOfferDbError(error);
    return null;
  },
};

export const closeOfferSchema = z.object({ offerId, note: why("Say why.") });
export const closeOfferSpec: MutationSpec<typeof closeOfferSchema, null> = {
  ...base,
  schema: closeOfferSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("close_offer", {
      p_organisation_id: organisationId,
      p_offer_id: data.offerId,
      p_note: data.note,
    });
    if (error) fromOfferDbError(error);
    return null;
  },
};

export const joinOfferSchema = z.object({
  offerId,
  workerId: z.uuid("Choose the employee."),
  /** Ticked when the record's name isn't the offer's. */
  otherName: z.boolean().default(false),
});
export const joinOfferSpec: MutationSpec<
  typeof joinOfferSchema,
  { letterId: string; organisationId: string; workerId: string }
> = {
  ...base,
  schema: joinOfferSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { data: letterId, error } = await supabase.rpc("join_offer", {
      p_organisation_id: organisationId,
      p_offer_id: data.offerId,
      p_worker_id: data.workerId,
      p_other_name: data.otherName,
    });
    if (error) fromOfferDbError(error);
    return { letterId: letterId!, organisationId, workerId: data.workerId };
  },
};

export const copyOfferSchema = z.object({
  offerId,
  /** "I checked who is asking." */
  checked: z.literal(true, "Check who is asking first, then tick that you did."),
});
const heldSchema = z.object({
  email: z.string(),
  company_name: z.string(),
  /** Sent to this address, and meant for somebody else: nothing of what they said. */
  by_mistake: z.array(
    z.object({
      sent_at: z.string(),
      found_at: z.string(),
      answer: z.string().nullable(),
      answered_at: z.string().nullable(),
      their_reason: z.string().nullable(),
    }),
  ),
  offers: z.array(
    z.object({
      id: z.uuid(),
      letter: z.string(),
      first_name: z.string(),
      last_name: z.string(),
      job_title: z.string().nullable(),
      start_date: z.string().nullable(),
      sent_at: z.string(),
      sent_by: z.string(),
      status: z.string(),
      answered_at: z.string().nullable(),
      typed_name: z.string().nullable(),
      their_reason: z.string().nullable(),
      company_reason: z.string().nullable(),
      closed_at: z.string().nullable(),
      closed_note: z.string().nullable(),
      text: z.string(),
      has_sent_pdf: z.boolean(),
      has_accepted_pdf: z.boolean(),
      links: z.array(
        z.object({
          sent_at: z.string(),
          expires_at: z.string(),
          opened_at: z.string().nullable(),
          wrong_addresses: z.number(),
        }),
      ),
    }),
  ),
});
export type HeldAboutAddress = z.output<typeof heldSchema>;
export const copyOfferSpec: MutationSpec<
  typeof copyOfferSchema,
  { organisationId: string; held: HeldAboutAddress }
> = {
  ...base,
  schema: copyOfferSchema,
  run: async ({ supabase, organisationId, data }) => {
    const { data: held, error } = await supabase.rpc("offer_person_copy", {
      p_organisation_id: organisationId,
      p_offer_id: data.offerId,
      p_checked: data.checked,
    });
    if (error) fromOfferDbError(error);
    return { organisationId, held: heldSchema.parse(held) };
  },
};
