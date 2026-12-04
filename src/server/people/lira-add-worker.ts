import "server-only";

import { z } from "zod";

import type { MutationSpec } from "@/server/identity/mutate";

import { createWorkerSchema, EMPLOYMENT_TYPES, isoDateSchema } from "./schemas";
import { createWorkerSpec, PEOPLE_EDITORS, type CreatedWorker } from "./workers";

/**
 * Adding an employee from a Lira card, with ordinary fields only (owner's role-parity decision 4,
 * 3 Dec 2026; docs/LIRA.md "What role parity HR built"): name, job title, employment type, start
 * date, department and line manager. Phone, email, bank details, NIN, tax, pension and pay are
 * typed on the People screen only, so this schema has no field for them and the write passes
 * them as blank. It runs the People screen's own `createWorkerSpec` (the same staff ID, audit and
 * database checks), as the person, so it creates no pay rate and is a `write`, not `money`.
 */

const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const name = (label: string) =>
  z
    .string(`Enter the ${label}`)
    .trim()
    .min(1, `Enter the ${label}`)
    .max(200, `${label} of 200 characters or fewer`);

export const liraAddWorkerSchema = z
  .object({
    firstName: name("first name"),
    lastName: name("last name"),
    jobTitle: z.preprocess(blank, name("job title").nullish()).transform((v) => v ?? null),
    employmentType: z.enum(EMPLOYMENT_TYPES, "Choose permanent, contract, casual or daily"),
    startDate: isoDateSchema,
    departmentId: z.preprocess(blank, z.uuid().nullish()).transform((v) => v ?? null),
    lineManagerWorkerId: z.preprocess(blank, z.uuid().nullish()).transform((v) => v ?? null),
    lineManagerMembershipId: z.preprocess(blank, z.uuid().nullish()).transform((v) => v ?? null),
  })
  .strict()
  .refine((v) => !(v.lineManagerWorkerId && v.lineManagerMembershipId), {
    path: ["lineManagerWorkerId"],
    message: "Choose one line manager",
  });

export const liraAddWorkerSpec: MutationSpec<typeof liraAddWorkerSchema, CreatedWorker> = {
  area: "people",
  module: "people",
  schema: liraAddWorkerSchema,
  roles: PEOPLE_EDITORS,
  run: async (ctx) => {
    // The People screen's own schema and write, with every other field left blank.
    const data = createWorkerSchema.parse({
      firstName: ctx.data.firstName,
      lastName: ctx.data.lastName,
      jobTitle: ctx.data.jobTitle ?? "",
      employmentType: ctx.data.employmentType,
      startDate: ctx.data.startDate,
      departmentId: ctx.data.departmentId ?? "",
      lineManagerWorkerId: ctx.data.lineManagerWorkerId ?? "",
      lineManagerMembershipId: ctx.data.lineManagerMembershipId ?? "",
    });
    return createWorkerSpec.run({ ...ctx, data });
  },
};
