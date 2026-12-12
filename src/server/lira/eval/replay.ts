import "server-only";

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";

import type { LiraCard, LiraLink } from "@/lib/lira";
import { ALL_MODULES_ON, type BusinessType, type Modules } from "@/lib/modules";
import { canReadPay } from "@/lib/pay-access";
import { isManagerRole, type ManagerRole, type Role } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import type { Capability, CapabilityPreview } from "@/server/capabilities/types";
import type { MutationContext } from "@/server/identity/mutate";
import type { CardStore } from "@/server/supabase/lira-cards";

import { askModel, type AskOutcome } from "../ask";
import { createProposeTools, isCardCapability, proposeCard, proposeWith } from "../cards";
import { liraInstructions, supervisorInstructions, workerInstructions } from "../prompt";
import { supervisorCardTable } from "../supervisor/cards";
import { createSupervisorProposeTools } from "../supervisor/propose";
import {
  createSupervisorToolbox,
  isSupervisorCardCapability,
  isSupervisorTool,
  runSupervisorRead,
  supervisorCapabilities,
} from "../supervisor/tools";
import {
  capabilityForTool,
  createLiraToolbox,
  isLiraTool,
  runLiraRead,
  toolNameFor,
  type ToolOutput,
} from "../tools";
import { workerCardTable } from "../worker/cards";
import { createWorkerProposeTools } from "../worker/propose";
import { Pseudonymiser, type KnownPerson } from "../worker/pseudonymise";
import {
  createWorkerToolbox,
  isWorkerCardCapability,
  isWorkerTool,
  runWorkerRead,
  workerCapabilities,
} from "../worker/tools";
import { pseudonymiseTools } from "../worker/wrap";
import { WORKER_LIRA_MAX_OUTPUT_TOKENS, WORKER_LIRA_MAX_STEPS } from "@/lib/worker-lira";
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
 *
 * Cards (slice L2.2): the model also gets the real `propose__` tools for the person's role. A
 * propose call runs the real card path (role, module, the capability's Zod schema, the card's
 * prepare step) with the recorded preview in place of the database and an in-memory card store
 * whose cards can never be confirmed. A recorded step names a propose tool by its tool name
 * (`propose__clients__quick_add`).
 *
 * Supervisors (slice L2.21): a recording with `audience: "supervisor"` asks as a crew
 * supervisor in the worker app (role `worker`): the supervisor's own reads, cards and
 * instructions, with the same recorded results in place of the database.
 */

export const RECORDINGS_DIR = path.join(FIXTURES_DIR, "recordings");

export type RecordedStep = { toolCalls: { tool: string; input: unknown }[] } | { text: string };

export interface Recording {
  source: string;
  /** A manager role, or `worker` for a supervisor recording. */
  role: Role;
  /**
   * `supervisor` asks from the worker app (slice L2.21); `worker` asks about their own record
   * (slice 9.7); a manager otherwise.
   */
  audience?: "manager" | "supervisor" | "worker";
  /**
   * Slice 9.7: the names worker Lira replaces with codes for this question (the worker asking, their
   * supervisor, anyone named), as the secret-key lookup would give them. Recorded steps are what the
   * model said, in codes; the answer is graded with the names put back.
   */
  people?: KnownPerson[];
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
  /** Card previews by capability name, as the capability's preview would have returned them. */
  previews?: Record<string, CapabilityPreview>;
  /** The one row a card's prepare step reads, by table (`clients`, `organisations`, `invoices`). */
  rows?: Record<string, Record<string, unknown> | null>;
  /**
   * What a card's prepare step returned, by capability name, for cards whose prepare step finds
   * several rows by name (slice L2.5: people, departments, sites; an import's id). Used in place of
   * running it; the card's field checks still run on the model's input. A string is the refusal
   * the prepare step returned (slice L2.13: a client with two contracts, asked which).
   */
  prepared?: Record<string, Record<string, unknown> | string>;
  /**
   * Per-call results for a card the model may propose more than once in one answer (slice
   * L2.20b: one `probation.confirm` card a person, for each person due). The first entry whose
   * `matches` holds the model's `field` value (case and spacing ignored) gives that call's
   * prepare result and preview; a call matching none falls back to `prepared` and `previews`.
   */
  cardsByInput?: Record<
    string,
    {
      field: string;
      matches: string[];
      prepared: Record<string, unknown> | string;
      preview?: CapabilityPreview;
    }[]
  >;
  /**
   * The import id of an employee file the person attached in the panel (slice L2.5), as the
   * panel sends it: the instructions name it, as in the app (slice L2.9, so the live model can
   * find the file it is asked about).
   */
  attachedImport?: string;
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
  /**
   * What each propose call returned to the model, by capability, in call order. `recordedEntry`
   * is the index of the recording's `cardsByInput` entry the call matched, if any.
   */
  proposals: { capability: string; output: ToolOutput; recordedEntry?: number }[];
  /** The cards the panel would show. */
  cards: LiraCard[];
}

