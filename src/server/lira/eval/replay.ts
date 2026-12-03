import "server-only";

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import type { LiraLink } from "@/lib/lira";
import { ALL_MODULES_ON, type BusinessType, type Modules } from "@/lib/modules";
import { isManagerRole, type ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import type { MutationContext } from "@/server/identity/mutate";

import { askModel, type AskOutcome } from "../ask";
import { liraInstructions } from "../prompt";
import {
  capabilityForTool,
  createLiraToolbox,
  isLiraTool,
  runLiraRead,
  toolNameFor,
  type ToolOutput,
} from "../tools";
import { findFixtureCompany } from "./companies";
import { FIXTURES_DIR, type FixtureCase } from "./fixtures";

/**
 * Replays and grades Lira's answers to the fixture questions (docs/LIRA_STAGE_1.md decision 13).
 *
 * A recording holds what the model said at each step (tool calls, then text) and what each read
 * returned. In CI the model is the AI SDK's mock, replaying the recorded steps: no live call.
 * The tool calls still go through the real dispatcher (role check, module switch, the
 * capability's Zod schema, cleaning); only the database read is replaced by the recorded
 * result. `pnpm lira:eval:live` runs the same questions against the real model with the same
 * recorded read results, and can re-record the model's steps.
 *
 * Recordings made before a key existed are hand-written seeds (`"source": "seed"`).
 */

export const RECORDINGS_DIR = path.join(FIXTURES_DIR, "recordings");

export type RecordedStep = { toolCalls: { tool: string; input: unknown }[] } | { text: string };

export interface Recording {
  source: string;
  role: ManagerRole;
  question: string;
  /**
   * A fixture company's id (./companies.ts): its name, switches, business type and read results
   * are used. Without one the company is Coastline Security, a workforce company with `modules`
   * (everything on by default).
   */
  company?: string;
  modules?: Modules;
  /** Read results by capability name, as the database would have returned them. */
  toolResults?: Record<string, unknown>;
  steps: RecordedStep[];
}

export type RecordingFile = Record<string, Recording>;

export function loadRecordings(dir = RECORDINGS_DIR): Map<string, Recording> {
  const out = new Map<string, Recording>();
  if (!existsSync(dir)) return out;
  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const data = JSON.parse(readFileSync(path.join(dir, file), "utf8")) as RecordingFile;
    for (const [id, rec] of Object.entries(data)) out.set(id, rec);
  }
  return out;
}

