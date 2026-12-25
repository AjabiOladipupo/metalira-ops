import "server-only";

import { randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { lagosToday } from "@/lib/dates";
import { MASK } from "@/lib/mask";
import { refusalText } from "@/lib/refusals";
import type { Role } from "@/lib/roles";
import { decryptPii, encryptPiiForDb, type PiiContext } from "@/server/crypto/pii";
import { csvFile, exportFileName } from "@/server/exports/csv";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/**
 * The health plan register (slice 3.8; docs/PHASE_12_WAVE_3.md "What 3.8 built"): who is on which
 * HMO plan. Plan names, member number and dates only, no medical information. Owner, super admin and
 * HR. The member number is sealed for its own row (`_enc`) and never put in the audit log.
 */
type Client = SupabaseClient<Database>;

export const HEALTH_PLAN_ROLES: readonly Role[] = ["owner", "super_admin", "hr"];

function fromDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLHP0"].includes(code)) throw new MutationError("forbidden", message);
  if (/^MLHP[1-9]$/.test(code) || code === "22023" || code === "P0002") {
    throw new MutationError("invalid", message);
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;

const name = (label: string) =>
  z.string(label).trim().min(1, label).max(100, "Use 100 characters at most.");

const date = z.iso.date("Enter a date.");

export const healthSwitchSchema = z.object({ enabled: z.boolean() });

export const healthSwitchSpec: MutationSpec<typeof healthSwitchSchema, null> = {
  area: "people",
  schema: healthSwitchSchema,
  roles: HEALTH_PLAN_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_health_plans_enabled", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const healthPlanSchema = z.object({
  planId: z.preprocess(blankToUndefined, z.uuid().optional()),
  providerName: name("Enter the provider's name."),
  planName: name("Enter the plan's name."),
  retired: z.boolean(),
});

export const healthPlanSpec: MutationSpec<typeof healthPlanSchema, null> = {
  area: "people",
  schema: healthPlanSchema,
  roles: HEALTH_PLAN_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("save_hmo_plan", {
      p_organisation_id: organisationId,
      p_plan_id: (data.planId ?? null) as unknown as string,
      p_provider_name: data.providerName,
      p_plan_name: data.planName,
      p_retired: data.retired,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const enrolmentSchema = z.object({
  enrolmentId: z.preprocess(blankToUndefined, z.uuid().optional()),
  workerId: z.preprocess(blankToUndefined, z.uuid("Choose a person.").optional()),
  planId: z.uuid("Choose a plan."),
  memberNumber: z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .max(40, "Use 40 characters at most.")
      .regex(/^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/, "Use letters, numbers, spaces and . / _ - only.")
      .optional(),
  ),
  startsOn: date,
  endsOn: z.preprocess(blankToUndefined, date.optional()),
});

export const enrolmentSpec: MutationSpec<typeof enrolmentSchema, null> = {
  area: "people",
  schema: enrolmentSchema,
  roles: HEALTH_PLAN_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    if (!data.enrolmentId && !data.workerId) {
      throw new MutationError("invalid", "Choose a person.", { workerId: "Choose a person." });
    }
    const newId = randomUUID();
    const number = data.memberNumber;
    const sealed = number
      ? encryptPiiForDb(number, context(organisationId, data.enrolmentId ?? newId))
      : null;
    // A tail only of 8 letters and digits or more: a shorter one would show most of the number.
    const plain = number?.replace(/[^A-Za-z0-9]/g, "").toUpperCase() ?? "";
    const tail = plain.length >= 8 ? plain.slice(-4) : null;
    const { error } = await supabase.rpc("save_hmo_enrolment", {
      p_organisation_id: organisationId,
      p_enrolment_id: (data.enrolmentId ?? null) as unknown as string,
      p_new_id: newId,
      p_worker_id: (data.workerId ?? null) as unknown as string,
      p_plan_id: data.planId,
      p_number_enc: sealed as unknown as string,
      p_number_last4: tail as unknown as string,
      p_keep_number: !number,
      p_starts_on: data.startsOn,
      p_ends_on: (data.endsOn ?? null) as unknown as string,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const removeEnrolmentSchema = z.object({ enrolmentId: z.uuid() });

export const removeEnrolmentSpec: MutationSpec<typeof removeEnrolmentSchema, null> = {
  area: "people",
  schema: removeEnrolmentSchema,
  roles: HEALTH_PLAN_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("remove_hmo_enrolment", {
      p_organisation_id: organisationId,
      p_enrolment_id: data.enrolmentId,
    });
    if (error) fromDbError(error);
    return null;
  },
};

function context(organisationId: string, rowId: string): PiiContext {
  return { organisationId, table: "worker_hmo_enrolments", column: "member_number_enc", rowId };
}

export interface HealthPlan {
  id: string;
  providerName: string;
  planName: string;
  retired: boolean;
}

export interface Enrolment {
  id: string;
  workerId: string;
  workerName: string;
  staffId: string;
  left: boolean;
  planId: string;
  /** Masked: `••••1234` (`••••` for a short one), or empty when none is recorded. */
  memberNumber: string;
  startsOn: string;
  endsOn: string | null;
}

export async function loadHealthPlansEnabled(
  supabase: Client,
  organisationId: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("organisations")
    .select("health_plans_enabled")
    .eq("id", organisationId)
    .single();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  return data.health_plans_enabled;
}

export async function loadHealthPlans(
  supabase: Client,
  organisationId: string,
): Promise<HealthPlan[]> {
  const { data, error } = await supabase
    .from("hmo_plans")
    .select("id, provider_name, plan_name, retired_at")
    .eq("organisation_id", organisationId)
    .order("provider_name")
    .order("plan_name");
  if (error) throw new Error(`Could not read the plans (${error.code})`);
  return (data ?? []).map((p) => ({
    id: p.id,
    providerName: p.provider_name,
    planName: p.plan_name,
    retired: p.retired_at !== null,
  }));
}

type EnrolmentRow = {
  id: string;
  worker_id: string;
  plan_id: string;
  member_number_enc: string | null;
  member_number_last4: string | null;
  starts_on: string;
  ends_on: string | null;
};

export interface PersonChoice {
  id: string;
  label: string;
  active: boolean;
}

export async function loadRegister(
  supabase: Client,
  organisationId: string,
): Promise<{ entries: Enrolment[]; people: PersonChoice[] }> {
  const [rows, workers] = await Promise.all([
    readAllById(() =>
      supabase
        .from("worker_hmo_enrolments")
        .select(
          "id, worker_id, plan_id, member_number_enc, member_number_last4, starts_on, ends_on",
        )
        .eq("organisation_id", organisationId),
    ),
    readAllById(() =>
      supabase
        .from("workers")
        .select("id, staff_id, first_name, last_name, status")
        .eq("organisation_id", organisationId),
    ),
  ]);
  if (rows.error) throw new Error(`Could not read the register (${rows.error.code})`);
  if (workers.error) throw new Error(`Could not read the employees (${workers.error.code})`);
  const byId = new Map(
    (
      (workers.data ?? []) as unknown as {
        id: string;
        staff_id: string;
        first_name: string;
        last_name: string;
        status: string;
      }[]
    ).map((w) => [w.id, w]),
  );
  const entries = ((rows.data ?? []) as unknown as EnrolmentRow[])
    .map((e) => {
      const w = byId.get(e.worker_id);
      return {
        id: e.id,
        workerId: e.worker_id,
        workerName: w ? `${w.first_name} ${w.last_name}`.trim() : "Unknown",
        staffId: w?.staff_id ?? "",
        left: w?.status !== "active",
        planId: e.plan_id,
        memberNumber: e.member_number_enc ? `${MASK.repeat(4)}${e.member_number_last4 ?? ""}` : "",
        startsOn: e.starts_on,
        endsOn: e.ends_on,
      };
    })
    .sort(
      (a, b) => a.workerName.localeCompare(b.workerName) || b.startsOn.localeCompare(a.startsOn),
    );
  const people = [...byId.values()]
    .map((w) => ({
      id: w.id,
      label: `${w.first_name} ${w.last_name} (${w.staff_id})`,
      active: w.status === "active",
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return { entries, people };
}

/** The whole register as CSV, member numbers in full. Audited with the count only. */
export const healthRegisterFileSpec: MutationSpec<
  z.ZodObject<Record<string, never>>,
  { csv: string; fileName: string; count: number }
> = {
  area: "people",
  schema: z.object({}),
  roles: HEALTH_PLAN_ROLES,
  run: async ({ supabase, organisationId }) => {
    if (!(await loadHealthPlansEnabled(supabase, organisationId))) {
      throw new MutationError("invalid", "The health plan register is switched off.");
    }
    const [plans, { entries }, sealed] = await Promise.all([
      loadHealthPlans(supabase, organisationId),
      loadRegister(supabase, organisationId),
      readAllById(() =>
        supabase
          .from("worker_hmo_enrolments")
          .select("id, member_number_enc")
          .eq("organisation_id", organisationId),
      ),
    ]);
    if (sealed.error) throw new Error(`Could not read the register (${sealed.error.code})`);
    const numbers = new Map(
      ((sealed.data ?? []) as unknown as { id: string; member_number_enc: string | null }[]).map(
        (r) => [r.id, r.member_number_enc],
      ),
    );
    const planById = new Map(plans.map((p) => [p.id, p]));
    const rows = entries.map((e) => {
      const enc = numbers.get(e.id);
      let number = "";
      if (enc) {
        try {
          number = decryptPii(enc, context(organisationId, e.id));
        } catch {
          throw new MutationError(
            "invalid",
            `The member number for staff ID ${e.staffId} can't be read. Enter it again, then download.`,
          );
        }
      }
      return [
        e.staffId,
        e.workerName,
        planById.get(e.planId)?.providerName ?? "",
        planById.get(e.planId)?.planName ?? "",
        // Forced text: a spreadsheet must not drop leading zeros or round a long number.
        number && `'${number}`,
        e.startsOn,
        e.endsOn ?? "",
        e.left ? "Left" : "Working",
      ];
    });
    return {
      csv: csvFile(
        [
          "Staff ID",
          "Name",
          "Provider",
          "Plan",
          "Member number",
          "Start date",
          "End date",
          "Employment",
        ],
        rows,
      ),
      fileName: exportFileName("health-plans", lagosToday()),
      count: rows.length,
    };
  },
  event: ({ result }) => ({
    action: "people.health_plans_downloaded",
    entity: "worker_hmo_enrolments",
    after: { count: result.count },
  }),
};
