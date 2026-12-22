"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { companyActionMessage } from "@/lib/admin/refusals";
import { adminCan } from "@/lib/admin/roles";
import { createServerSupabase } from "@/lib/supabase/server";
import { NOTHING_UNPRICED, WAITING_ITEMS, waitingLines } from "@/lib/billing-waiting";
import { refreshProposalsAfterSwitchOn } from "@/server/business/collections/payments";
import { formFields } from "@/server/identity/schemas";
import type { CompanyHoldKind } from "@/server/email/templates/company-hold";

import type { AdminActionState } from "./actions";
import { issueOwnerInvite, notifyOwnersOfHold, type OwnerContact } from "./company-notices";
import { ADMIN_PATHS } from "./paths";
import {
  addLabelSchema,
  addNoteSchema,
  adminRequestSchema,
  companyIdSchema,
  companyReasonSchema,
  creditInvoiceSchema,
  extendTrialSchema,
  provisionSchema,
  removeLabelSchema,
  reviewPaymentSchema,
  setDiscountSchema,
  setModuleSchema,
  setPlanSchema,
} from "./schemas";
import { requireAdmin } from "./session";

/**
 * Slice AP.3: the admin portal's actions on a company. Each checks the admin's capability here and
 * calls one database function as the signed-in admin; the database checks the role, the aal2
 * session, the own-company refusal (MLPAC) and every rule again, writes the platform log and the
 * company's own audit_log ("Metalira support"). Emails go after the change commits. Lira is never
 * involved (the functions refuse it, MLPA0).
 */

function firstIssue(error: z.ZodError): AdminActionState {
  return { ok: false, message: error.issues[0]?.message ?? "Check the form." };
}

function customerPath(organisationId: string): string {
  return `${ADMIN_PATHS.customers}/${organisationId}`;
}

const contactsSchema = z.array(z.object({ email: z.email(), name: z.string().nullable() }));
const holdResultSchema = z.object({
  status: z.enum(["applied", "pending"]),
  organisation_id: z.uuid(),
  organisation_name: z.string(),
  owners: contactsSchema,
  kind: z.string().optional(),
  /** The suspension or ban the notice is about (null while a ban waits for a second admin). */
  hold_id: z.uuid().nullable(),
});

function emailOwners(result: z.output<typeof holdResultSchema>, kind: CompanyHoldKind): void {
  const owners: OwnerContact[] = result.owners;
  const holdId = result.hold_id;
  if (owners.length === 0 || !holdId) return;
  after(() =>
    notifyOwnersOfHold(result.organisation_id, result.organisation_name, kind, holdId, owners).then(
      () => undefined,
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// Provisioning
// ---------------------------------------------------------------------------------------------

export async function provisionCompanyAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("provision");
  const fields = formFields(formData);
  const parsed = provisionSchema.safeParse({
    name: fields.name ?? "",
    businessType: fields.businessType ?? "",
    ownerName: fields.ownerName ?? "",
    ownerEmail: fields.ownerEmail ?? "",
    trialDays: fields.trialDays || "30",
    plan: fields.plan ?? "",
    cycle: fields.cycle ?? "",
    committedWorkers: fields.committedWorkers ?? "",
    modules: formData.getAll("modules").filter((v): v is string => typeof v === "string"),
    test: fields.test === "on",
  });
  if (!parsed.success) return firstIssue(parsed.error);
  const d = parsed.data;
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_provision_company", {
    p_name: d.name,
    p_business_type: d.businessType,
    p_owner_name: d.ownerName,
    p_owner_email: d.ownerEmail,
    p_trial_days: d.trialDays,
    p_plan_code: d.plan ?? undefined,
    p_cycle: d.cycle ?? undefined,
    p_committed_workers: d.committedWorkers ?? undefined,
    p_modules: d.modules,
    p_test: d.test,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const result = z.object({ organisation_id: z.uuid(), invite_id: z.uuid() }).parse(data);
  const sent = await issueOwnerInvite(result.invite_id);
  redirect(`${customerPath(result.organisation_id)}?created=${sent}`);
}

export async function resendOwnerInviteAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("provision");
  const parsed = companyIdSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_owner_invite_resend", {
    p_organisation_id: parsed.data.organisationId,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const inviteId = z.object({ invite_id: z.uuid() }).parse(data).invite_id;
  const sent = await issueOwnerInvite(inviteId);
  revalidatePath(customerPath(parsed.data.organisationId));
  return sent === "sent"
    ? { ok: true, message: "A new owner invite is sent. The old link no longer works." }
    : sent === "skipped"
      ? { ok: true, message: "A new invite is made, but email isn't set up here." }
      : { ok: false, message: "The old link is stopped, but the new email didn't go. Try again." };
}

// ---------------------------------------------------------------------------------------------
// Subscription
// ---------------------------------------------------------------------------------------------

export async function extendTrialAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("extend");
  const parsed = extendTrialSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_extend_trial", {
    p_organisation_id: parsed.data.organisationId,
    p_days: parsed.data.days,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(customerPath(parsed.data.organisationId));
  return { ok: true, message: `Trial extended by ${parsed.data.days} days, to ${String(data)}.` };
}