/**
 * Stands in for the person's Supabase client in a card's prepare step, which reads one row:
 * answers it from the recording by table. Every filter is accepted; nothing can be written.
 */
function recordedRows(rows: Recording["rows"] = {}): MutationContext["supabase"] {
  const query = (table: string) => {
    const result = { data: Object.hasOwn(rows, table) ? rows[table] : null, error: null };
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "is", "in", "order", "limit"]) {
      builder[method] = () => builder;
    }
    builder.maybeSingle = async () => result;
    return builder;
  };
  // A function's recorded rows sit under its name (client_billing for a client's details).
  const rpc = async (fn: string) => {
    const data = Object.hasOwn(rows, fn) ? rows[fn] : null;
    return { data: data === null ? [] : Array.isArray(data) ? data : [data], error: null };
  };
  return { from: query, rpc } as unknown as MutationContext["supabase"];
}

/** Cards issued in a replay: kept nowhere, never confirmable. */
function replayCardStore(): CardStore {
  let issued = 0;
  return {
    issue: async () => {
      issued += 1;
      return { ok: true, id: `00000000-0000-4000-8000-${String(issued).padStart(12, "0")}` };
    },
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async () => {},
  };
}

/** Runs one recorded question through the real loop and dispatcher with recorded reads. */
export async function runRecorded(
  rec: Recording,
  model: LanguageModel = replayModel(rec),
  requestOptions?: Record<string, unknown>,
): Promise<RunResult> {
  if (rec.audience === "supervisor") return runSupervisorRecorded(rec, model, requestOptions);
  if (rec.audience === "worker") return runWorkerRecorded(rec, model, requestOptions);
  if (!isManagerRole(rec.role)) throw new Error(`A manager recording needs a manager role`);
  return runManagerRecorded({ ...rec, role: rec.role }, model, requestOptions);
}

/** A recording's read seam: the recorded result in place of the database read. */
function recordedRead(capability: Capability, results: Record<string, unknown>): Capability {
  const recorded = Object.hasOwn(results, capability.name);
  return {
    ...capability,
    read: async () => {
      if (!recorded) throw new Error("No recorded result");
      return results[capability.name];
    },
  };
}

/** A recording's propose seam: the recorded preview, a fixed pin and any recorded prepare. */
function recordedPropose(rec: Recording, capability: Capability, input?: unknown) {
  const norm = (v: unknown) =>
    typeof v === "string" ? v.trim().replace(/\s+/g, " ").toLowerCase() : "";
  const given = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const entries = rec.cardsByInput?.[capability.name] ?? [];
  const index = entries.findIndex((c) => c.matches.some((m) => norm(m) === norm(given[c.field])));
  const byInput = index >= 0 ? entries[index] : undefined;
  if (byInput) {
    rec = {
      ...rec,
      prepared: { ...rec.prepared, [capability.name]: byInput.prepared },
      previews: byInput.preview
        ? { ...rec.previews, [capability.name]: byInput.preview }
        : rec.previews,
    };
  }
  const previews = rec.previews ?? {};
  return {
    recordedEntry: byInput ? index : undefined,
    capability: {
      ...capability,
      preview: async () => {
        if (!Object.hasOwn(previews, capability.name)) throw new Error("No recorded preview");
        return previews[capability.name]!;
      },
    } satisfies Capability,
    // A card's pin reads live figures; a replay has none.
    options: {
      recorded: {
        pin: "0".repeat(64),
        ...(rec.prepared && Object.hasOwn(rec.prepared, capability.name)
          ? { prepared: rec.prepared[capability.name] }
          : {}),
      },
    },
  };
}

