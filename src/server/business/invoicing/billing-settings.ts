import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import { CONTRACT_VAT_TREATMENTS, MAX_VAT_RATE_BPS, VAT_OFF_BASES } from "@/lib/billing/vat";
import { hasAnyPack, type Access } from "@/lib/access";
import type { ManagerRole, Role } from "@/lib/roles";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";

import { toVatVersionPreview, type VatVersionPreview } from "./billing-settings-data";

/**
 * Settings > Invoice settings (slice 6.0; docs/PHASE_6.md "Roles and access"): owner, admin and finance
 * read; owner and finance add a dated VAT version (from tomorrow, with a reason) and turn
 * reminders on or off; only an owner records the accountant's confirmation. A contract's VAT
 * treatment is set by owner, admin or finance (as the client's tax settings are). Every write is
 * one SQL function called as the user, which checks the role again, audited by the row trigger
 * and a named event. Registered in src/server/capabilities/registry.ts.
 */

export const BILLING_SETTINGS_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];
export const BILLING_SETTINGS_WRITERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];
export const ACCOUNTANT_CONFIRMERS = [
  "owner",
  "super_admin",
] as const satisfies readonly ManagerRole[];
export const CONTRACT_VAT_WRITERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

const has = (roles: readonly Role[], who: Access | Role) => hasAnyPack(who, roles);

export const canEditBillingSettings = (who: Access | Role) => has(BILLING_SETTINGS_WRITERS, who);
export const canConfirmAccountant = (who: Access | Role) => has(ACCOUNTANT_CONFIRMERS, who);
export const canSetContractVat = (who: Access | Role) => has(CONTRACT_VAT_WRITERS, who);

/**
 * Who sets why a standard contract with VAT off charges none (AC.1; security review M1(c): the
 * reason prints on client invoices, so admin is left out): owner, super admin and Finance.
 */
export const CONTRACT_VAT_OFF_WRITERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export const canSetContractVatOff = (who: Access | Role) => has(CONTRACT_VAT_OFF_WRITERS, who);

