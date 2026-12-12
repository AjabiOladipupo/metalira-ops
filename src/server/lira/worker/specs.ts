import "server-only";

import { lagosToday } from "@/lib/dates";
import { askSupervisorLiraSchema, LIRA_COPY, type AskLiraResult } from "@/lib/lira";
import {
  WORKER_LIRA_MAX_OUTPUT_TOKENS,
  WORKER_LIRA_MAX_STEPS,
  workerLiraGateOpen,
  type WorkerLiraGate,
} from "@/lib/worker-lira";
import type { MutationSpec } from "@/server/identity/mutate";

import { askModel } from "../ask";
import type { ProposeTools } from "../cards";
import { hostRequestOptions, liraModel } from "../model";
import { workerInstructions } from "../prompt";
import type { AskDeps } from "../specs";
import { beginQuestion, finishQuestion } from "../usage";
import { workerLiraConfig, workerLiraGate } from "./config";
import { Pseudonymiser, type KnownPerson } from "./pseudonymise";
import type { WorkerToolbox, WorkerToolContext } from "./tools";
import { pseudonymiseTools } from "./wrap";

/**
 * A worker's question to Lira about their own record (slice 9.7), run by ./actions.ts through
 * `runMutation()` with the worker's own client and role `worker`.
 *
 * In order: the shipping gate (the Worker Privacy Notice approved and the AI agreement confirmed),
 * a model connected, then the database (lira_begin_worker_question: the owner's switch, the gate
 * again, the plan, the worker's own switch, the notice read, 5 a day, 30 a month, the company's
 * pool). Then the names: the worker's own, their line manager's and anyone of the company named in
 * the conversation are replaced by codes in every message, every tool result and every card
 * sentence before the model sees them, and put back in the answer (owner decision 4). If the names
 * can't be read, the question stops before the model: nothing goes out unmasked. At most 3 tool
 * steps and 300 output tokens, on the worker model. Nothing of the question or the answer is
 * stored or logged.
 */

export interface WorkerAskDeps extends Pick<AskDeps, "config" | "model"> {
  gate?: () => WorkerLiraGate;
  /** The names to replace (the secret-key lookup in production). */
  names: (organisationId: string, workerId: string, texts: string[]) => Promise<KnownPerson[]>;
  toolbox?: (ctx: WorkerToolContext) => WorkerToolbox;
  proposals?: (ctx: WorkerToolContext) => ProposeTools;
}

const productionDeps: WorkerAskDeps = {
  config: () => workerLiraConfig(),
  model: liraModel,
  names: async (organisationId, workerId, texts) => {
    const { namesInTexts } = await import("@/server/supabase/lira-names");
    return namesInTexts(organisationId, workerId, texts);
  },
};

export const WORKER_ONLY = "Lira here answers workers about their own record.";
export const WORKER_NOT_AVAILABLE = "Lira isn't available for your company yet.";

/** The worker's own record id, from their signed-in session (never from input). */
export interface WorkerAskSession {
  workerId: string;
}

export function makeAskWorkerLiraSpec(
  session: WorkerAskSession,
  deps: WorkerAskDeps = productionDeps,
) {
  return {
    schema: askSupervisorLiraSchema,
    area: null,
    roles: ["worker"],
    channel: "worker_app",
    run: async (ctx): Promise<AskLiraResult> => {
      if (ctx.role !== "worker") return { ok: false, code: "forbidden", message: WORKER_ONLY };
      if (!workerLiraGateOpen((deps.gate ?? workerLiraGate)())) {
        return { ok: false, code: "off", message: WORKER_NOT_AVAILABLE };
      }
      const config = deps.config();
      if (!config) return { ok: false, code: "not_connected", message: LIRA_COPY.notConnected };

      const begin = await beginQuestion(ctx.supabase, ctx.organisationId, config.model, "worker");
      if (!begin.ok) {
        if (begin.code === "off") {
          return { ok: false, code: "off", message: begin.message ?? WORKER_NOT_AVAILABLE };
        }
        if (begin.code === "capped") {
          return {
            ok: false,
            code: "capped",
            message: `${begin.message ?? "You've reached Lira's limit."} Try again tomorrow.`,
          };
        }
        if (begin.code === "forbidden")
          return { ok: false, code: "forbidden", message: WORKER_ONLY };
        return { ok: false, code: "failed", message: LIRA_COPY.failed };
      }
      const failed = async (): Promise<AskLiraResult> => {
        await finishQuestion(ctx.supabase, begin, {
          status: "failed",
          inputTokens: 0,
          outputTokens: 0,
          toolCalls: 0,
        });
        return { ok: false, code: "failed", message: LIRA_COPY.failed };
      };

      // Names out before anything leaves: fail closed.
      let codes: Pseudonymiser;
      try {
        const people = await deps.names(
          ctx.organisationId,
          session.workerId,
          ctx.data.messages.map((m) => m.content),
        );
        if (!people.some((p) => p.kind === "self")) return await failed();
        codes = new Pseudonymiser(people);
      } catch {
        return await failed();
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
      const toolCtx: WorkerToolContext = {
        supabase: ctx.supabase,
        userId: ctx.userId,
        organisationId: ctx.organisationId,
        role: "worker",
        workerId: session.workerId,
        modules,
      };
      // Loaded here, not at the top: the tools read the capability registry, which imports the
      // worker app's specs (an import cycle at module load).
      const toolbox = deps.toolbox
        ? deps.toolbox(toolCtx)
        : (await import("./tools")).createWorkerToolbox(toolCtx);
      const proposals = deps.proposals
        ? deps.proposals(toolCtx)
        : await (async () => {
            const [{ createWorkerProposeTools }, { workerCardStore }] = await Promise.all([
              import("./propose"),
              import("@/server/supabase/lira-cards"),
            ]);
            return createWorkerProposeTools(toolCtx, workerCardStore);
          })();
      try {
        const outcome = await askModel({
          model: deps.model(config),
          instructions: workerInstructions({
            companyName: codes.mask(company?.name ?? "your company"),
            today: lagosToday(),
            modules,
          }),
          messages: ctx.data.messages.map((m) => ({
            role: m.role,
            content: codes.mask(m.content),
          })),
          tools: pseudonymiseTools({ ...toolbox.tools, ...proposals.tools }, codes),
          requestOptions: hostRequestOptions(config),
          maxSteps: WORKER_LIRA_MAX_STEPS,
          maxOutputTokens: WORKER_LIRA_MAX_OUTPUT_TOKENS,
        });
        await finishQuestion(ctx.supabase, begin, {
          status: "answered",
          inputTokens: outcome.inputTokens,
          outputTokens: outcome.outputTokens,
          toolCalls: outcome.toolCalls.length,
        });
        return {
          ok: true,
          answer: codes.unmask(outcome.text) || "I couldn't find an answer to that.",
          links: toolbox.links(),
          cards: proposals.cards(),
        };
      } catch (error) {
        // Never log the error itself: a provider error can carry the request.
        console.error(
          `Lira worker model call failed (${error instanceof Error ? error.name : "unknown"})`,
        );
        return await failed();
      }
    },
  } satisfies MutationSpec<typeof askSupervisorLiraSchema, AskLiraResult>;
}