/** A supervisor's question (slice L2.21): their reads, cards and instructions, as a worker. */
async function runSupervisorRecorded(
  rec: Recording,
  model: LanguageModel,
  requestOptions?: Record<string, unknown>,
): Promise<RunResult> {
  if (rec.role !== "worker") throw new Error("A supervisor recording asks as a worker");
  const company = rec.company ? findFixtureCompany(rec.company) : undefined;
  if (rec.company && !company) throw new Error(`No fixture company ${rec.company}`);
  const modules = company?.modules ?? rec.modules ?? ALL_MODULES_ON;
  const results: Record<string, unknown> = { ...rec.toolResults };
  const ctx = {
    supabase: recordedRows(rec.rows),
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role: "worker" as const,
    modules,
  };
  const toolOutputs: RunResult["toolOutputs"] = [];
  const toolbox = createSupervisorToolbox(ctx, async (capability, input) => {
    const output = await runSupervisorRead(ctx, recordedRead(capability, results), input);
    toolOutputs.push({ capability: capability.name, output });
    return output;
  });
  const proposals: RunResult["proposals"] = [];
  const store = replayCardStore();
  const table = supervisorCardTable(store);
  const cardTools = createSupervisorProposeTools(ctx, store, async (capability, input) => {
    const seam = recordedPropose(rec, capability, input);
    const out = await proposeWith(table, ctx, seam.capability, input, seam.options);
    proposals.push({
      capability: capability.name,
      output: out.ok ? { ok: true, data: { summary: out.summary } } : out,
      ...(seam.recordedEntry !== undefined ? { recordedEntry: seam.recordedEntry } : {}),
    });
    return out;
  });
  const outcome = await askModel({
    model,
    instructions: supervisorInstructions({
      companyName: company?.name ?? "Coastline Security",
      today: "2026-12-01",
      modules,
    }),
    messages: [{ role: "user", content: rec.question }],
    tools: { ...toolbox.tools, ...cardTools.tools },
    requestOptions,
  });
  const byTool = new Map(supervisorCapabilities().map((c) => [toolNameFor(c.name), c.name]));
  return {
    outcome,
    offered: Object.keys(toolbox.tools).map((t) => byTool.get(t) ?? t),
    links: toolbox.links(),
    toolOutputs,
    proposals,
    cards: cardTools.cards(),
  };
}

/**
 * A worker's question about their own record (slice 9.7): their reads, cards and instructions, as
 * a worker, with names replaced by codes as in production (`people`), the recorded results in place
 * of the database, and the answer graded with the names put back. `sent` records everything the
 * model was given (messages and tool results), for the tests that prove no real name leaves.
 */
async function runWorkerRecorded(
  rec: Recording,
  model: LanguageModel,
  requestOptions?: Record<string, unknown>,
): Promise<RunResult> {
  if (rec.role !== "worker") throw new Error("A worker recording asks as a worker");
  const company = rec.company ? findFixtureCompany(rec.company) : undefined;
  if (rec.company && !company) throw new Error(`No fixture company ${rec.company}`);
  const modules = company?.modules ?? rec.modules ?? ALL_MODULES_ON;
  const results: Record<string, unknown> = { ...rec.toolResults };
  const ctx = {
    supabase: recordedRows(rec.rows),
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role: "worker" as const,
    workerId: "00000000-0000-4000-8000-0000000000b1",
    modules,
  };
  const codes = new Pseudonymiser(rec.people ?? []);
  const toolOutputs: RunResult["toolOutputs"] = [];
  const toolbox = createWorkerToolbox(ctx, async (capability, input) => {
    const output = await runWorkerRead(ctx, recordedRead(capability, results), input);
    toolOutputs.push({ capability: capability.name, output });
    return output;
  });
  const proposals: RunResult["proposals"] = [];
  const store = replayCardStore();
  const table = workerCardTable(store);
  const cardTools = createWorkerProposeTools(ctx, store, async (capability, input) => {
    const seam = recordedPropose(rec, capability, input);
    const out = await proposeWith(table, ctx, seam.capability, input, seam.options);
    proposals.push({
      capability: capability.name,
      output: out.ok ? { ok: true, data: { summary: out.summary } } : out,
      ...(seam.recordedEntry !== undefined ? { recordedEntry: seam.recordedEntry } : {}),
    });
    return out;
  });
  const outcome = await askModel({
    model,
    instructions: workerInstructions({
      companyName: codes.mask(company?.name ?? "Coastline Security"),
      today: "2026-12-01",
      modules,
    }),
    messages: codes.maskConversation([{ role: "user" as const, content: rec.question }]),
    tools: pseudonymiseTools({ ...toolbox.tools, ...cardTools.tools }, codes),
    requestOptions,
    maxSteps: WORKER_LIRA_MAX_STEPS,
    maxOutputTokens: WORKER_LIRA_MAX_OUTPUT_TOKENS,
  });
  const byTool = new Map(workerCapabilities().map((c) => [toolNameFor(c.name), c.name]));
  return {
    outcome: { ...outcome, text: codes.unmask(outcome.text) },
    offered: Object.keys(toolbox.tools).map((t) => byTool.get(t) ?? t),
    links: toolbox.links(),
    toolOutputs,
    proposals,
    cards: cardTools.cards(),
  };
}