/** Database refusals in plain English. */
export function fromBillingDbError(error: PostgrestError): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  // CR.4 (AC.1 security review L1): a part of the app the role hides.
  if (error.code === "MLAR1") {
    throw new MutationError("forbidden", error.message, {}, { cause: { code: error.code } });
  }
  // A check constraint on text that prints on invoices (an account number in it).
  if (error.code === "23514") {
    throw new MutationError(
      "invalid",
      "That text can't hold an account number. Remove it and try again.",
    );
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", `${error.message} Reload the page.`);
  }
  if (error.code === "MLIN1") {
    throw new MutationError("invalid", error.message, { effectiveFrom: error.message });
  }
  if (error.code === "MLIN4") {
    throw new MutationError("invalid", error.message, { reference: error.message });
  }
  if (/^MLIN[2-6]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "23P01") {
    throw new MutationError(
      "invalid",
      "Someone changed the VAT rate at the same time. Reload and try again.",
    );
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const PLAIN = /[\u0001-\u001f\u007f-\u009f<>]/;
const WEB = /(:\/\/|www\.)/i;

/**
 * AC.1 security review M1 (rule 10): text that prints on client invoices never holds an account
 * number: 10 digits in a row once spaces, dots, dashes and slashes are gone. Same as the database.
 */
export function hasAccountDigits(text: string): boolean {
  return /[0-9]{10}/.test(text.replace(/[\s./-]/g, ""));
}

/** ...nor a payment instruction. */
const PAYMENT_WORDS = /(account|acct|bank|pay\s+to)/i;

function plainText(message: string, max: number) {
  return z
    .string(message)
    .trim()
    .min(1, message)
    .max(max, message)
    .refine((v) => !PLAIN.test(v), message)
    .refine((v) => !WEB.test(v), message);
}

const reasonText = plainText("Give a reason of up to 500 characters, with no web addresses", 500);

const RATE_MESSAGE = "Enter a VAT rate from 0 to 25%, like 7.5";

/** "7.5", "7.5%" or "10" as basis points (750, 1000); 0 to 25%. */
export function parseVatPercent(text: string): number | null {
  const match = /^(\d{1,2})(?:\.(\d{1,2}))?\s*%?$/.exec(text.trim());
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bps <= MAX_VAT_RATE_BPS ? bps : null;
}

const isoDate = z
  .string("Choose the date")
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Choose the date");

export const vatVersionSchema = z.object({
  rate: z.string(RATE_MESSAGE).transform((v, ctx) => {
    const bps = parseVatPercent(v);
    if (bps === null) {
      ctx.addIssue({ code: "custom", message: RATE_MESSAGE });
      return z.NEVER;
    }
    return bps;
  }),
  effectiveFrom: isoDate,
  reason: reasonText,
});

export type VatVersionInput = z.output<typeof vatVersionSchema>;

export const confirmAccountantSchema = z.object({
  note: plainText(
    "Say who confirmed the VAT and WHT handling and when, in up to 500 characters, with no web addresses",
    500,
  ),
});

export const setRemindersSchema = z.object({
  enabled: z.enum(["on", "off"], "Choose on or off").transform((v) => v === "on"),
  reason: reasonText,
});

const REFERENCE_MESSAGE = "Enter the reference number, up to 100 characters, with no web addresses";

export const contractVatSchema = z
  .object({
    contractId: z.uuid("Reload the page and try again"),
    treatment: z.enum(CONTRACT_VAT_TREATMENTS, "Choose the VAT treatment"),
    reference: z
      .string()
      .optional()
      .transform((v) => (v ?? "").trim()),
    reason: reasonText,
  })
  .superRefine((data, ctx) => {
    if (data.treatment === "standard") return;
    if (
      data.reference.length < 1 ||
      data.reference.length > 100 ||
      PLAIN.test(data.reference) ||
      WEB.test(data.reference) ||
      hasAccountDigits(data.reference)
    ) {
      ctx.addIssue({ code: "custom", path: ["reference"], message: REFERENCE_MESSAGE });
    }
  });

export type ContractVatInput = z.output<typeof contractVatSchema>;

/**
 * Why a standard contract with VAT switched off charges none (AC.1, the accountant's answer 9):
 * exempt supply, or another reason the invoice prints; "none" clears it.
 */
export const contractVatOffSchema = z
  .object({
    contractId: z.uuid("Reload the page and try again"),
    basis: z.enum(["none", ...VAT_OFF_BASES], "Choose why VAT isn't charged"),
    note: z
      .string()
      .optional()
      .transform((v) => (v ?? "").replace(/\s+/g, " ").trim()),
    reason: reasonText,
  })
  .superRefine((data, ctx) => {
    if (data.note !== "" && (hasAccountDigits(data.note) || PAYMENT_WORDS.test(data.note))) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message: "The reason prints on invoices: leave out bank details and account numbers",
      });
      return;
    }
    const bad =
      data.note !== "" &&
      (data.note.length < 3 ||
        data.note.length > 200 ||
        PLAIN.test(data.note) ||
        WEB.test(data.note));
    if (bad || (data.basis === "other" && data.note === "")) {
      ctx.addIssue({
        code: "custom",
        path: ["note"],
        message:
          "Write the reason the invoice prints, in 3 to 200 characters, with no web addresses",
      });
    }
  });

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

async function runVatVersion(
  ctx: MutationContext & { data: VatVersionInput },
  dryRun: boolean,
): Promise<VatVersionPreview> {
  const { data, error } = await ctx.supabase.rpc("add_vat_rate_version", {
    p_organisation_id: ctx.organisationId,
    p_rate_bps: ctx.data.rate,
    p_effective_from: ctx.data.effectiveFrom,
    p_reason: ctx.data.reason,
    p_dry_run: dryRun,
  });
  if (error) fromBillingDbError(error);
  return toVatVersionPreview(data);
}

/** The preview of "Add a version" (the dry run): the rate that changes and from when. */
export const previewVatVersionSpec: MutationSpec<typeof vatVersionSchema, VatVersionPreview> = {
  area: ["settings", "billing"],
  schema: vatVersionSchema,
  roles: BILLING_SETTINGS_WRITERS,
  run: (ctx) => runVatVersion(ctx, true),
};

