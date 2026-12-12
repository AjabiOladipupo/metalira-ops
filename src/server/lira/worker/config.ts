import "server-only";

import { WORKER_PRIVACY_NOTICE } from "@/lib/legal/documents";
import { LIRA_TRANSFER_SCC_CONFIRMED } from "@/lib/messages/consent";
import { workerLiraGateOpen, type WorkerLiraGate } from "@/lib/worker-lira";
import { legalDocumentApproved } from "@/server/legal/approved";

import { liraConfig, type LiraConfig } from "../config";

/**
 * Worker Lira's model and shipping gate (slice 9.6, docs/PHASE_9.md "What 9.6 built").
 *
 * The model: the same server-only endpoint and key as manager Lira (LIRA_MODEL_BASE_URL,
 * LIRA_MODEL_API_KEY), with its own model id in the server-only LIRA_WORKER_MODEL, so a cheaper
 * model can answer workers' short questions. Left unset it is the manager model (Claude default
 * under the owner's delegation, 12 Dec 2026: Claude Haiku 5.5 on OpenRouter is the cheapest model
 * in the existing configuration known to route to zero-retention providers; every request also asks
 * for zero-retention routing, `hostRequestOptions`). Never a NEXT_PUBLIC_ variable, never logged.
 *
 * The gate (owner, 12 Dec 2026): worker Lira can't be switched on, and no worker sees it, unless
 * the Worker Privacy Notice is approved (LEGAL_DOCS_APPROVED on and the notice no longer a 0.x
 * draft) AND the AI service's agreement with Standard Contractual Clauses is confirmed
 * (LIRA_TRANSFER_SCC_CONFIRMED). The database holds the same gate (private.worker_lira_gate_open:
 * the approved version it knows and the 'lira_transfer_scc' setting a migration adds).
 */

export function workerLiraConfig(env: NodeJS.ProcessEnv = process.env): LiraConfig | null {
  const base = liraConfig(env);
  if (!base) return null;
  const own = env.LIRA_WORKER_MODEL?.trim();
  if (!own) return base;
  if (own.length > 120 || !/^[A-Za-z0-9._:/@+-]+$/.test(own)) return null;
  return { ...base, model: own };
}

export function workerLiraConnected(env: NodeJS.ProcessEnv = process.env): boolean {
  return workerLiraConfig(env) !== null;
}

/** The shipping gate as the server sees it. `transferConfirmed` is a seam for tests only. */
export function workerLiraGate(
  env: NodeJS.ProcessEnv = process.env,
  transferConfirmed: boolean = LIRA_TRANSFER_SCC_CONFIRMED,
): WorkerLiraGate {
  return {
    privacyApproved: legalDocumentApproved(WORKER_PRIVACY_NOTICE, env),
    transferConfirmed,
  };
}

export function workerLiraGateIsOpen(env: NodeJS.ProcessEnv = process.env): boolean {
  return workerLiraGateOpen(workerLiraGate(env));
}