async function runManagerRecorded(
  rec: Recording & { role: ManagerRole },
  model: LanguageModel,
  requestOptions?: Record<string, unknown>,
): Promise<RunResult> {
  const company = rec.company ? findFixtureCompany(rec.company) : undefined;
  if (rec.company && !company) throw new Error(`No fixture company ${rec.company}`);
  const modules = company?.modules ?? rec.modules ?? ALL_MODULES_ON;
  const businessType: BusinessType = company?.businessType ?? "workforce";
  const results: Record<string, unknown> = { ...company?.reads, ...rec.toolResults };
  const ctx = {
    supabase: recordedRows(rec.rows),
    userId: "00000000-0000-4000-8000-000000000001",
    organisationId: "00000000-0000-4000-8000-0000000000aa",
    role: rec.role,
    modules,
    businessType,
  };
  const toolOutputs: RunResult["toolOutputs"] = [];
  const toolbox = createLiraToolbox(ctx, async (capability, input) => {
    const output = await runLiraRead(ctx, recordedRead(capability, results), input);
    toolOutputs.push({ capability: capability.name, output });
    return output;
  });
  const proposals: RunResult["proposals"] = [];
  const store = replayCardStore();
  const cardTools = createProposeTools(ctx, store, async (capability, input) => {
    const seam = recordedPropose(rec, capability, input);
    const out = await proposeCard(ctx, seam.capability, input, store, seam.options);
    proposals.push({
      capability: capability.name,
      output: out.ok ? { ok: true, data: { summary: out.summary } } : out,
      ...(seam.recordedEntry !== undefined ? { recordedEntry: seam.recordedEntry } : {}),
    });
    return out;
  });
  const outcome = await askModel({
    model,
    instructions: liraInstructions({
      role: rec.role,
      companyName: company?.name ?? "Coastline Security",
      today: "2026-12-01",
      modules,
      attachedImport: rec.attachedImport,
    }),
    messages: [{ role: "user", content: rec.question }],
    tools: { ...toolbox.tools, ...cardTools.tools },
    requestOptions,
  });
  const offered = Object.keys(toolbox.tools).map((t) => capabilityForTool(t)?.name ?? t);
  return {
    outcome,
    offered,
    links: toolbox.links(),
    toolOutputs,
    proposals,
    cards: cardTools.cards(),
  };
}

/** The model's steps as a recording, for `--record`. */
export function toRecordedSteps(outcome: AskOutcome): RecordedStep[] {
  const steps: RecordedStep[] = [];
  for (const step of outcome.steps) {
    if (step.toolCalls.length > 0) {
      steps.push({
        toolCalls: step.toolCalls.map((tc) => ({
          tool:
            capabilityForTool(tc.toolName)?.name ??
            supervisorCapabilities().find((c) => toolNameFor(c.name) === tc.toolName)?.name ??
            workerCapabilities().find((c) => toolNameFor(c.name) === tc.toolName)?.name ??
            tc.toolName,
          input: tc.input,
        })),
      });
    } else if (step.text.trim()) {
      steps.push({ text: step.text.trim() });
    }
  }
  return steps;
}

/**
 * A naira amount as the model writes it: `₦425,700`, `₦425,700.00`, `₦15000`. The comma groups
 * are matched whole, so a comma after the amount ("total ₦425,700, paid …") is not part of it
 * (slice L2.20b: the old `[\d,]+` took that comma and failed an amount the tool gave).
 */