/** Adds a dated VAT version from tomorrow or later. */
export const addVatVersionSpec: MutationSpec<typeof vatVersionSchema, VatVersionPreview> = {
  area: ["settings", "billing"],
  schema: vatVersionSchema,
  roles: BILLING_SETTINGS_WRITERS,
  run: (ctx) => runVatVersion(ctx, false),
};

/** Records the accountant's confirmation of VAT and WHT handling, once (owner only). */
export const confirmAccountantSpec: MutationSpec<typeof confirmAccountantSchema, void> = {
  area: ["settings", "billing"],
  schema: confirmAccountantSchema,
  roles: ACCOUNTANT_CONFIRMERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("confirm_billing_accountant", {
      p_organisation_id: organisationId,
      p_note: data.note,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError(
          "forbidden",
          "Only an owner or a super admin can record the accountant's confirmation.",
        );
      }
      fromBillingDbError(error);
    }
  },
};

/** Turns invoice reminders on or off for the company. */
export const setRemindersSpec: MutationSpec<typeof setRemindersSchema, void> = {
  area: ["settings", "billing"],
  schema: setRemindersSchema,
  roles: BILLING_SETTINGS_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_billing_reminders", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled,
      p_reason: data.reason,
    });
    if (error) fromBillingDbError(error);
  },
};

/**
 * The small-business declaration (AC.2): one tick box per NTA 2025 condition. A ticked box is a
 * yes; an unticked one a no, recorded as such (the footer then doesn't print).
 */
const tick = z
  .string()
  .optional()
  .transform((v) => v === "on");

export const smallBusinessDeclarationSchema = z.object({
  turnover: tick,
  fixedAssets: tick,
  noProfessional: tick,
});

export type SmallBusinessDeclarationInput = z.output<typeof smallBusinessDeclarationSchema>;

export interface SmallBusinessDeclared {
  id: string;
  qualifies: boolean;
}

const declaredResult = z.object({ id: z.uuid(), qualifies: z.boolean() });

/**
 * Records the company's small-business declaration (AC.2): owner, super admin or Finance, from
 * Settings > Invoice settings, only while the company isn't VAT registered (MLSB1). Insert-only; the row
 * trigger writes the audit row.
 */
export const declareSmallBusinessSpec: MutationSpec<
  typeof smallBusinessDeclarationSchema,
  SmallBusinessDeclared
> = {
  area: ["settings", "billing"],
  schema: smallBusinessDeclarationSchema,
  roles: BILLING_SETTINGS_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("record_small_business_declaration", {
      p_organisation_id: organisationId,
      p_turnover_within_limit: data.turnover,
      p_fixed_assets_within_limit: data.fixedAssets,
      p_no_professional_services: data.noProfessional,
    });
    if (error) {
      if (error.code === "MLSB1") throw new MutationError("invalid", error.message);
      fromBillingDbError(error);
    }
    const r = declaredResult.parse(result);
    return { id: r.id, qualifies: r.qualifies };
  },
};

/** Sets why a standard contract with VAT off charges none (AC.1). */
export const setContractVatOffSpec: MutationSpec<typeof contractVatOffSchema, void> = {
  // Security review L1: the contract page (Clients) and the VAT settings (Settings), as the
  // database checks.
  area: ["settings", "clients"],
  schema: contractVatOffSchema,
  roles: CONTRACT_VAT_OFF_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_contract_vat_off_reason", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_basis: data.basis === "none" ? "" : data.basis,
      p_note: data.basis === "none" ? "" : data.note,
      p_reason: data.reason,
    });
    if (error) fromBillingDbError(error);
  },
};

/** Sets a contract's VAT treatment (standard, exempt or zero-rated with a reference). */
export const setContractVatSpec: MutationSpec<typeof contractVatSchema, void> = {
  area: ["settings", "billing"],
  schema: contractVatSchema,
  roles: CONTRACT_VAT_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_contract_vat_treatment", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_treatment: data.treatment,
      p_reference: data.treatment === "standard" ? "" : data.reference,
      p_reason: data.reason,
    });
    if (error) fromBillingDbError(error);
  },
};
