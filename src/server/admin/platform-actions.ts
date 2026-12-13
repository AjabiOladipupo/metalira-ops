"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { companyActionMessage } from "@/lib/admin/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { formFields } from "@/server/identity/schemas";

import type { AdminActionState } from "./actions";
import { ADMIN_PATHS } from "./paths";
import {
  announcementIdSchema,
  announcementSchema,
  featureSchema,
  maintenanceSchema,
} from "./platform-schemas";
import { requireAdmin } from "./session";

/**
 * Slice AP.4: the platform tools' actions. Each checks the admin's capability here and calls one
 * database function as the signed-in admin; the database checks the role, the aal2 session and
 * every rule again and writes the platform log (and, for a company's feature switch, the
 * company's own audit_log as "Metalira support"). Lira is never involved (MLPA0).
 */

function firstIssue(error: z.ZodError): AdminActionState {
  return { ok: false, message: error.issues[0]?.message ?? "Check the form." };
}

export async function postAnnouncementAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("announce");
  const fields = formFields(formData);
  const parsed = announcementSchema.safeParse({
    title: fields.title ?? "",
    body: fields.body ?? "",
    level: fields.level ?? "",
    audience: fields.audience ?? "",
    companies: formData.getAll("companies").filter((v): v is string => typeof v === "string"),
    startsAt: fields.startsAt ?? "",
    endsAt: fields.endsAt ?? "",
  });
  if (!parsed.success) return firstIssue(parsed.error);
  const d = parsed.data;
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_announcement_post", {
    p_title: d.title,
    p_body: d.body,
    p_level: d.level,
    p_audience: d.audience,
    p_organisation_ids: d.audience === "companies" ? d.companies : undefined,
    p_starts_at: d.startsAt ?? undefined,
    p_ends_at: d.endsAt ?? undefined,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(ADMIN_PATHS.announcements);
  return { ok: true, message: "Announcement posted. Managers see it from its start time." };
}

export async function withdrawAnnouncementAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("announce");
  const parsed = announcementIdSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_announcement_withdraw", {
    p_id: parsed.data.announcementId,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(ADMIN_PATHS.announcements);
  return { ok: true, message: "Announcement withdrawn." };
}

export async function setFeatureAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("features");
  const parsed = featureSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const d = parsed.data;
  const organisationId = d.scope === "company" ? d.organisationId : null;
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_set_feature", {
    p_organisation_id: organisationId as unknown as string,
    p_feature: d.feature,
    p_killed: d.paused,
    p_reason: d.reason,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(
    organisationId ? `${ADMIN_PATHS.customers}/${organisationId}` : ADMIN_PATHS.system,
  );
  return { ok: true, message: d.paused ? "Feature paused." : "Feature resumed." };
}

export async function setMaintenanceAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  await requireAdmin("maintenance");
  const parsed = maintenanceSchema.safeParse(formFields(formData));
  if (!parsed.success) return firstIssue(parsed.error);
  const d = parsed.data;
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_set_maintenance", {
    p_active: d.active === "true",
    p_message: d.active === "true" ? d.message : undefined,
    p_ends_at: d.active === "true" ? (d.endsAt ?? undefined) : undefined,
  });
  if (error) return { ok: false, message: companyActionMessage(error) };
  revalidatePath(ADMIN_PATHS.system);
  return {
    ok: true,
    message:
      d.active === "true"
        ? "Maintenance page on. The customer app shows it within a minute."
        : "Maintenance page off. The customer app is back within a minute.",
  };
}
