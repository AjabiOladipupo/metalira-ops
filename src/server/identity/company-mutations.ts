import "server-only";

import { z } from "zod";

import type { BillingWaiting } from "@/lib/billing-waiting";
import { modulesProblem, modulesTurnedOff, type Modules } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import {
  ORG_ASSETS_BUCKET,
  advanceStepSchema,
  businessStepFields,
  checkLogo,
  invoicesStepSchema,
  logoObjectPath,
  modulesSchema,
  sectionsSchema,
  planStepSchema,
  requirePayDays,
} from "./company";
import { loadBillingWaiting } from "./billing-waiting";
import { MutationError, accessOf, type MutationContext, type MutationSpec } from "./mutate";

/**
 * The company setup and settings changes, as `mutate()` specs. Owner and admin only, here and in
 * the database (organisations_update policy, the plan and setup RPCs, the org-assets bucket
 * policies). Each organisations write is logged by the organisations_audit trigger in the same
 * transaction; the logo upload also writes a `company.logo_uploaded` event, because replacing a
 * logo with one of the same type leaves logo_path unchanged.
 */

export const COMPANY_ROLES = [
  "owner",
  "super_admin",
  "admin",
] as const satisfies readonly ManagerRole[];

type OrganisationPatch = Database["public"]["Tables"]["organisations"]["Update"];
type OrganisationRow = Database["public"]["Tables"]["organisations"]["Row"];

/**
 * Column values a write from a Lira card must still find on the company row (role parity owner,
 * security review L1): the values the card's pin was worked out from, read again at Confirm. The
 * update lands only if the row still holds every one of them; otherwise it changes nothing and
 * the card is refused with {@link COMPANY_CHANGED}. The screens never pass one.
 */
export type OrganisationMatch = Partial<{ [K in keyof OrganisationRow]: OrganisationRow[K] }>;

export const COMPANY_CHANGED = "Company settings changed since this card was made; ask again.";

interface Filterable<Q> {
  eq(column: string, value: unknown): Q;
  is(column: string, value: null): Q;
}

/** Adds `column = value` (or `column is null`) to the query for each matched column. */
export function whereMatches<Q>(query: Q, match: OrganisationMatch | undefined): Q {
  let q = query;
  for (const [column, value] of Object.entries(match ?? {})) {
    const f = q as unknown as Filterable<Q>;
    q = value === null ? f.is(column, null) : f.eq(column, value);
  }
  return q;
}

/** Updates the active organisation and fails loudly when row-level security lets nothing through. */
async function updateOrganisation(
  ctx: MutationContext,
  patch: OrganisationPatch,
  match?: OrganisationMatch,
): Promise<void> {
  const { data, error } = await whereMatches(
    ctx.supabase.from("organisations").update(patch).eq("id", ctx.organisationId),
    match,
  ).select("id");
  if (error) {
    // Slice 6.0: once an invoice number is given, where numbers start can't change.
    if (error.code === "MLIN3") {
      throw new MutationError("invalid", error.message, { invoiceNumberStart: error.message });
    }
    throw new Error(`Could not save the company: ${error.message}`);
  }
  if (!data || data.length === 0) {
    // With a match, nothing updated means the company moved since the card's values were read
    // (just before, as the person, so the role and row-level security already let them through).
    if (match) throw new MutationError("invalid", COMPANY_CHANGED);
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
}

/** Moves the wizard's furthest step forward, never back. */
async function reachStep(ctx: MutationContext, step: number): Promise<void> {
  const { error } = await ctx.supabase
    .from("organisations")
    .update({ setup_step: step })
    .eq("id", ctx.organisationId)
    .lt("setup_step", step);
  if (error) throw new Error(`Could not save setup progress: ${error.message}`);
}

/** `advance=yes` comes from the wizard's Continue button; settings saves leave progress alone. */
const advance = { advance: z.enum(["yes", "no"]).optional() };

const planSchema = planStepSchema.extend(advance);
const businessSchema = businessStepFields.extend(advance).superRefine(requirePayDays);
const invoicesSchema = invoicesStepSchema.extend(advance);

export const savePlanSpec = {
  area: "settings",
  schema: planSchema,
  roles: COMPANY_ROLES,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("choose_company_plan", {
      p_organisation_id: ctx.organisationId,
      p_plan: ctx.data.plan,
      p_expected_workers: ctx.data.expectedWorkers,
    });
    if (error) throw new Error(`Could not save the plan: ${error.message}`);
    if (ctx.data.advance === "yes") await reachStep(ctx, 2);
  },
} satisfies MutationSpec<typeof planSchema, void>;

