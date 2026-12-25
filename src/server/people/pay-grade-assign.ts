import "server-only";

import { z } from "zod";

import { PAY_EDITORS } from "@/lib/pay-access";
import type { MutationSpec } from "@/server/identity/mutate";
import { gradeDbError } from "@/server/payroll/pay-grades";

import { isoDateSchema } from "./schemas";

/** Slice 3.7: putting a person on a step is a pay change, so it is a People action. */
export const assignPayGradeSchema = z.object({
  workerId: z.uuid("Choose an employee"),
  /** "<grade id>:<step>", as the form's one list. */
  gradeStep: z
    .string("Choose a grade and step")
    .regex(/^[0-9a-f-]{36}:[0-9]{1,2}$/, "Choose a grade and step"),
  effectiveFrom: isoDateSchema,
});

export const assignPayGradeSpec: MutationSpec<typeof assignPayGradeSchema, null> = {
  area: "people",
  module: "people",
  schema: assignPayGradeSchema,
  roles: PAY_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const [grade, stepNumber] = data.gradeStep.split(":");
    const { error } = await supabase.rpc("assign_pay_grade", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_grade_id: grade!,
      p_step: Number(stepNumber),
      p_from: data.effectiveFrom,
    });
    if (error) gradeDbError(error);
    return null;
  },
};