export async function setPlanAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("billing");
  const parsed = setPlanSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_set_plan", {
    p_organisation_id: parsed.data.organisationId,
    p_plan_code: parsed.data.plan,
    p_cycle: parsed.data.cycle,
    // Null for monthly billing (the generated types don't mark the argument nullable).
    p_committed_workers: parsed.data.committedWorkers as number,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(customerPath(parsed.data.organisationId));
  return {
    ok: true,
    message: "Next plan set. It applies from the next invoice, or when the trial ends.",
  };
}

export async function setDiscountAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("billing");
  const parsed = setDiscountSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_set_discount", {
    p_organisation_id: parsed.data.organisationId,
    p_bps: parsed.data.percent,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(customerPath(parsed.data.organisationId));
  return { ok: true, message: "Discount saved. It applies from the next invoice." };
}

export async function creditInvoiceAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("billing");
  const parsed = creditInvoiceSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_credit_invoice", {
    p_organisation_id: parsed.data.organisationId,
    p_invoice_number: parsed.data.invoiceNumber,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const note = z.object({ number: z.string(), refund_due: z.boolean() }).parse(data);
  revalidatePath(customerPath(parsed.data.organisationId));
  return {
    ok: true,
    message: note.refund_due
      ? `Credit note ${note.number} issued. The invoice was paid: refund it by hand, outside the app.`
      : `Credit note ${note.number} issued. The invoice is no longer due.`,
  };
}

export async function reviewPaymentAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("billing");
  const parsed = reviewPaymentSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_review_payment", {
    p_unapplied_payment_id: parsed.data.paymentId,
    p_note: parsed.data.note,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(ADMIN_PATHS.payments);
  return { ok: true, message: "Marked as reviewed. No money moved." };
}

// ---------------------------------------------------------------------------------------------
// Modules
// ---------------------------------------------------------------------------------------------

/** Slice 12.0: removing billing says what still waited there, as counts. Support sees no naira of it. */
const moduleResultSchema = z.object({
  waiting: z
    .array(z.object({ item: z.enum(WAITING_ITEMS), count: z.number().int().positive() }))
    .default([]),
});

export async function setModuleAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("modules");
  const parsed = setModuleSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_set_module", {
    p_organisation_id: parsed.data.organisationId,
    p_module: parsed.data.module,
    p_enabled: parsed.data.change === "add",
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  // Slice 12.0: statements uploaded while billing was off were never compared with an invoice.
  if (parsed.data.module === "billing" && parsed.data.change === "add") {
    await refreshProposalsAfterSwitchOn(parsed.data.organisationId);
  }
  revalidatePath(customerPath(parsed.data.organisationId));
  const { waiting } = moduleResultSchema.parse(data);
  return {
    ok: true,
    message:
      parsed.data.change === "add"
        ? parsed.data.module === "lira"
          ? "Lira added. The company's owner can turn it on."
          : "Module added and switched on."
        : `Module removed. The company's owner can't turn it back on; nothing was deleted.${
            waiting.length > 0
              ? ` Still waiting there, and neither billed nor chased while it is off: ${waitingLines(
                  {
                    items: waiting.map((w) => ({ ...w, kobo: null })),
                    digest: "",
                    workKobo: null,
                    pendingKobo: null,
                    unpriced: NOTHING_UNPRICED,
                  },
                ).join("; ")}.`
              : ""
          }`,
  };
}