export const saveBusinessSpec = {
  area: "settings",
  schema: businessSchema,
  roles: COMPANY_ROLES,
  run: (ctx) => saveBusiness(ctx),
} satisfies MutationSpec<typeof businessSchema, void>;

type BusinessContext = MutationContext & { data: z.output<typeof businessSchema> };

/**
 * The business details save. `match` comes only from a Lira card (role parity owner): the
 * organisations update then lands only on the row as the card saw it.
 */
export async function saveBusiness(ctx: BusinessContext, match?: OrganisationMatch): Promise<void> {
  const { data } = ctx;
  await updateOrganisation(
    ctx,
    {
      // The trading name is the name the app shows (company switcher, emails).
      ...(data.tradingName ? { name: data.tradingName } : {}),
      legal_name: data.legalName,
      trading_name: data.tradingName,
      rc_number: data.rcNumber,
      tin: data.tin,
      industry: data.industry,
      head_office_state: data.headOfficeState,
      address: data.address,
      phone: data.phone,
      // Left out by a services business (no pay fields on its form): the saved days stay.
      ...(data.payCycleStartDay !== undefined
        ? { pay_cycle_start_day: data.payCycleStartDay }
        : {}),
      ...(data.payDay !== undefined ? { pay_day: data.payDay } : {}),
    },
    match,
  );
  // What the business does (slice 3.0) goes through its own function: while setup is
  // unfinished, a change of type also sets the module switches to the type's defaults. It runs
  // last, so a save refused above never changes the type or the switches.
  const { error } = await ctx.supabase.rpc("set_company_business_type", {
    p_organisation_id: ctx.organisationId,
    p_business_type: data.businessType,
  });
  if (error) {
    if (error.code === "42501") {
      throw new MutationError("forbidden", "Your role can't make this change.");
    }
    throw new Error(`Could not save the business type: ${error.message}`);
  }
  if (data.advance === "yes") await reachStep(ctx, 3);
}

export const saveInvoicesSpec = {
  area: ["settings", "billing"],
  schema: invoicesSchema,
  roles: COMPANY_ROLES,
  run: (ctx) => saveInvoices(ctx),
} satisfies MutationSpec<typeof invoicesSchema, void>;

type InvoicesContext = MutationContext & { data: z.output<typeof invoicesSchema> };

/** The invoice settings save; `match` as for {@link saveBusiness}. */
export async function saveInvoices(ctx: InvoicesContext, match?: OrganisationMatch): Promise<void> {
  const { data } = ctx;
  await updateOrganisation(
    ctx,
    {
      invoice_email: data.invoiceEmail,
      invoice_number_start: data.invoiceNumberStart,
      payment_terms_days: data.paymentTermsDays,
      vat_registered: data.vatRegistered === "yes",
      // Slice 6.0: left out when not registered (the database clears it then).
      ...(data.vatRegistered === "yes"
        ? { vat_registered_from: data.vatRegisteredFrom ?? null }
        : {}),
      auto_email_receipts: data.autoEmailReceipts,
    },
    match,
  );
  if (data.advance === "yes") await reachStep(ctx, 4);
}

