import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { WORKER_PRIVACY_NOTICE } from "@/lib/legal/documents";
import {
  setWorkerLiraSchema,
  workerLiraGateOpen,
  workerLiraWaitingMessage,
  WORKER_LIRA_DEFAULT_POOL,
  type WorkerLiraGate,
} from "@/lib/worker-lira";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { workerLiraGate } from "./config";

/**
 * The owner's "Lira for workers" switch (slice 9.6): Settings > Company > Lira. Owners only, as
 * manager Lira's switch; audited by the table's row trigger (worker_lira_settings, insert-only).
 * Turning it on is refused here while the shipping gate is closed (the waiting message), and the
 * database refuses it again (MLWL8) from its own record of the approvals. Never through Lira.
 */

type Client = SupabaseClient<Database>;

export const WORKER_LIRA_SETTERS = ["owner"] as const;

export interface WorkerLiraSettingResult {
  enabled: boolean;
  dailyCap: number;
  changed: boolean;
}

export interface WorkerLiraSettingsDeps {
  gate: () => WorkerLiraGate;
}

export function makeSetWorkerLiraSpec(
  deps: WorkerLiraSettingsDeps = { gate: () => workerLiraGate() },
) {
  return {
    area: "settings",
    schema: setWorkerLiraSchema,
    roles: WORKER_LIRA_SETTERS,
    run: async (ctx): Promise<WorkerLiraSettingResult> => {
      const gate = deps.gate();
      if (ctx.data.enabled && !workerLiraGateOpen(gate)) {
        throw new MutationError(
          "forbidden",
          workerLiraWaitingMessage(gate) ?? "Lira for workers isn't available yet.",
        );
      }
      const { data, error } = await ctx.supabase.rpc("set_worker_lira", {
        p_organisation_id: ctx.organisationId,
        p_enabled: ctx.data.enabled,
        // Null keeps the pool in force.
        p_daily_cap: (ctx.data.dailyCap ?? null) as number,
        p_privacy_version: WORKER_PRIVACY_NOTICE.version,
      });
      if (error) {
        switch (error.code) {
          case "MLWLA":
            throw new MutationError("forbidden", "Only an owner can switch Lira for workers.");
          case "MLWL8":
          case "MLWL5":
          case "MLWL0":
          // Slice AP.3: Lira off or removed for the company.
          case "MLWL1":
          case "MLMO5":
            throw new MutationError("forbidden", error.message);
          case "22023":
            throw new MutationError("invalid", error.message);
          default:
            throw new Error(`Could not save Lira for workers (${error.code})`);
        }
      }
      const row = (data ?? {}) as { enabled?: unknown; daily_cap?: unknown; changed?: unknown };
      return {
        enabled: row.enabled === true,
        dailyCap: typeof row.daily_cap === "number" ? row.daily_cap : WORKER_LIRA_DEFAULT_POOL,
        changed: row.changed === true,
      };
    },
  } satisfies MutationSpec<typeof setWorkerLiraSchema, WorkerLiraSettingResult>;
}

export const setWorkerLiraSpec = makeSetWorkerLiraSpec();

export interface WorkerLiraSettingsView {
  enabled: boolean;
  dailyCap: number;
  /** Worker questions today and this month, the pool today and whether the plan includes it. */
  usage: { today: number; month: number; pool: number; onPlan: boolean } | null;
}

/** For Settings > Company > Lira (owners, super admins, admins under RLS). */
export async function loadWorkerLiraSettings(
  supabase: Client,
  organisationId: string,
): Promise<WorkerLiraSettingsView> {
  const [setting, usage] = await Promise.all([
    supabase
      .from("worker_lira_settings")
      .select("enabled, daily_cap")
      .eq("organisation_id", organisationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.rpc("worker_lira_company_usage", { p_organisation_id: organisationId }),
  ]);
  const u = (usage.data ?? null) as {
    today?: unknown;
    month?: unknown;
    pool?: unknown;
    on_plan?: unknown;
  } | null;
  return {
    enabled: setting.data?.enabled === true,
    dailyCap: setting.data?.daily_cap ?? WORKER_LIRA_DEFAULT_POOL,
    usage:
      u && !usage.error
        ? {
            today: Number(u.today ?? 0),
            month: Number(u.month ?? 0),
            pool: Number(u.pool ?? 0),
            onPlan: u.on_plan === true,
          }
        : null,
  };
}