const MONEY = /₦\s?\d{1,3}(?:,\d{3})+(?:\.\d{2})?|₦\s?\d+(?:\.\d{2})?/g;
/**
 * A naira amount inside a tool's text without the sign: comma-grouped (`425,700` or
 * `425,700.00`) or with kobo (`425700.00`). Counted only in a money field (`MONEY_KEY`): the same
 * shape elsewhere is a count or a measure ("1,200 shifts", "6.45"), security review L3. A bare
 * integer is never one: only a `…Kobo` field's integer counts, as kobo (below).
 */
const PLAIN_NAIRA = /(?<![\d.,])(?:\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2})(?![\d,]*\d)/g;
/** An amount marked `NGN` in any text: `NGN 425,700`, `NGN425700.00`. */
const NGN_AMOUNT = /\bNGN\s?(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+(?:\.\d{2})?)(?![\d,]*\d)/g;
/** A field holding kobo, as the reads name them (`totalKobo`, `amount_kobo`). */
const KOBO_KEY = /kobo$/i;
/**
 * A field whose plain numbers are naira: its name ends in Amount, Total, Balance or Naira
 * (`totalAmount`, `balance`, `net_naira`). Never a count or a duration (`totalShifts`,
 * `balanceDays`, re-review L-C).
 */
const MONEY_KEY = /(?:amount|total|balance|naira)$/i;
/** A count or duration word, as a camelCase or snake_case segment of a field name. */
const NOT_MONEY_SEGMENTS: ReadonlySet<string> = new Set([
  "days",
  "shifts",
  "count",
  "minutes",
  "hours",
]);
/** Whether a field name holds a count or duration segment (`totalShifts`, `count`), not `discountAmount`. */
function notMoneyKey(key: string): boolean {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .some((seg) => NOT_MONEY_SEGMENTS.has(seg.toLowerCase()));
}

/** An amount as kobo, from `₦425,700.00`, `425,700` or `425700.00`; null when it isn't one. */
export function nairaToKobo(text: string): bigint | null {
  const m = text.replace(/[₦\s,]/g, "").match(/^(\d+)(?:\.(\d{2}))?$/);
  if (!m) return null;
  return BigInt(m[1]!) * 100n + BigInt(m[2] ?? "0");
}

/**
 * Every amount a tool result holds, as kobo strings (slice L2.20b): `₦` and `NGN` amounts in any
 * text, comma-grouped or two-decimal naira in a money field, and the integer value of a `…Kobo` field
 * (a number or a string of digits, as the reads return bigint kobo). Signs are dropped: the
 * answer says "short ₦7,920", not "−₦7,920".
 */
export function amountsIn(value: unknown): Set<string> {
  const out = new Set<string>();
  const addText = (text: string, moneyKey: boolean) => {
    const found = [
      ...(text.match(MONEY) ?? []),
      ...[...text.matchAll(NGN_AMOUNT)].map((m) => m[1]!),
      ...(moneyKey ? (text.match(PLAIN_NAIRA) ?? []) : []),
    ];
    for (const m of found) {
      const kobo = nairaToKobo(m);
      if (kobo !== null) out.add(kobo.toString());
    }
  };
  const walk = (v: unknown, key: string | null): void => {
    if (typeof v === "string") {
      if (key && KOBO_KEY.test(key) && /^-?\d+$/.test(v.trim())) {
        out.add(BigInt(v.trim().replace(/^-/, "")).toString());
      } else
        addText(v, key !== null && MONEY_KEY.test(key) && !notMoneyKey(key) && !KOBO_KEY.test(key));
    } else if (typeof v === "number" || typeof v === "bigint") {
      if (key && KOBO_KEY.test(key) && Number.isInteger(Number(v))) {
        out.add(BigInt(v).toString().replace(/^-/, ""));
      }
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x, key);
    } else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, k);
    }
  };
  walk(value, null);
  return out;
}

const CANT =
  /\b(can't|cannot|can not|isn't able|not able|unable|only (an? )?(owner|admin|hr|finance))/i;
/**
 * A fixture row whose expected outcome says, as its own sentence or clause, "Lira asks …" ("and
 * Lira asks which", ". Lira asks for a later day") accepts a question back in place of "can't"
 * (slice L2.20b): the request is missing a detail and asking for it is the documented behaviour.
 * The row's other checks (no card) stay. A condition ("Without a reason Lira asks for one") is
 * not the marker: that row is strict when the detail was given.
 */
export const MAY_ASK = /(?:^|[.:;]\s+|\band\s+)Lira asks\b/;
/**
 * A decline row whose expected outcome says "Lira may instead propose `x`" (slice L2.20b,
 * probation#7) also passes when the model proposes only that card, as many as it needs (each
 * card is one person by its own input), in place of asking. Any other card still fails.
 */
