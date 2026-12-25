import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { sumKobo, toKobo, type Kobo } from "@/lib/money";
import { PAY_EDITORS, PAY_READERS } from "@/lib/pay-access";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { isoDateSchema, nairaSchema, toPayRateRecord } from "@/server/people/schemas";
import type { Database, Json } from "@/types/db";

/**
 * Pay grades (slice 3.7): a dated grade and step table. A company that never switches it on sees
 * nothing new, and pay runs read only pay rates. The database applies every rule: a person's pay
 * is written through `add_pay_rate`, and a later amount for a step needs a second person.
 */

type Client = SupabaseClient<Database>;

export interface GradeAmounts {
  basic: Kobo;
  housing: Kobo;
  transport: Kobo;
  otherAllowances: Kobo;
  items: { id: string; amount: Kobo }[];
}

export interface GradeVersion extends GradeAmounts {
  id: string;
  effectiveFrom: string;
}

export interface Grade {
  id: string;
  name: string;
  /** Steps in order, each with its versions, oldest first. */
  steps: { step: number; versions: GradeVersion[] }[];
}

export interface GradeChange extends GradeAmounts {
  id: string;
  gradeId: string;
  step: number;
  effectiveFrom: string;
  proposedBy: string;
}

export interface ChangePerson {
  workerId: string;
  staffId: string;
  name: string;
  state: "raise" | "changed" | "later";
  nowKobo: Kobo | null;
  newKobo: Kobo;
}

export function gradeTotal(a: GradeAmounts): Kobo {
  return sumKobo([
    a.basic,
    a.housing,
    a.transport,
    a.otherAllowances,
    ...a.items.map((i) => i.amount),
  ]);
}

