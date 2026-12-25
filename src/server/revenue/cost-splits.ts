import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { PAY_READERS } from "@/lib/pay-access";
import {
  COST_SPLIT_KINDS,
  COST_SPLIT_KIND_LABELS,
  MAX_SPLIT_PARTS,
  UNNAMED_TARGET_LABELS,
  formatBps,
  percentToBps,
  splitInForce,
  type CostSplitKind,
} from "@/lib/revenue/cost-split";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { loadCostTagNames } from "./cost-split-data";

/**
 * Slice 3.11: splitting a person's labour cost across grants, projects, sites or overhead, for
 * reports only (migration 20270115150000_cost_splits.sql; the database checks every rule again).
 * Owner, super admin, HR and Finance with Payroll shown; never Lira.
 */

type Client = SupabaseClient<Database>;

export const COST_SPLIT_WRITERS = PAY_READERS;

function fromDbError(error: { code: string; message: string }): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, HR or Finance splits a person's cost.",
    );
  }
  if (error.code === "MLCG0" || error.code === "MLAR1") {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "MLCG1" || error.code === "MLCG2") {
    throw new MutationError("invalid", error.message);
  }
  throw new Error(`Database refused the cost split (${error.code})`);
}

export const costGrantSchema = z.object({
  name: z.string().trim().min(2, "Name the grant").max(80, "Keep it to 80 characters"),
});

export const saveCostGrantSpec: MutationSpec<typeof costGrantSchema, { id: string }> = {
  area: "payroll",
  schema: costGrantSchema,
  roles: COST_SPLIT_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_cost_grant", {
      p_organisation_id: organisationId,
      // Null: a new grant (the generated type can't say it).
      p_grant_id: null as unknown as string,
      p_name: data.name,
    });
    if (error) fromDbError(error);
    return { id: String(id) };
  },
};

/** The form's lines: `target0` is "kind|id", `percent0` a percentage. Blank lines are left out. */
export const costSplitSchema = z
  .object({
    workerId: z.uuid("Choose a person"),
    fromMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Choose a month"),
    reason: z.string().trim().min(3, "Say why").max(300, "Keep it to 300 characters"),
    /** "true": end the split from that month. */
    end: z
      .string()
      .optional()
      .transform((v) => v === "true"),
  })
  .catchall(z.string())
  .transform((v, ctx) => {
    const parts: { kind: CostSplitKind; id: string | null; bps: number }[] = [];
    const lines = v as unknown as Record<string, string | undefined>;
    for (let i = 0; !v.end && i < MAX_SPLIT_PARTS; i += 1) {
      const target = lines[`target${i}`] ?? "";
      const percent = (lines[`percent${i}`] ?? "").trim();
      if (target === "" && percent === "") continue;
      const [kind = "", id = ""] = target.split("|");
      const bps = percentToBps(percent);
      if (!(COST_SPLIT_KINDS as readonly string[]).includes(kind)) {
        ctx.addIssue({ code: "custom", message: `Line ${i + 1}: choose where the cost goes` });
        return z.NEVER;
      }
      if (bps === null) {
        ctx.addIssue({
          code: "custom",
          message: `Line ${i + 1}: give a percentage above 0, at most 100, to two places`,
        });
        return z.NEVER;
      }
      parts.push({ kind: kind as CostSplitKind, id: id === "" ? null : id, bps });
    }
    const total = parts.reduce((n, p) => n + p.bps, 0);
    if (!v.end && total !== 10_000) {
      ctx.addIssue({
        code: "custom",
        message: `The percentages add up to ${formatBps(total)}. They must add up to 100%.`,
      });
      return z.NEVER;
    }
    return { workerId: v.workerId, effectiveFrom: `${v.fromMonth}-01`, reason: v.reason, parts };
  });

export const setCostSplitSpec: MutationSpec<typeof costSplitSchema, { id: string }> = {
  area: "payroll",
  schema: costSplitSchema,
  roles: COST_SPLIT_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("set_worker_cost_split", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_effective_from: data.effectiveFrom,
      p_parts: data.parts,
      p_reason: data.reason,
    });
    if (error) fromDbError(error);
    return { id: String(id) };
  },
};

export interface WorkerCostSplitView {
  /** This month's split in words, or null. */
  current: string | null;
  history: { version: number; effectiveFrom: string; text: string; reason: string }[];
  /** What a line can be charged to. */
  targets: { value: string; label: string }[];
}

export async function loadWorkerCostSplit(
  supabase: Client,
  organisationId: string,
  workerId: string,
  today: string,
  shown: { projects: boolean; sites: boolean },
): Promise<WorkerCostSplitView> {
  const [versions, names, grants, projects, sites] = await Promise.all([
    supabase
      .from("worker_cost_splits")
      .select("version, effective_from, parts, reason")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("version", { ascending: false })
      .limit(100),
    loadCostTagNames(supabase, organisationId),
    supabase
      .from("cost_grants")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .order("name")
      .limit(1000),
    shown.projects
      ? supabase
          .from("projects")
          .select("id, name")
          .eq("organisation_id", organisationId)
          .order("name")
          .limit(1000)
      : null,
    shown.sites
      ? supabase
          .from("sites")
          .select("id, name")
          .eq("organisation_id", organisationId)
          .order("name")
          .limit(1000)
      : null,
  ]);
  if (versions.error) throw new Error(`Could not read cost splits (${versions.error.code})`);
  if (grants.error) throw new Error(`Could not read grants (${grants.error.code})`);

  const stored = z.array(
    z.object({ kind: z.enum(COST_SPLIT_KINDS), id: z.uuid().nullable(), bps: z.number().int() }),
  );
  const list = versions.data.map((v) => ({
    version: v.version,
    effectiveFrom: v.effective_from,
    parts: stored.parse(v.parts),
    reason: v.reason,
  }));
  const text = (parts: z.output<typeof stored>) =>
    parts.length === 0
      ? "No split"
      : parts
          .map((p) =>
            p.kind === "overhead"
              ? `${formatBps(p.bps)} Overhead`
              : `${formatBps(p.bps)} ${names.get(p.id ?? "") ?? UNNAMED_TARGET_LABELS[p.kind]}`,
          )
          .join(", ");
  const inForce = splitInForce(list, `${today.slice(0, 7)}-01`);
  const option = (kind: CostSplitKind, row: { id: string; name: string }) => ({
    value: `${kind}|${row.id}`,
    label: `${COST_SPLIT_KIND_LABELS[kind]}: ${row.name}`,
  });
  return {
    current: inForce ? text(inForce.parts) : null,
    history: list.map((v) => ({
      version: v.version,
      effectiveFrom: v.effectiveFrom,
      text: text(v.parts),
      reason: v.reason,
    })),
    targets: [
      ...grants.data.map((g) => option("grant", g)),
      ...(projects?.data ?? []).map((p) => option("project", p)),
      ...(sites?.data ?? []).map((s) => option("site", s)),
      { value: "overhead|", label: "Overhead" },
    ],
  };
}
