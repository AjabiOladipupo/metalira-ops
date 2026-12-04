import "server-only";

import type { LanguageModel } from "ai";
import { z } from "zod";

import { lagosToday } from "@/lib/dates";
import { askLiraSchema, LIRA_COPY, type AskLiraResult } from "@/lib/lira";
import { isBusinessType } from "@/lib/modules";
import { PEOPLE_IMPORTERS } from "@/lib/pay-access";
import { isCustomRole } from "@/lib/access";
import { isManagerRole, MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

import { askModel } from "./ask";
import { liraConfig, type LiraConfig } from "./config";
import { hostRequestOptions, liraModel } from "./model";
import { liraInstructions } from "./prompt";
import type { ProposeTools } from "./cards";
import type { LiraToolbox, LiraToolContext } from "./tools";
import { beginQuestion, finishQuestion } from "./usage";

/**
 * Lira's two changes, each through `mutate()` (docs/LIRA_STAGE_1.md):
 * - `setLiraSpec`: the owner turns Lira on or off (set_company_lira, audited as
 *   company.lira_changed).
 * - `askLiraSpec`: a manager asks a question. The usage row (audited) is inserted before the model
 *   is called, so the caps hold; the answer is never stored.
 */

export const LIRA_SETTERS = ["owner"] as const;

export const setLiraSchema = z.object({ enabled: z.boolean() });

export const setLiraSpec = {
  area: "settings",
  schema: setLiraSchema,
  roles: LIRA_SETTERS,
  run: async (ctx): Promise<{ enabled: boolean; changed: boolean }> => {
    const { data, error } = await ctx.supabase.rpc("set_company_lira", {
      p_organisation_id: ctx.organisationId,
      p_enabled: ctx.data.enabled,
    });
    if (error) {
      if (error.code === "42501") {
        throw new MutationError("forbidden", "Only an owner can turn Lira on or off.");
      }
      throw new Error(`Could not save the Lira setting (${error.code})`);
    }
    const changed =
      typeof data === "object" && data !== null && !Array.isArray(data) && data.changed === true;
    return { enabled: ctx.data.enabled, changed };
  },
} satisfies MutationSpec<typeof setLiraSchema, { enabled: boolean; changed: boolean }>;

/** Test seam: the model for a config. Production builds it from the env. */
export interface AskDeps {
  config: () => LiraConfig | null;
  model: (config: LiraConfig) => LanguageModel;
  /** The eval harness replays recorded tool results through this. */
  toolbox?: (ctx: LiraToolContext) => LiraToolbox;
  /** The card tools (slice L2.2). Tests pass a fake card store through this. */
  proposals?: (ctx: LiraToolContext) => ProposeTools;
}

const productionDeps: AskDeps = { config: () => liraConfig(), model: liraModel };

export function makeAskLiraSpec(deps: AskDeps = productionDeps) {
  return {
    schema: askLiraSchema,
    area: null,
    roles: MANAGER_ROLES,
    run: async (ctx): Promise<AskLiraResult> => {
      const config = deps.config();
      if (!config) return { ok: false, code: "not_connected", message: LIRA_COPY.notConnected };
      // Lira for custom roles comes with CR.5 (docs/ROLES.md): refused until then.
      if (!isManagerRole(ctx.role) || isCustomRole(ctx.role)) {
        return { ok: false, code: "forbidden", message: "Only managers can ask Lira." };
      }

      const begin = await beginQuestion(ctx.supabase, ctx.organisationId, config.model);
      if (!begin.ok) {
        if (begin.code === "off") return { ok: false, code: "off", message: LIRA_COPY.off };
        if (begin.code === "capped") {
          return {
            ok: false,
            code: "capped",
            message: `${begin.message ?? "You've reached Lira's limit."} Try again later.`,
          };
        }
        if (begin.code === "forbidden") {
          return { ok: false, code: "forbidden", message: "Only managers can ask Lira." };
        }
        return { ok: false, code: "failed", message: LIRA_COPY.failed };
      }

      const { data: company } = await ctx.supabase
        .from("organisations")
        .select("name, business_type, shifts_enabled, people_enabled, payroll_enabled")
        .eq("id", ctx.organisationId)
        .maybeSingle();
      // Loaded here, not at the top: the tools read the capability registry, which imports
      // these specs (an import cycle at module load).
      const createToolbox = deps.toolbox ?? (await import("./tools")).createLiraToolbox;
      const modules = {
        shifts: company?.shifts_enabled ?? false,
        people: company?.people_enabled ?? false,
        payroll: company?.payroll_enabled ?? false,
      };
      const toolCtx: LiraToolContext = {
        ...ctx,
        role: ctx.role,
        modules,
        // Fail closed: with no business type, the clock-in and post reads follow Shifts alone.
        businessType: isBusinessType(company?.business_type) ? company.business_type : "services",
      };
      const toolbox = createToolbox(toolCtx);
      // Cards (slice L2.2): one propose tool per change the person could make. Loaded here for the
      // same import cycle as the tools.
      const proposals = deps.proposals
        ? deps.proposals(toolCtx)
        : await (async () => {
            const [{ createProposeTools }, { liraCardStore }] = await Promise.all([
              import("./cards"),
              import("@/server/supabase/lira-cards"),
            ]);
            return createProposeTools(toolCtx, liraCardStore);
          })();
      try {
        const outcome = await askModel({
          model: deps.model(config),
          instructions: liraInstructions({
            role: ctx.role,
            companyName: company?.name ?? "your company",
            today: lagosToday(),
            modules,
            // Slice L2.5: only for a role that can import, with People on.
            attachedImport:
              ctx.data.importBatchId &&
              modules.people &&
              (PEOPLE_IMPORTERS as readonly string[]).includes(ctx.role)
                ? ctx.data.importBatchId
                : undefined,
          }),
          messages: ctx.data.messages,
          tools: { ...toolbox.tools, ...proposals.tools },
          requestOptions: hostRequestOptions(config),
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
        // Never log the error itself: a provider error can carry the request (the question and
        // tool results). The name and status say enough to diagnose.
        console.error(`Lira model call failed (${describeError(error)})`);
        await finishQuestion(ctx.supabase, begin, {
          status: "failed",
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
        });
        return { ok: false, code: "failed", message: LIRA_COPY.failed };
      }
    },
  } satisfies MutationSpec<typeof askLiraSchema, AskLiraResult>;
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const status = (error as { statusCode?: unknown }).statusCode;
  return typeof status === "number" ? `${error.name} ${status}` : error.name;
}