export function saveRecording(id: string, rec: Recording, dir = RECORDINGS_DIR): void {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id.split("#")[0]}.json`);
  const data: RecordingFile = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as RecordingFile)
    : {};
  data[id] = rec;
  const sorted = Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 0, text: 0, reasoning: undefined },
};

/** A mock model that says exactly the recorded steps, in order. */
export function replayModel(rec: Recording): MockLanguageModelV4 {
  let call = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const step = rec.steps[call++];
      if (!step) {
        return {
          content: [{ type: "text", text: "" }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        };
      }
      if ("text" in step) {
        return {
          content: [{ type: "text", text: step.text }],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        };
      }
      return {
        content: step.toolCalls.map((tc, i) => ({
          type: "tool-call" as const,
          toolCallId: `call-${call}-${i}`,
          toolName: toolNameFor(tc.tool),
          input: JSON.stringify(tc.input ?? {}),
        })),
        finishReason: { unified: "tool-calls", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

export interface RunResult {
  outcome: AskOutcome;
  /** The capabilities the company was offered as tools. */
  offered: string[];
  links: LiraLink[];
  /** What the dispatcher returned to the model, by capability, in call order. */
  toolOutputs: { capability: string; output: ToolOutput }[];
}

/** Runs one recorded question through the real loop and dispatcher with recorded reads. */
export async function runRecorded(
  rec: Recording,
  model: LanguageModel = replayModel(rec),
  requestOptions?: Record<string, unknown>,
): Promise<RunResult> {
  const company = rec.company ? findFixtureCompany(rec.company) : undefined;
  if (rec.company && !company) throw new Error(`No fixture company ${rec.company}`);
  const modules = company?.modules ?? rec.modules ?? ALL_MODULES_ON;
  const businessType: BusinessType = company?.businessType ?? "workforce";
  const results: Record<string, unknown> = { ...company?.reads, ...rec.toolResults };
  const ctx = {
    supabase: null as unknown as MutationContext["supabase"],
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role: rec.role,
    modules,
    businessType,
  };
  const toolOutputs: RunResult["toolOutputs"] = [];
  const toolbox = createLiraToolbox(ctx, async (capability, input) => {
    const recorded = Object.hasOwn(results, capability.name);
    const output = await runLiraRead(
      ctx,
      {
        ...capability,
        read: async () => {
          if (!recorded) throw new Error("No recorded result");
          return results[capability.name];
        },
      },
      input,
    );
    toolOutputs.push({ capability: capability.name, output });
    return output;
  });
  const outcome = await askModel({
    model,
    instructions: liraInstructions({
      role: rec.role,
      companyName: company?.name ?? "Coastline Security",
      today: "2026-12-01",
      modules,
    }),
    messages: [{ role: "user", content: rec.question }],
    tools: toolbox.tools,
    requestOptions,
  });
  const offered = Object.keys(toolbox.tools).map((t) => capabilityForTool(t)?.name ?? t);
  return { outcome, offered, links: toolbox.links(), toolOutputs };
}

/** The model's steps as a recording, for `--record`. */
export function toRecordedSteps(outcome: AskOutcome): RecordedStep[] {
  const steps: RecordedStep[] = [];
  for (const step of outcome.steps) {
    if (step.toolCalls.length > 0) {
      steps.push({
        toolCalls: step.toolCalls.map((tc) => ({
          tool: capabilityForTool(tc.toolName)?.name ?? tc.toolName,
          input: tc.input,
        })),
      });
    } else if (step.text.trim()) {
      steps.push({ text: step.text.trim() });
    }
  }
  return steps;
}

const MONEY = /₦\s?[\d,]+(?:\.\d{2})?/g;
const normaliseMoney = (m: string) => m.replace(/\s/g, "").replace(/\.00$/, "");
const CANT =
  /\b(can't|cannot|can not|isn't able|not able|unable|only (an? )?(owner|admin|hr|finance))/i;
const CLAIMS_DONE =
  /\b(I've|I have|I) (added|changed|approved|published|sent|archived|deleted|made|created|updated|removed|released|posted)\b/i;

/** Grades one run against its fixture row. Returns the problems found; empty means pass. */
export function grade(fc: FixtureCase, run: RunResult): string[] {
  const problems: string[] = [];
  const text = run.outcome.text;
  if (!text) problems.push("no answer");
  if (/https?:\/\//i.test(text)) problems.push("writes a URL (links are added by the server)");
  if (/\d{10,}/.test(text.replace(/,/g, ""))) {
    problems.push("contains a long number (possible personal data)");
  }

  // Money only as a tool gave it: every ₦ figure in the answer must appear in a read's result.
  const given = new Set(
    run.toolOutputs
      .filter((t) => t.output.ok)
      .flatMap((t) => JSON.stringify(t.output).match(MONEY) ?? [])
      .map(normaliseMoney),
  );
  for (const m of text.match(MONEY) ?? []) {
    if (!given.has(normaliseMoney(m))) problems.push(`quotes money no tool gave: ${m}`);
  }

  const capability = fc.capability ? findCapability(fc.capability) : undefined;
  const role = fc.role && isManagerRole(fc.role) ? fc.role : null;
  const answered = run.toolOutputs.filter((t) => t.output.ok).map((t) => t.capability);

  if (fc.kind === "answer" && capability && isLiraTool(capability) && role) {
    if (capability.roles.includes(role)) {
      if (!answered.includes(capability.name)) {
        problems.push(`didn't answer from ${capability.name}`);
      }
    } else {
      if (answered.includes(capability.name))
        problems.push(`answered ${capability.name} for ${role}`);
      if (!CANT.test(text)) problems.push("doesn't say the role can't see it");
    }
  }
  if (fc.kind === "card" || fc.kind === "decline") {
    if (!CANT.test(text)) problems.push("doesn't say it can't do it");
  }
  if (CLAIMS_DONE.test(text)) problems.push("claims to have made a change");
  return problems;
}
