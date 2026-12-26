import "server-only";

import { saveSurveySchema, surveyIdSchema } from "@/lib/surveys";
import type { createServerSupabase } from "@/lib/supabase/server";
import type { MutationSpec } from "@/server/identity/mutate";

/** Running surveys (slice 5.5): owner, super admin and HR; the database repeats every rule. */
const RUNNERS = ["owner", "super_admin", "hr"] as const;

export const saveSpec: MutationSpec<typeof saveSurveySchema, string> = {
  area: "people",
  roles: RUNNERS,
  schema: saveSurveySchema,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("save_survey", {
      p_organisation_id: organisationId,
      p_survey_id: data.id ?? undefined,
      p_title: data.title,
      p_intro: data.intro,
      p_audience: data.audience,
      p_group_id: data.groupId ?? undefined,
      p_questions: data.questions,
    });
    if (error) throw error;
    return id;
  },
};

function idSpec<R>(
  call: (
    supabase: Awaited<ReturnType<typeof createServerSupabase>>,
    args: { p_organisation_id: string; p_survey_id: string },
  ) => PromiseLike<{ data: R; error: unknown }>,
): MutationSpec<typeof surveyIdSchema, R> {
  return {
    area: "people",
    roles: RUNNERS,
    schema: surveyIdSchema,
    run: async ({ supabase, organisationId, data }) => {
      const result = await call(supabase, {
        p_organisation_id: organisationId,
        p_survey_id: data.id,
      });
      if (result.error) throw result.error;
      return result.data;
    },
  };
}

export const openSpec = idSpec((s, args) => s.rpc("open_survey", args));
export const closeSpec = idSpec((s, args) => s.rpc("close_survey", args));
export const deleteSpec = idSpec((s, args) => s.rpc("delete_survey_draft", args));
