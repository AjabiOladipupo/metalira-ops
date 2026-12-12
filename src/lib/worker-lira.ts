import { z } from "zod";

/**
 * Worker Lira (slices 9.6 and 9.7, the former stage W; docs/PHASE_9.md "What 9.6 built"): Lira in
 * the worker app answers a worker's questions about their own record. Browser-safe shapes and the
 * owner's limits; the server and the database decide.
 *
 * Owner decisions 4 and 5 (11 Dec 2026) and the brief of 12 Dec 2026:
 * - a notice each worker reads before first use (a record that they read it, never consent);
 * - the owner's "Lira for workers" switch, separate from manager Lira; each worker can switch it
 *   off for themselves;
 * - 5 questions a worker a day and 30 a month, a company pool, 3 tool steps and 300 output tokens
 *   per question, a cheaper model;
 * - names replaced by codes before anything goes to the AI service, and put back on screen;
 * - it ships only once the Worker Privacy Notice is approved by the lawyer AND the AI service's
 *   data agreement with Standard Contractual Clauses is confirmed (the shipping gate).
 */

/** Questions a worker may ask a day and a month (owner decision 4, 11 Dec 2026). */
export const WORKER_LIRA_DAY_CAP = 5;
export const WORKER_LIRA_MONTH_CAP = 30;
/** Model steps (tool calls and the answer) and output tokens per worker question. */
export const WORKER_LIRA_MAX_STEPS = 3;
export const WORKER_LIRA_MAX_OUTPUT_TOKENS = 300;
/** The company's worker pool a day when the owner hasn't set one, and its bounds. */
export const WORKER_LIRA_DEFAULT_POOL = 100;
export const WORKER_LIRA_MAX_POOL = 5000;

/** The two conditions of the shipping gate, as the server reads them. */
export interface WorkerLiraGate {
  /** The Worker Privacy Notice is approved (LEGAL_DOCS_APPROVED on and not a 0.x draft). */
  privacyApproved: boolean;
  /** The AI service's data agreement with Standard Contractual Clauses is confirmed. */
  transferConfirmed: boolean;
}

export function workerLiraGateOpen(gate: WorkerLiraGate): boolean {
  return gate.privacyApproved && gate.transferConfirmed;
}

/** What the gate still waits for, in the owner's words. */
export function workerLiraWaitingFor(gate: WorkerLiraGate): string[] {
  const out: string[] = [];
  if (!gate.privacyApproved) out.push("the lawyer's approval of the privacy notice");
  if (!gate.transferConfirmed) out.push("the AI service agreement");
  return out;
}

/** "Waiting for: the lawyer's approval of the privacy notice, and the AI service agreement." */
export function workerLiraWaitingMessage(gate: WorkerLiraGate): string | null {
  const waiting = workerLiraWaitingFor(gate);
  if (waiting.length === 0) return null;
  return `Waiting for: ${waiting.join(", and ")}.`;
}

/** What the worker app knows about the signed-in worker's Lira (public.worker_lira_state). */
export interface WorkerLiraState {
  /** The company's switch is on, the gate holds in the database and the plan includes it. */
  available: boolean;
  /** The version of the Lira notice the worker last read, or null. */
  noticeVersion: string | null;
  noticeReadAt: string | null;
  switchedOff: boolean;
  usedToday: number;
  usedMonth: number;
}

const stateSchema = z.object({
  available: z.boolean(),
  notice_version: z.string().nullable(),
  notice_read_at: z.string().nullable(),
  switched_off: z.boolean(),
  used_today: z.number().int().min(0),
  used_month: z.number().int().min(0),
});

export function parseWorkerLiraState(value: unknown): WorkerLiraState | null {
  const parsed = stateSchema.safeParse(value);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    available: r.available,
    noticeVersion: r.notice_version,
    noticeReadAt: r.notice_read_at,
    switchedOff: r.switched_off,
    usedToday: r.used_today,
    usedMonth: r.used_month,
  };
}

/**
 * Which worker Lira entry a screen shows: none (not available), "off" (the worker switched it
 * off: Me > Lira only), "notice" (read the notice first) or "ask".
 */
export type WorkerLiraEntry = "ask" | "notice" | "off" | null;

export function workerLiraEntry(
  state: WorkerLiraState | null,
  currentNoticeVersion: string,
): WorkerLiraEntry {
  if (!state || !state.available) return null;
  if (state.switchedOff) return "off";
  if (state.noticeVersion !== currentNoticeVersion) return "notice";
  return "ask";
}

/** A worker's own choice on Me > Lira: read the notice, or switch Lira off or on. */
export const workerLiraChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("notice_read"), version: z.string().regex(/^\d{1,3}\.\d{1,3}$/) }),
  z.object({ kind: z.literal("off") }),
  z.object({ kind: z.literal("on") }),
]);

export type WorkerLiraChoice = z.infer<typeof workerLiraChoiceSchema>;

/** The owner's switch on Settings > Company > Lira. */
export const setWorkerLiraSchema = z.object({
  enabled: z.boolean(),
  dailyCap: z.coerce
    .number()
    .int("Type a whole number of questions.")
    .min(1, "At least 1 question a day.")
    .max(WORKER_LIRA_MAX_POOL, "At most 5,000 questions a day.")
    .optional(),
});