/** What the company has set up, read as the caller (RLS: members only). */
async function loadSetupState(
  ctx: MutationContext,
): Promise<{ businessType: string; modules: Modules }> {
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select("business_type, shifts_enabled, people_enabled, payroll_enabled")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not load the company: ${error.message}`);
  if (!data) throw new MutationError("forbidden", "Your role can't make this change.");
  return {
    businessType: data.business_type,
    modules: {
      shifts: data.shifts_enabled,
      people: data.people_enabled,
      payroll: data.payroll_enabled,
    },
  };
}

/**
 * Clients and contracts (step 4) Continue: clients are saved by their own action; this records
 * progress. A services business has no Employees step (slice 3.0), so for it this finishes setup
 * and returns "ready"; a workforce business moves on to Employees.
 */
export const advanceSetupSpec = {
  area: "settings",
  schema: advanceStepSchema,
  roles: COMPANY_ROLES,
  run: async (ctx): Promise<"employees" | "ready"> => {
    if (ctx.data.step === "employees") {
      await reachStep(ctx, 6);
      return "ready";
    }
    const { businessType } = await loadSetupState(ctx);
    if (businessType === "services") {
      const { error } = await ctx.supabase.rpc("complete_company_setup", {
        p_organisation_id: ctx.organisationId,
      });
      if (error) throw new Error(`Could not finish setup: ${error.message}`);
      return "ready";
    }
    await reachStep(ctx, 5);
    return "employees";
  },
} satisfies MutationSpec<typeof advanceStepSchema, "employees" | "ready">;

const noInput = z.object({});

/** Employees (step 5) Continue: setup is done and the owner is no longer sent to the wizard. */
export const completeSetupSpec = {
  area: "settings",
  schema: noInput,
  roles: COMPANY_ROLES,
  run: async (ctx) => {
    const { error } = await ctx.supabase.rpc("complete_company_setup", {
      p_organisation_id: ctx.organisationId,
    });
    if (error) throw new Error(`Could not finish setup: ${error.message}`);
  },
} satisfies MutationSpec<typeof noInput, void>;

/** Slice 12.0 (money review M1): what still waits in billing, shown before the switch. A read. */
export const waitingBeforeSwitchOffSpec = {
  area: "settings",
  schema: noInput,
  roles: COMPANY_ROLES,
  run: (ctx) => loadBillingWaiting(ctx.supabase, ctx.organisationId, accessOf(ctx)),
} satisfies MutationSpec<typeof noInput, BillingWaiting>;

/**
 * Settings > App and features > Modules (slice 12.0): Clients and billing, and Projects, through
 * set_company_sections (owner or admin, audited as company.sections_changed). The database refuses
 * turning billing off while contracts are active or invoices unpaid (MLSW1) and a switch Metalira
 * support locked (MLMO5); its sentences are written for the person.
 */
export const setSectionsSpec = {
  area: "settings",
  schema: sectionsSchema,
  roles: COMPANY_ROLES,
  run: async (ctx): Promise<SectionsResult> => {
    const { data: row, error: readError } = await ctx.supabase
      .from("organisations")
      .select("billing_enabled, projects_enabled")
      .eq("id", ctx.organisationId)
      .maybeSingle();
    if (readError) throw new Error(`Could not load the company: ${readError.message}`);
    if (!row) throw new MutationError("forbidden", "Your role can't make this change.");
    const turnsOff =
      (row.billing_enabled && !ctx.data.billing) || (row.projects_enabled && !ctx.data.projects);
    if (turnsOff && ctx.data.confirmed !== "yes") {
      throw new MutationError("invalid", "Confirm before turning a part off.");
    }
    // Money review M1: what still waits is read again now. The database checks its own figures under
    // its lock (MLSW2); the naira of approved work and of days waiting for approval is the billing
    // engine's, so it is checked here.
    let waitingSeen: string | undefined;
    if (row.billing_enabled && !ctx.data.billing) {
      const waiting = await loadBillingWaiting(ctx.supabase, ctx.organisationId, accessOf(ctx));
      if (waiting.items.length > 0) {
        if (!ctx.data.waitingAccepted) {
          throw new MutationError(
            "invalid",
            "Some work or money is still waiting in Clients and billing. Check it, then tick to confirm.",
            { waiting: "Tick to confirm." },
          );
        }
        if (
          ctx.data.waitingSeen !== waiting.digest ||
          (ctx.data.workKobo ?? null) !== waiting.workKobo ||
          (ctx.data.pendingKobo ?? null) !== waiting.pendingKobo
        ) {
          throw new MutationError(
            "invalid",
            "What is waiting in Clients and billing has changed. Check the figures again.",
            { waiting: "Changed" },
          );
        }
        waitingSeen = waiting.digest;
      }
    }
    const { data, error } = await ctx.supabase.rpc("set_company_sections", {
      p_organisation_id: ctx.organisationId,
      p_billing_enabled: ctx.data.billing,
      p_projects_enabled: ctx.data.projects,
      p_waiting_seen: waitingSeen,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Your role can't make this change.");
      }
      if (error.code === "MLSW2") {
        throw new MutationError("invalid", error.message, { waiting: "Changed" });
      }
      if (error.code === "MLSW1" || error.code === "MLMO5") {
        throw new MutationError("invalid", error.message);
      }
      throw new Error(`Could not save the parts of the app: ${error.message}`);
    }
    const changed =
      typeof data === "object" && data !== null && !Array.isArray(data) && data.changed === true;
    return {
      organisationId: ctx.organisationId,
      changed,
      billingBackOn: changed && !row.billing_enabled && ctx.data.billing,
    };
  },
} satisfies MutationSpec<typeof sectionsSchema, SectionsResult>;

export interface SectionsResult extends ModulesResult {
  /** Clients and billing was just switched on again. */
  billingBackOn: boolean;
}

export interface ModulesResult {
  organisationId: string;
  changed: boolean;
}

/**
 * Settings > App and features > Modules (slice 3.0): the three switches, through set_company_modules
 * (owner or admin, audited as company.modules_changed; the database repeats every check).
 * Turning a part off needs the confirm step (`confirmed=yes`); nothing is deleted either way.
 */
export const setModulesSpec = {
  area: "settings",
  schema: modulesSchema,
  roles: COMPANY_ROLES,
  run: async (ctx): Promise<ModulesResult> => {
    const next: Modules = {
      shifts: ctx.data.shifts,
      people: ctx.data.people,
      payroll: ctx.data.payroll,
    };
    const problem = modulesProblem(next);
    if (problem) throw new MutationError("invalid", problem);
    const { modules: before } = await loadSetupState(ctx);
    if (modulesTurnedOff(before, next).length > 0 && ctx.data.confirmed !== "yes") {
      throw new MutationError("invalid", "Confirm before turning a part off.");
    }
    const { data, error } = await ctx.supabase.rpc("set_company_modules", {
      p_organisation_id: ctx.organisationId,
      p_shifts_enabled: next.shifts,
      p_people_enabled: next.people,
      p_payroll_enabled: next.payroll,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Your role can't make this change.");
      }
      // MLMO1-MLMO3 carry plain-English messages written for the person.
      if (error.code?.startsWith("MLMO")) throw new MutationError("invalid", error.message);
      throw new Error(`Could not save the modules: ${error.message}`);
    }
    const changed =
      typeof data === "object" && data !== null && !Array.isArray(data) && data.changed === true;
    return { organisationId: ctx.organisationId, changed };
  },
} satisfies MutationSpec<typeof modulesSchema, ModulesResult>;

const logoSchema = z.object({
  file: z.instanceof(Uint8Array, { message: "Choose a PNG or SVG file." }),
});

export interface LogoUploadResult {
  organisationId: string;
  path: string;
  contentType: string;
  bytes: number;
}

/**
 * Stores the logo at org-assets/{organisation_id}/logo.{png,svg}, removes a logo of the other
 * type, and points organisations.logo_path at it. Slice 9.0 (security review L5): members can no
 * longer write the bucket directly, so the server stores the file with the secret key, only after
 * mutate() checked the role and the Settings area and checkLogo passed (an SVG with a script never
 * gets in by a direct upload). logo_path is written first, with the member's own client (row-level
 * security and the Settings area guard decide); only then is the file stored and the other type
 * removed. If storing fails, the action fails and the logo shows as missing until it is uploaded
 * again.
 */
export const uploadLogoSpec = {
  area: "settings",
  schema: logoSchema,
  roles: COMPANY_ROLES,
  run: async (ctx): Promise<LogoUploadResult> => {
    const check = checkLogo(ctx.data.file);
    if (!check.ok) throw new MutationError("invalid", check.message, { logo: check.message });

    const path = logoObjectPath(ctx.organisationId, check.ext);
    // Re-review L-3: the member's own write comes first, under row-level security and the
    // Settings area guard, so the secret key stores nothing for a member the database refuses.
    await updateOrganisation(ctx, { logo_path: path });
    const bucket = createAdminSupabase().storage.from(ORG_ASSETS_BUCKET);
    const upload = await bucket.upload(path, ctx.data.file, {
      contentType: check.contentType,
      upsert: true,
      cacheControl: "300",
    });
    if (upload.error) throw new Error(`Could not store the logo: ${upload.error.message}`);

    // Best effort: a stale logo of the other type is unreachable once logo_path moves on.
    await bucket.remove([logoObjectPath(ctx.organisationId, check.ext === "png" ? "svg" : "png")]);

    return {
      organisationId: ctx.organisationId,
      path,
      contentType: check.contentType,
      bytes: ctx.data.file.byteLength,
    };
  },
  event: ({ result }) => ({
    action: "company.logo_uploaded",
    entity: "organisations",
    entityId: result.organisationId,
    after: { logo_path: result.path, content_type: result.contentType, bytes: result.bytes },
  }),
} satisfies MutationSpec<typeof logoSchema, LogoUploadResult>;