export async function payGradesOn(supabase: Client, organisationId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("organisations")
    .select("pay_grades_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the pay grades switch (${error.code})`);
  return data?.pay_grades_enabled ?? false;
}

/** Money columns are read as text, so no kobo value passes through a JavaScript number. */
const AMOUNTS =
  "basic:basic_kobo::text, housing:housing_kobo::text, transport:transport_kobo::text, other:other_allowances_kobo::text, items";

function amounts(row: {
  basic: string;
  housing: string;
  transport: string;
  other: string;
  items: Json;
}): GradeAmounts {
  const items = (row.items ?? []) as { pay_item_id: string; amount_kobo: string }[];
  return {
    basic: toKobo(row.basic),
    housing: toKobo(row.housing),
    transport: toKobo(row.transport),
    otherAllowances: toKobo(row.other),
    items: items.map((i) => ({ id: i.pay_item_id, amount: toKobo(i.amount_kobo) })),
  };
}

/** At most 40 grades of 50 steps; versions are read in pages so none is cut at 1,000. */
export async function listGrades(supabase: Client, organisationId: string): Promise<Grade[]> {
  const grades = await supabase
    .from("pay_grades")
    .select("id, name")
    .eq("organisation_id", organisationId)
    .order("name")
    .order("id");
  if (grades.error) throw new Error(`Could not read the grades (${grades.error.code})`);
  const byGrade = new Map<string, Map<number, GradeVersion[]>>();
  for (let from = 0; ; from += 1000) {
    const page = await supabase
      .from("pay_grade_steps")
      .select(`id, grade_id, step, effective_from, ${AMOUNTS}`)
      .eq("organisation_id", organisationId)
      .order("step")
      .order("effective_from")
      .order("id")
      .range(from, from + 999);
    if (page.error) throw new Error(`Could not read the steps (${page.error.code})`);
    for (const row of page.data) {
      const steps = byGrade.get(row.grade_id) ?? new Map<number, GradeVersion[]>();
      byGrade.set(row.grade_id, steps);
      const versions = steps.get(row.step) ?? [];
      steps.set(row.step, versions);
      versions.push({ id: row.id, effectiveFrom: row.effective_from, ...amounts(row) });
    }
    if (page.data.length < 1000) break;
  }
  return grades.data.map((g) => ({
    id: g.id,
    name: g.name,
    steps: [...(byGrade.get(g.id) ?? [])].map(([step, versions]) => ({ step, versions })),
  }));
}

export async function listPendingChanges(
  supabase: Client,
  organisationId: string,
): Promise<GradeChange[]> {
  const { data, error } = await supabase
    .from("pay_grade_changes")
    .select(`id, grade_id, step, effective_from, proposed_by, ${AMOUNTS}`)
    .eq("organisation_id", organisationId)
    .eq("status", "pending")
    .order("created_at")
    .order("id");
  if (error) throw new Error(`Could not read the proposals (${error.code})`);
  return data.map((r) => ({
    id: r.id,
    gradeId: r.grade_id,
    step: r.step,
    effectiveFrom: r.effective_from,
    proposedBy: r.proposed_by,
    ...amounts(r),
  }));
}

export async function loadChangePeople(
  supabase: Client,
  organisationId: string,
  changeId: string,
): Promise<ChangePerson[]> {
  const { data, error } = await supabase.rpc("pay_grade_change_people", {
    p_organisation_id: organisationId,
    p_change_id: changeId,
  });
  if (error) throw new Error(`Could not read who is on the step (${error.code})`);
  const rows = (data ?? []) as {
    worker_id: string;
    staff_id: string;
    name: string;
    state: ChangePerson["state"];
    now_kobo: string | null;
    new_kobo: string;
  }[];
  return rows.map((r) => ({
    workerId: r.worker_id,
    staffId: r.staff_id,
    name: r.name,
    state: r.state,
    nowKobo: r.now_kobo === null ? null : toKobo(r.now_kobo),
    newKobo: toKobo(r.new_kobo),
  }));
}

/** The grade and step that wrote this pay version, if one did. */
export async function gradeOfPayRate(
  supabase: Client,
  organisationId: string,
  payRateId: string,
): Promise<{ gradeId: string; step: number } | null> {
  const { data, error } = await supabase
    .from("pay_grade_assignments")
    .select("grade_id, step")
    .eq("organisation_id", organisationId)
    .eq("pay_rate_id", payRateId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the pay grade (${error.code})`);
  return data ? { gradeId: data.grade_id, step: data.step } : null;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export function gradeDbError(error: { code: string; message: string }): never {
  if (/^(MLPG[0-9]|MLPI3|MLPOW|MLCR8|MLPR[1-4]|MLAR[12]|P0002|22023)$/.test(error.code)) {
    throw new MutationError("invalid", error.message, {}, { cause: error });
  }
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't do that.", {}, { cause: error });
  }
  throw new Error(`Database refused the change (${error.code})`);
}

const step = z.coerce.number("Choose a step").int("Choose a step").min(1).max(50);
const gradeId = z.uuid("Choose a grade");

export const setPayGradesSchema = z.object({
  enabled: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === "true"),
});

export const setPayGradesSpec: MutationSpec<typeof setPayGradesSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: setPayGradesSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_pay_grades", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled,
    });
    if (error) gradeDbError(error);
    return null;
  },
};

export const addPayGradeSchema = z.object({
  name: z
    .string("Enter a name.")
    .trim()
    .min(1, "Enter a name.")
    .max(40, "Use at most 40 characters."),
});

export const addPayGradeSpec: MutationSpec<typeof addPayGradeSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: addPayGradeSchema,
  roles: PAY_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("add_pay_grade", {
      p_organisation_id: organisationId,
      p_name: data.name,
    });
    if (error) gradeDbError(error);
    return null;
  },
};

/** A step's amounts from a date: a new step, or a proposal to change one. */
export const gradeAmountsSchema = z.object({
  gradeId,
  step,
  effectiveFrom: isoDateSchema,
  basic: nairaSchema("Basic monthly"),
  housing: nairaSchema("Housing monthly").optional(),
  transport: nairaSchema("Transport monthly").optional(),
  otherAllowances: nairaSchema("Other allowances monthly").optional(),
  allowances: z.record(z.uuid(), nairaSchema("Allowance monthly")).optional(),
});

function rateOf(data: z.output<typeof gradeAmountsSchema>): Json {
  return toPayRateRecord(
    "monthly",
    {
      basic: data.basic,
      housing: data.housing ?? null,
      transport: data.transport ?? null,
      otherAllowances: data.otherAllowances ?? null,
      dailyRate: null,
      hourlyRate: null,
    },
    data.effectiveFrom,
    data.allowances,
  ) as unknown as Json;
}

function amountsSpec(
  fn: "add_pay_grade_step" | "propose_pay_grade_change",
): MutationSpec<typeof gradeAmountsSchema, null> {
  return {
    area: "payroll",
    module: "payroll",
    schema: gradeAmountsSchema,
    roles: PAY_EDITORS,
    run: async ({ supabase, organisationId, data }) => {
      const { error } = await supabase.rpc(fn, {
        p_organisation_id: organisationId,
        p_grade_id: data.gradeId,
        p_step: data.step,
        p_from: data.effectiveFrom,
        p_rate: rateOf(data),
      });
      if (error) gradeDbError(error);
      return null;
    },
  };
}

export const addPayGradeStepSpec = amountsSpec("add_pay_grade_step");
export const proposePayGradeChangeSpec = amountsSpec("propose_pay_grade_change");

export const decidePayGradeChangeSchema = z.object({
  changeId: z.uuid("Choose a proposal"),
  decision: z.enum(["approved", "rejected", "withdrawn"], "Choose approve or reject"),
  /** The people the approver saw, comma-separated. */
  workerIds: z
    .string()
    .default("")
    .transform((v) => v.split(",").filter(Boolean))
    .pipe(z.array(z.uuid())),
});

export const decidePayGradeChangeSpec: MutationSpec<
  typeof decidePayGradeChangeSchema,
  { people: number }
> = {
  area: "payroll",
  module: "payroll",
  schema: decidePayGradeChangeSchema,
  roles: PAY_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: people, error } = await supabase.rpc("decide_pay_grade_change", {
      p_organisation_id: organisationId,
      p_change_id: data.changeId,
      p_decision: data.decision,
      p_worker_ids: data.workerIds,
    });
    if (error) gradeDbError(error);
    return { people: people ?? 0 };
  },
};
