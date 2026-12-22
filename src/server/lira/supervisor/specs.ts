import "server-only";

import { readCompanyWords } from "@/server/identity/read-company-words";
import { lagosToday } from "@/lib/dates";
import { askSupervisorLiraSchema, LIRA_COPY, type AskLiraResult } from "@/lib/lira";
import type { MutationSpec } from "@/server/identity/mutate";

import { askModel } from "../ask";
import type { ProposeTools } from "../cards";
import { liraConfig, liraSupervisorsOn } from "../config";
import { hostRequestOptions, liraModel } from "../model";
import {
  SUPERVISOR_MAX_OUTPUT_TOKENS,
  SUPERVISOR_MAX_STEPS,
  supervisorInstructions,
} from "../prompt";
import type { AskDeps } from "../specs";
import { beginQuestion, finishQuestion } from "../usage";
import type { SupervisorToolbox, SupervisorToolContext } from "./tools";

/**
 * A crew supervisor's question to Lira (slice L2.21), run by ./actions.ts through
 * `runMutation()` with the supervisor's own client and role `worker`. The deploy flag
 * LIRA_SUPERVISORS must not be 0 and a model must be set; the database then checks the supervisor, the
 * company's Lira switch and the caps (lira_begin_supervisor_question) before the model is
 * called. Nothing of the question or the answer is stored or logged.
 */

export interface SupervisorAskDeps extends Pick<AskDeps, "config" | "model"> {
  /** Whether the deploy flag is on (tests set it). */
  flag?: () => boolean;
  toolbox?: (ctx: SupervisorToolContext) => SupervisorToolbox;
  proposals?: (ctx: SupervisorToolContext) => ProposeTools;
}

const productionDeps: SupervisorAskDeps = {
  config: () => liraConfig(),
  model: liraModel,
};

export const SUPERVISOR_ONLY = "Lira here is for crew supervisors.";

export function makeAskSupervisorLiraSpec(deps: SupervisorAskDeps = productionDeps) {
  return {
    schema: askSupervisorLiraSchema,
    area: null,
    roles: ["worker"],
    channel: "worker_app",
    run: async (ctx): Promise<AskLiraResult> => {
      if (!(deps.flag ?? liraSupervisorsOn)()) {
        return { ok: false, code: "forbidden", message: SUPERVISOR_ONLY };
      }
      const config = deps.config();
      if (!config) return { ok: false, code: "not_connected", message: LIRA_COPY.notConnected };
      if (ctx.role !== "worker") {
        return { ok: false, code: "forbidden", message: SUPERVISOR_ONLY };
      }

      const begin = await beginQuestion(
        ctx.supabase,
        ctx.organisationId,
        config.model,
        "supervisor",
      );
      if (!begin.ok) {
        // Slice AP.4 (review L7): a pause by Metalira support says so (the database's sentence).
        if (begin.code === "off") {
          return { ok: false, code: "off", message: begin.message ?? LIRA_COPY.off };
        }
        if (begin.code === "capped") {
          return {
            ok: false,
            code: "capped",
            message: `${begin.message ?? "You've reached Lira's limit."} Try again later.`,
          };
        }
        if (begin.code === "forbidden") {
          return { ok: false, code: "forbidden", message: SUPERVISOR_ONLY };
        }
        return { ok: false, code: "failed", message: LIRA_COPY.failed };
      }

      const { data: company } = await ctx.supabase
        .from("organisations")
        .select("name, shifts_enabled, people_enabled, payroll_enabled")
        .eq("id", ctx.organisationId)
        .maybeSingle();
      const modules = {
        shifts: company?.shifts_enabled ?? false,
        people: company?.people_enabled ?? false,
        payroll: company?.payroll_enabled ?? false,
      };
      const toolCtx: SupervisorToolContext = {
        supabase: ctx.supabase,
        userId: ctx.userId,
        organisationId: ctx.organisationId,
        role: "worker",
        modules,
      };
      // Loaded here, not at the top: the tools read the capability registry, which imports
      // the worker app's specs (an import cycle at module load).
      const toolbox = deps.toolbox
        ? deps.toolbox(toolCtx)
        : (await import("./tools")).createSupervisorToolbox(toolCtx);
      const proposals = deps.proposals
        ? deps.proposals(toolCtx)
        : await (async () => {
            const [{ createSupervisorProposeTools }, { supervisorCardStore }] = await Promise.all([
              import("./propose"),
              import("@/server/supabase/lira-cards"),
            ]);
            return createSupervisorProposeTools(toolCtx, supervisorCardStore);
          })();
      try {
        const outcome = await askModel({
          model: deps.model(config),
          instructions: supervisorInstructions({
            companyName: company?.name ?? "your company",
            today: lagosToday(),
            modules,
            words: await readCompanyWords(ctx.supabase, ctx.organisationId),
          }),
          messages: ctx.data.messages,
          tools: { ...toolbox.tools, ...proposals.tools },
          requestOptions: hostRequestOptions(config),
          maxSteps: SUPERVISOR_MAX_STEPS,
          maxOutputTokens: SUPERVISOR_MAX_OUTPUT_TOKENS,
        });
        await finishQuestion(ctx.supabase, begin, {
          status: "answered",
          inputTokens: outcome.inputTokens,
          outputTokens: outcome.outputTokens,
          toolCalls: outcome.toolCalls.length,
        });
        return {
          ok: true,
          answer: outcome.text || "I couldn't find an answer to that.",
          links: toolbox.links(),
          cards: proposals.cards(),
        };
      } catch (error) {
        // Never log the error itself: a provider error can carry the request.
        console.error(
          `Lira supervisor model call failed (${error instanceof Error ? error.name : "unknown"})`,
        );
        await finishQuestion(ctx.supabase, begin, {
          status: "failed",
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
        });
        return { ok: false, code: "failed", message: LIRA_COPY.failed };
      }
    },
  } satisfies MutationSpec<typeof askSupervisorLiraSchema, AskLiraResult>;
}
