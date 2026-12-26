/**
 * Isolation registry for slice 5.5: surveys. Written only by the database's own functions, so the seeds
 * write as the database owner, with Surveys on. The box and the invitations live in private and have no
 * API access at all (tests/rls/surveys.test.ts).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient, type Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "surveys" | "survey_questions" | "survey_results",
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("id")
    .limit(1);
  if (error) throw new Error(error.message);
  const id = data?.[0]?.id;
  if (!id) throw new Error(`fixture row not found in ${table}`);
  return id;
}

async function asOwner(sql: string, params: unknown[]): Promise<void> {
  const db = await pgClient();
  try {
    await db.query(sql, params);
  } finally {
    await db.end();
  }
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "surveys",
    ...byOrg,
    seed: async ({ side }) => {
      await asOwner("update public.organisations set surveys_enabled = true where id = $1", [
        side.orgId,
      ]);
      await asOwner(
        "insert into public.surveys (organisation_id, title, created_by) values ($1, 'Rota', $2)",
        [side.orgId, side.id],
      );
    },
    rowOf: ({ admin, side }) => firstId(admin, "surveys", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      title: "Planted",
      created_by: randomUUID(),
    }),
    patch: { title: "Changed" },
  },
  {
    table: "survey_questions",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.survey_questions (organisation_id, survey_id, position, kind, prompt)
         values ($1, $2, 1, 'yesno', 'Happy?')`,
        [side.orgId, await firstId(admin, "surveys", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "survey_questions", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      survey_id: randomUUID(),
      position: 2,
      kind: "yesno",
      prompt: "Planted",
    }),
    patch: { prompt: "Changed" },
  },
  {
    table: "survey_results",
    ...byOrg,
    seed: async ({ admin, side }) =>
      asOwner(
        `insert into public.survey_results (organisation_id, survey_id, question_id, answers)
         select $1, q.survey_id, q.id, 5 from public.survey_questions q where q.id = $2`,
        [side.orgId, await firstId(admin, "survey_questions", side.orgId)],
      ),
    rowOf: ({ admin, side }) => firstId(admin, "survey_results", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      survey_id: randomUUID(),
      question_id: randomUUID(),
      answers: 5,
    }),
    patch: { answers: 6 },
  },
];
