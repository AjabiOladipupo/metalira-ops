import { z } from "zod";

import { hasPersonalNumber, PERSONAL_NUMBER_MESSAGE } from "@/lib/personal-number";
import { DETAIL_SECTIONS } from "@/lib/worker-details";
import {
  bankCodeSchema,
  bankLookupIdSchema,
  nameCheckReasonSchema,
} from "@/server/billing/bank-check-schema";

import {
  formBoolean,
  isoDateSchema,
  nigerianMobileSchema,
  ninSchema,
  noteField,
  nubanSchema,
  optionalField,
  rsaPinSchema,
  textField,
} from "./schemas";

/**
 * Input for details links (slice 11.11), with the same field rules as adding an employee and as
 * self-onboarding (U.4): Nigerian mobile numbers, an 11-digit NIN, a 10-digit NUBAN, an RSA PIN.
 * Every free-text field also refuses personal numbers (CLAUDE.md rule 9: `hasPersonalNumber`, as
 * the database's private.has_personal_number), so a NIN or account number can't hide in an
 * address. None of these schemas names a person, a role, a phone, an email or pay: a details link
 * can't change any of them, and an extra key is dropped by the parse.
 */

function noNumber<T extends z.ZodType<string | null>>(schema: T) {
  return schema.refine(
    (value) => value === null || !hasPersonalNumber(value as string),
    PERSONAL_NUMBER_MESSAGE,
  );
}

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

/** `sections` may arrive as one value or several (a form's tick boxes). */
const sectionsField = z.preprocess(
  (value) => (Array.isArray(value) ? value : value === undefined ? [] : [value]),
  z
    .array(z.enum(DETAIL_SECTIONS))
    .min(1, "Choose what to ask for")
    .transform((sections) => DETAIL_SECTIONS.filter((s) => sections.includes(s))),
);

export const detailLinkCreateSchema = z.object({
  workerId: z.uuid("Choose an employee"),
  sections: sectionsField,
  /** "email": Metalira emails the link to the address on file. "copy": the issuer passes it on. */
  delivery: z.enum(["email", "copy"], { error: "Choose how to send the link" }),
});

export type DetailLinkCreateInput = z.input<typeof detailLinkCreateSchema>;

export const detailLinkIdSchema = z.object({ linkId: z.uuid("Choose a link") });

/**
 * Applying what came back: everything the person sent is applied as shown. A bank account needs
 * the reviewer's own check with the bank first (`bankLookupId`, and a reason when the bank's name
 * is only close); `skipBank` applies everything else and keeps no bank details (review M2).
 */
export const detailLinkApplySchema = z.object({
  linkId: z.uuid("Choose a link"),
  bankLookupId: optionalField(bankLookupIdSchema),
  nameCheckReason: nameCheckReasonSchema,
  skipBank: formBoolean.default(false),
});

// ---------------------------------------------------------------------------
// What the person sends (public page)
// ---------------------------------------------------------------------------

/** Lagos today, YYYY-MM-DD. */
function lagosToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
}

/**
 * The fields of the public form. Every one is optional (the form shows only the sections that were
 * asked for, and the database drops the rest); a bank is all or nothing, and the date of birth is a
 * past date. `check` is the phone number or staff ID typed to show the link is theirs.
 */
export function workerDetailsSchema(today: string = lagosToday()) {
  return z
    .object({
      check: z.string().trim().min(1, "Type this to continue").max(64),
      dateOfBirth: optionalField(isoDateSchema),
      homeAddress: optionalField(noNumber(noteField("Home address", 300))),
      nextOfKinName: optionalField(noNumber(textField("Emergency contact name", 200))),
      nextOfKinPhone: optionalField(nigerianMobileSchema),
      nin: optionalField(ninSchema),
      taxState: optionalField(noNumber(noteField("Tax state", 100))),
      nhfOptIn: formBoolean.default(false),
      pfaName: optionalField(noNumber(noteField("PFA name", 200))),
      rsaPin: optionalField(rsaPinSchema),
      bankCode: optionalField(bankCodeSchema),
      bankAccountNumber: optionalField(nubanSchema),
      accountName: optionalField(noNumber(textField("Account name", 200))),
    })
    .superRefine((data, ctx) => {
      if (
        data.dateOfBirth !== null &&
        (data.dateOfBirth >= today || data.dateOfBirth < "1900-01-01")
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["dateOfBirth"],
          message: "Enter your date of birth as a past date",
        });
      }
      const bank = [data.bankCode, data.bankAccountNumber, data.accountName];
      if (bank.some((v) => v !== null) && bank.some((v) => v === null)) {
        const fields: [keyof typeof data, string][] = [
          ["bankCode", "Choose your bank"],
          ["bankAccountNumber", "Enter your 10-digit account number"],
          ["accountName", "Enter the name on the account"],
        ];
        for (const [key, message] of fields) {
          if (data[key] === null) ctx.addIssue({ code: "custom", path: [key], message });
        }
      }
    });
}

export type WorkerDetailsData = z.output<ReturnType<typeof workerDetailsSchema>>;
/** What goes to the database: the form without the check. */
export type WorkerDetails = Omit<WorkerDetailsData, "check">;