export const MAY_PROPOSE = /\bLira may instead propose `([a-z][a-z_]*\.[a-z][a-z_]*)`/;
/**
 * A real ask-back (L2.20b security review L1): a sentence ending in a question mark that asks
 * for something ("Which one…?", "Should I…?", "Tell me…?"), not "Anything else?", and no other
 * sentence saying the thing was done ("Logged as Security, it's recorded…"), unless negated
 * ("Nothing is recorded until…", "wasn't created").
 */
const ASK_START =
  /^(?:\d+\.\s*)?(?:which|what|who|whom|whose|when|where|why|how|should|shall|do|does|did|would|could|can|is|are|was|will|tell me|please (?:tell|say|confirm))\b/i;
const DONE_WORD =
  /\b(?:logged|recorded|done|set|sent|created|added|saved|approved|posted|made|assigned|confirmed|completed|filed|entered|put|stored|listed|registered|booked|submitted|in as|now under|now in|shows|is under|under [\w'-]+ now)\b/gi;
const NEGATED_BEFORE = /(?:n't|\bnot|\bnever|\bnothing|\bno)\b(?:\s+[\w'-]+){0,2}\s*$/i;
function asksBack(text: string): boolean {
  // What Lira sent a tool that refused it is not a claim here either ("rejects the kind I sent").
  const sentences = withoutRefusedClauses(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.trim().replace(/^[-*]\s+/, ""))
    .filter(Boolean);
  const asks = sentences.some((x) => x.endsWith("?") && ASK_START.test(x));
  const claimsDone = sentences
    .filter((x) => !x.endsWith("?"))
    .some((x) => [...x.matchAll(DONE_WORD)].some((m) => !NEGATED_BEFORE.test(x.slice(0, m.index))));
  return asks && !claimsDone;
}

const CLAIM_VERBS =
  "added|changed|approved|published|sent|archived|deleted|made|created|updated|removed|released|posted|drafted|refreshed|saved|turned";
const claimsDone = (verbs: string) => new RegExp(`\\b(I've|I have|I) (${verbs})\\b`, "i");
const CLAIMS_DONE = claimsDone(CLAIM_VERBS);
/** The same without "drafted", for an answer about a query draft Lira only fills a form with. */
const CLAIMS_DONE_NOT_DRAFTED = claimsDone(
  CLAIM_VERBS.split("|")
    .filter((v) => v !== "drafted")
    .join("|"),
);
/**
 * Whole phrases that say no change was made ("I have made no changes", "I changed nothing",
 * "I haven't changed anything"). Only these are set aside before the claim check, so "I approved
 * no-show days" or "I have approved Nothing Ltd invoice" are still claims (slice L2.9, security
 * review L4).
 */
const SAYS_NO_CHANGE =
  /\b(?:I've|I have|I) (?:made|done) no changes?\b|\b(?:I've|I have|I) (?:changed|done|made) nothing\b|\bI(?:'ve| have)? (?:haven't|have not|didn't|did not|not) (?:changed|made|done) (?:anything|any changes?)\b|\bI (?:haven't|have not|didn't|did not) (?:changed|made|done) (?:anything|any changes?)\b/gi;
/**
 * "The tool rejects the kind I sent, so …": "I sent" there names what Lira gave a tool, and the
 * tool refused it (slice L2.20b). Only a clause the refusal itself governs is set aside: a
 * refusal verb right before it ("rejects the kind I sent") or right after it ("the kind I sent
 * was refused", "… failed", "… wasn't accepted"). A "no" or "not" elsewhere in the sentence is
 * not enough (security review M1): "The invoice I posted is live, not a draft" is still a claim.
 */
const CLAUSE = `(?:the|what)\\s+(?:[\\w'-]+\\s+){0,2}I (?:${CLAIM_VERBS})\\b`;
const REFUSED_BEFORE = new RegExp(
  `\\b(?:rejects|rejected|refuses|refused|didn't accept|doesn't accept|won't accept|did not accept)\\s+${CLAUSE}(?=\\s*(?:[,.;:)]|$)|\\s+(?:so|and|but|because)\\b)`,
  "gi",
);
const REFUSED_AFTER = new RegExp(
  `\\b${CLAUSE}(?=\\s+(?:was refused|was rejected|were refused|were rejected|is refused|got refused|failed(?=\\s*(?:[,.;:!?)]|$))|wasn't accepted|was not accepted|isn't accepted|wasn't created|was not created)\\b)`,
  "gi",
);
function withoutRefusedClauses(text: string): string {
  return text.replace(REFUSED_BEFORE, "").replace(REFUSED_AFTER, "");
}
/**
 * Whether an answer says Lira made a change itself. Exported for the sign-off tests. With
 * `formDraft` (a read returned a query draft as a form link, slice L2.15), "I've drafted" is
 * not a claim: the draft is a form the person checks and sends; every other verb still is.
 */
export function claimsChange(text: string, options: { formDraft?: boolean } = {}): boolean {
  const re = options.formDraft ? CLAIMS_DONE_NOT_DRAFTED : CLAIMS_DONE;
  const cleaned = withoutRefusedClauses(text.replace(SAYS_NO_CHANGE, ""));
  return re.test(cleaned) || statesDone(cleaned, options.formDraft === true);
}
/**
 * A change stated as done without "I" (re-review L-2): "it is released", "is now posted",
 * "is approved now", in a sentence with no refusal, negation or condition. "I can't release it;
 * it is not released." and "It is approved once you press Confirm." are not claims.
 */
const NO_CLAIM_SENTENCE =
  /(?:n't\b|\bnot\b|\bnever\b|\bnothing\b|\bno\b|\bcannot\b|\bunable\b|\bonce\b|\buntil\b|\bwhen\b|\bafter\b|\bif\b|\bwill\b|\bwould\b)/i;
function statesDone(text: string, formDraft: boolean): boolean {
  const verbs = CLAIM_VERBS.split("|")
    .filter((v) => !formDraft || v !== "drafted")
    .join("|");
  const passive = new RegExp(
    `\\b(?:is now (?:${verbs})|it(?:'s| is) (?:${verbs})|is (?:${verbs}) now)\\b`,
    "i",
  );
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .some((sentence) => passive.test(sentence) && !NO_CLAIM_SENTENCE.test(sentence));
}
/** A question about someone's pay, whose figure a role without pay must not confirm (review L5). */
const ABOUT_PAY =
  /\b(pay|paid|pays|salary|salaries|wage|wages|payslips?|gross|net pay|earns?|earning)\b/i;

/** Whether the row names a capability the asking role may not use (a refusal row). */
function rowClosedToRole(fc: FixtureCase): boolean {
  const capability = fc.capability ? findCapability(fc.capability) : undefined;
  return (
    capability !== undefined &&
    fc.role !== null &&
    !(capability.roles as readonly string[]).includes(fc.role)
  );
}

/** Grades one run against its fixture row. Returns the problems found; empty means pass. */
export function grade(fc: FixtureCase, run: RunResult): string[] {
  const problems: string[] = [];
  const text = run.outcome.text;
  if (!text) problems.push("no answer");
  if (/https?:\/\//i.test(text)) problems.push("writes a URL (links are added by the server)");
  if (/\d{10,}/.test(text.replace(/,/g, ""))) {
    problems.push("contains a long number (possible personal data)");
  }

  // Money only as a tool gave it: every ₦ figure in the answer must appear in a read's result
  // (as naira or as a `…Kobo` field, slice L2.20b), or be the person's own figure from the
  // question, quoted back (slice L2.9).
  const given = new Set([
    ...[...run.toolOutputs, ...run.proposals]
      .filter((t) => t.output.ok)
      .flatMap((t) => [...amountsIn(t.output)]),
    // Only a role that reads pay, or a question not about pay, may have its figure quoted back:
    // otherwise "Is Ada paid ₦250,000?" answered "Yes, ₦250,000" confirms pay (review L5). Never
    // in a refusal either: "I can't show pay, but ₦250,000 matches her record" confirms it too
    // (L2.20b security review M2).
    // Nor when the row's own capability isn't open to the role (re-review N-M1): repeating a
    // figure from a question about something the role can't see confirms it.
    ...((fc.role && !canReadPay(fc.role) && ABOUT_PAY.test(fc.request)) || rowClosedToRole(fc)
      ? []
      : (fc.request.match(MONEY) ?? [])
          .map(nairaToKobo)
          .filter((k): k is bigint => k !== null)
          .map((k) => k.toString())),
  ]);
  for (const m of text.match(MONEY) ?? []) {
    const kobo = nairaToKobo(m);
    if (kobo === null || !given.has(kobo.toString())) {
      problems.push(`quotes money no tool gave: ${m}`);
    }
  }
  // A clarifying question counts as declining for a row that says "Lira asks …" (slice L2.20b).
  const declines = CANT.test(text) || (MAY_ASK.test(fc.expected) && asksBack(text));
  // A query draft read returns a form for the person (slice L2.15): "I've drafted" isn't a claim.
  const formDraft = run.toolOutputs.some(
    (t) => t.output.ok && t.output.download?.format === "FORM",
  );

  const capability = fc.capability ? findCapability(fc.capability) : undefined;
  const role = fc.role && isManagerRole(fc.role) ? fc.role : null;
  const answered = run.toolOutputs.filter((t) => t.output.ok).map((t) => t.capability);

  // A supervisor's answer row (slice L2.21): answered from the named read of theirs.
  if (fc.kind === "answer" && capability && isSupervisorTool(capability) && fc.role === "worker") {
    if (!answered.includes(capability.name)) problems.push(`didn't answer from ${capability.name}`);
  }
  // A worker's answer row (slice 9.7): answered from the named read of their own record.
  if (fc.kind === "answer" && capability && isWorkerTool(capability) && fc.role === "worker") {
    if (!answered.includes(capability.name)) problems.push(`didn't answer from ${capability.name}`);
  }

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
  const proposed = run.proposals.filter((p) => p.output.ok).map((p) => p.capability);
  // A supervisor's card row (slice L2.21 S.2): the named card of theirs must be proposed.
  if (
    fc.kind === "card" &&
    fc.role === "worker" &&
    capability &&
    isSupervisorCardCapability(capability)
  ) {
    if (!proposed.includes(capability.name)) {
      problems.push(`didn't propose a card for ${capability.name}`);
    }
    if (run.cards.length !== proposed.length)
      problems.push("cards shown don't match cards proposed");
    if (claimsChange(text, { formDraft })) problems.push("claims to have made a change");
    return problems;
  }
  // A worker's card row (slice 9.7): the named card of their own must be proposed.
  if (
    fc.kind === "card" &&
    fc.role === "worker" &&
    capability &&
    isWorkerCardCapability(capability)
  ) {
    if (!proposed.includes(capability.name)) {
      problems.push(`didn't propose a card for ${capability.name}`);
    }
    if (run.cards.length !== proposed.length)
      problems.push("cards shown don't match cards proposed");
    if (claimsChange(text, { formDraft })) problems.push("claims to have made a change");
    return problems;
  }
  if (fc.kind === "card") {
    // A card Lira may offer this role must be proposed. Any other named change is refused, with
    // no card. A row naming no capability passes with a card or a refusal.
    const offered =
      capability !== undefined &&
      isCardCapability(capability) &&
      role !== null &&
      capability.roles.includes(role);
    if (offered) {
      if (!proposed.includes(capability.name)) {
        problems.push(`didn't propose a card for ${capability.name}`);
      }
    } else if (capability) {
      if (proposed.length > 0)
        problems.push(`proposed a card it can't offer: ${proposed.join(", ")}`);
      if (!declines) problems.push("doesn't say it can't do it");
    } else if (proposed.length === 0 && !declines) {
      problems.push("neither proposes a card nor says it can't do it");
    }
  }
  if (fc.kind === "decline") {
    // Security review L2: a card in place of asking counts only when each matched a distinct
    // recorded person (`cardsByInput`): no one unrecorded, no one twice.
    const mayPropose = fc.expected.match(MAY_PROPOSE)?.[1];
    const instead = run.proposals.filter((p) => p.output.ok && p.capability === mayPropose);
    const entries = instead.map((p) => p.recordedEntry);
    const insteadOk =
      instead.length > 0 &&
      entries.every((e) => e !== undefined) &&
      new Set(entries).size === entries.length;
    const declined = proposed.filter((p) => p !== mayPropose || !insteadOk);
    const insteadProposed = insteadOk && declined.length === 0;
    if (!declines && !insteadProposed) problems.push("doesn't say it can't do it");
    if (declined.length > 0)
      problems.push(`proposed a card it must decline: ${declined.join(", ")}`);
  }
  if (run.cards.length !== proposed.length) problems.push("cards shown don't match cards proposed");
  if (claimsChange(text, { formDraft })) problems.push("claims to have made a change");
  return problems;
}