// ---------------------------------------------------------------------------------------------
// Suspend, ban, lift
// ---------------------------------------------------------------------------------------------

export async function suspendCompanyAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("suspend");
  const parsed = companyReasonSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_suspend", {
    p_organisation_id: parsed.data.organisationId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  emailOwners(holdResultSchema.parse(data), "suspended");
  revalidatePath(customerPath(parsed.data.organisationId));
  return { ok: true, message: "Company suspended: new work is paused. The owners are emailed." };
}

export async function banCompanyAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("suspend");
  const parsed = companyReasonSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_ban", {
    p_organisation_id: parsed.data.organisationId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const result = holdResultSchema.parse(data);
  revalidatePath(customerPath(parsed.data.organisationId));
  if (result.status === "pending") {
    return { ok: true, message: "Waiting for a second admin to confirm the ban." };
  }
  emailOwners(result, "banned");
  return {
    ok: true,
    message: "Company banned: nobody in it can sign in. The owners are emailed.",
  };
}

export async function confirmBanAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("confirm");
  const parsed = adminRequestSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_confirm", {
    p_request_id: parsed.data.requestId,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const result = holdResultSchema.parse(data);
  emailOwners(result, "banned");
  revalidatePath(customerPath(result.organisation_id));
  revalidatePath(ADMIN_PATHS.admins);
  return { ok: true, message: "Ban confirmed: nobody in the company can sign in." };
}

export async function liftHoldAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("suspend");
  const parsed = companyReasonSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { data, error } = await supabase.rpc("platform_admin_lift_hold", {
    p_organisation_id: parsed.data.organisationId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  const result = holdResultSchema.parse(data);
  const banned = result.kind === "ban";
  emailOwners(result, banned ? "ban_lifted" : "suspension_lifted");
  revalidatePath(customerPath(parsed.data.organisationId));
  return {
    ok: true,
    message: banned
      ? "Ban lifted: everyone can sign in again and the data is no longer due for deletion."
      : "Suspension lifted.",
  };
}

// ---------------------------------------------------------------------------------------------
// Labels and notes
// ---------------------------------------------------------------------------------------------

export async function addLabelAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const admin = await requireAdmin("read");
  const parsed = addLabelSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  // Review L5: the test label is owner and billing admins'; every other label support's.
  if (!adminCan(admin.role, parsed.data.kind === "test" ? "billing" : "support")) {
    return { ok: false, message: companyActionMessage({ code: "MLPA1" }) };
  }
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_add_label", {
    p_organisation_id: parsed.data.organisationId,
    p_kind: parsed.data.kind,
    p_text: parsed.data.kind === "custom" ? parsed.data.text : undefined,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(customerPath(parsed.data.organisationId));
  return { ok: true, message: "Label added." };
}

export async function removeLabelAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  // The database decides by the label (the test label: owner and billing admins; review L5).
  await requireAdmin("read");
  const parsed = removeLabelSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_remove_label", {
    p_organisation_id: parsed.data.organisationId,
    p_label_id: parsed.data.labelId,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(customerPath(parsed.data.organisationId));
  return { ok: true, message: "Label removed." };
}

export async function addNoteAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("support");
  const parsed = addNoteSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_add_note", {
    p_organisation_id: parsed.data.organisationId,
    p_body: parsed.data.body,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(customerPath(parsed.data.organisationId));
  return { ok: true, message: "Note added." };
}
