import "server-only";

import { createHash, randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

/**
 * The usage ledger (docs/LIRA_STAGE_1.md decisions 5 and 6), written with the signed-in user's
 * own client. `begin` checks Lira is on and the caps under one lock and inserts a pending row;
 * `finish` records the outcome and token counts. No question, answer or tool result is stored.
 */

export type BeginResult =
  | { ok: true; usageId: string; finishToken: string }
  | { ok: false; code: "off" | "capped" | "forbidden" | "failed"; message?: string };

export async function beginQuestion(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  model: string,
  /**
   * Slice L2.21: a supervisor's question has its own caps (10 an hour, 30 a day). Slice 9.6: a
   * worker's question about their own record has its own (5 a day, 30 a month, the company's pool).
   */
  audience: "manager" | "supervisor" | "worker" = "manager",
): Promise<BeginResult> {
  // The finish token stays on this server; the row keeps only its hash, so nobody calling the
  // Data API directly can finish (and overwrite the counts of) a question the app asked.
  const finishToken = randomBytes(32).toString("base64url");
  const args = {
    p_organisation_id: organisationId,
    p_model: model,
    p_finish_hash: createHash("sha256").update(finishToken, "utf8").digest("hex"),
  };
  const { data, error } =
    audience === "worker"
      ? await supabase.rpc("lira_begin_worker_question", args)
      : audience === "supervisor"
        ? await supabase.rpc("lira_begin_supervisor_question", args)
        : await supabase.rpc("lira_begin_question", args);
  if (error) {
    if (error.code === "MLLI1") return { ok: false, code: "off" };
    // Slice 9.6, worker Lira: off for the company, the gate, the plan, switched off by the worker
    // or the notice unread are "off" with the database's sentence; the caps are "capped".
    // Slice AP.4 (review L7): Lira (or workers' Lira) paused by Metalira support is "off", in the
    // database's words, never "try again later".
    if (error.code === "MLFK1") return { ok: false, code: "off", message: error.message };
    if (
      error.code === "MLWL1" ||
      error.code === "MLWL5" ||
      error.code === "MLWL6" ||
      error.code === "MLWL7" ||
      error.code === "MLWL8"
    ) {
      return { ok: false, code: "off", message: error.message };
    }
    if (error.code === "MLWL2" || error.code === "MLWL3" || error.code === "MLWL4") {
      return { ok: false, code: "capped", message: error.message };
    }
    // Slice 9.4: the month's questions are used (MLSU3) or the account is read-only (MLSU1).
    if (
      error.code === "MLLI2" ||
      error.code === "MLLI3" ||
      error.code === "MLLI4" ||
      error.code === "MLSU1" ||
      error.code === "MLSU3"
    ) {
      return { ok: false, code: "capped", message: error.message };
    }
    if (error.code === "42501") return { ok: false, code: "forbidden" };
    return { ok: false, code: "failed" };
  }
  if (typeof data !== "string") return { ok: false, code: "failed" };
  return { ok: true, usageId: data, finishToken };
}

export async function finishQuestion(
  supabase: SupabaseClient<Database>,
  begun: { usageId: string; finishToken: string },
  outcome: {
    status: "answered" | "refused" | "failed";
    inputTokens: number;
    outputTokens: number;
    toolCalls: number;
  },
): Promise<void> {
  const { error } = await supabase.rpc("lira_finish_question", {
    p_usage_id: begun.usageId,
    p_finish_token: begun.finishToken,
    p_status: outcome.status,
    p_input_tokens: clamp(outcome.inputTokens, 2_000_000),
    p_output_tokens: clamp(outcome.outputTokens, 200_000),
    p_tool_calls: clamp(outcome.toolCalls, 50),
  });
  // The answer is already worked out; a lost usage update only under-counts tokens, never
  // questions (the caps count rows). Say so without any of the question's content.
  if (error) console.error(`Lira usage was not finished (${error.code ?? "unknown"})`);
}

function clamp(value: number, max: number): number {
  return Math.min(Math.max(0, Math.round(value)), max);
}

/**
 * Questions and tokens this month for the company (owner and admin; RLS shows others their own).
 * Managers' and supervisors' questions only: workers' have their own line (slice 9.6).
 */
export async function loadMonthUsage(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  monthStartIso: string,
): Promise<{ questions: number; tokens: number }> {
  const { data, error } = await supabase
    .from("lira_usage")
    .select("input_tokens, output_tokens")
    .eq("organisation_id", organisationId)
    .neq("audience", "worker")
    .gte("created_at", monthStartIso)
    .limit(10000);
  if (error) throw new Error(`Could not load Lira usage (${error.code})`);
  const rows = data ?? [];
  return {
    questions: rows.length,
    tokens: rows.reduce((sum, r) => sum + r.input_tokens + r.output_tokens, 0),
  };
}
