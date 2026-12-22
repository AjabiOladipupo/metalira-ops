import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import {
  OFFICE_FOLLOWS_LABEL,
  rotaChangedText,
  rotaSpans,
  type OfficePayVersion,
  type RotaEditor,
  type RotaOffice,
} from "@/lib/payroll/office-pay";
import { noShiftSchema, rosteredNextSchema, rotaRangeSchema } from "@/lib/payroll/inputs";
import type { PayRuleEffectView } from "@/lib/payroll/rule-effect";
import type { OfficeRotaWhatIf } from "@/lib/payroll/what-if";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { loadPayPeriod } from "./inputs";
import { lastReleasedRegularRun, previewPayRuleEffect } from "./rule-effect";

/**
 * How working days count for pay at one of the company's own premises (slice 12.7, docs/
 * PHASE_12.md): the usual days, or the rota, from a pay cycle's first day. The owner, a super admin
 * or HR sets it on the place's page: never through Lira, never where they are based themselves.
 * The database decides everything (`public.set_office_pay_rule`); this words its answer.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

/** Who sets it. The database checks the same. */
export const OFFICE_PAY_WRITERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/** Who reads it (RLS on `office_pay_rules`, with Payroll or Settings shown). */
export const OFFICE_PAY_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

export const officePaySchema = z.object({
  siteId: z.uuid("Choose the place"),
  follows: z.enum(["usual", "rota"], "Choose one"),
  effectiveFrom: z.iso.date("Choose the pay cycle"),
  noApproverKnown: z
    .string()
    .optional()
    .transform((v) => v === "on" || v === "true"),
});

type Input = z.output<typeof officePaySchema>;

const follows = z.enum(["usual", "rota"]);
const resultSchema = z.object({
  before: follows,
  cancels: z.array(z.object({ follows, from: z.iso.date() })),
  people: z.number().int(),
  unrostered: z.number().int(),
  no_approver: z.boolean(),
});

const FORBIDDEN = new Set(["MLOR0", "MLOR5", "MLAR1"]);

async function callSet(ctx: Ctx, data: Input, dryRun: boolean) {
  const { data: raw, error } = await ctx.supabase.rpc("set_office_pay_rule", {
    p_organisation_id: ctx.organisationId,
    p_site_id: data.siteId,
    p_follows: data.follows,
    p_effective_from: data.effectiveFrom,
    p_dry_run: dryRun,
    p_no_approver_known: data.noApproverKnown,
  });
  if (error) {
    if (error.code === "42501") {
      throw new MutationError(
        "forbidden",
        "Your role can't change how working days count for pay. The owner or HR does.",
      );
    }
    if (FORBIDDEN.has(error.code)) throw new MutationError("forbidden", error.message);
    if (/^MLOR[0-9]$/.test(error.code) || error.code === "22023") {
      throw new MutationError("invalid", error.message);
    }
    throw new Error(`Database refused the change (${error.code})`);
  }
  return resultSchema.parse(raw);
}

const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** The database's own checks with nothing saved, and what the change does. */
export async function previewOfficePay(ctx: Ctx, data: Input): Promise<CapabilityPreview> {
  const [r, site] = await Promise.all([
    callSet(ctx, data, true),
    ctx.supabase
      .from("sites")
      .select("name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", data.siteId)
      .maybeSingle(),
  ]);
  const name = site.data?.name ?? "This place";
  const from = formatDate(data.effectiveFrom);
  const cancels = r.cancels
    .map((c) => `${OFFICE_FOLLOWS_LABEL[c.follows].toLowerCase()} from ${formatDate(c.from)}`)
    .join(" and ");
  const summary = [
    data.follows === "rota"
      ? `From ${from}, the rota decides working days at ${name}: a day with a shift is a working day, a day without one is an off day. After someone's last shift there, their usual days count.`
      : `From ${from}, the usual days decide working days at ${name}, whatever the rota says.`,
    "A full month's salary, overtime, public holidays and daily and hourly pay stay as they are.",
    data.follows === "rota" && r.unrostered > 0
      ? `${people(r.unrostered)} of ${r.people} based there ${r.unrostered === 1 ? "has" : "have"} no shift from that date. Someone never on the rota stays on their usual days; once they have one shift, their days without a shift before it are off days, and work on those is paid extra.`
      : null,
    cancels ? `This replaces the planned change: ${cancels}.` : null,
    "Draft pay runs it reaches must be recalculated.",
  ]
    .filter((x) => x !== null)
    .join(" ");
  return {
    summary,
    changes: [
      {
        label: "Working days count by",
        before: OFFICE_FOLLOWS_LABEL[r.before],
        after: OFFICE_FOLLOWS_LABEL[data.follows],
      },
      { label: "From", after: from },
      { label: "Based there", after: people(r.people) },
      ...(data.follows === "rota"
        ? [{ label: "With no shift from then", after: people(r.unrostered) }]
        : []),
    ],
    ...(r.no_approver
      ? {
          mustTick: {
            name: "noApproverKnown",
            label:
              "I know that after this nobody can approve the first payroll it changes: whoever sets this can't approve that run, and nobody else can. To avoid it, ask someone who doesn't approve payroll to set it.",
          },
        }
      : {}),
  };
}

const whatIfSchema = z.record(
  z.uuid(),
  z.object({
    rota_days: z.array(rotaRangeSchema),
    rostered_next: rosteredNextSchema.optional(),
    leave_no_shift: z.array(noShiftSchema).optional(),
  }),
);

/** The place on the rota (or not) for the whole of one pay cycle, for the engine's what-if. */
export async function loadOfficeRotaWhatIf(
  supabase: Client,
  organisationId: string,
  siteId: string,
  rule: "usual" | "rota",
  periodStart: string,
): Promise<OfficeRotaWhatIf> {
  if (rule === "usual") return { siteId, ranges: new Map() };
  const { data, error } = await supabase.rpc("office_rota_what_if", {
    p_organisation_id: organisationId,
    p_site_id: siteId,
    p_period_start: periodStart,
  });
  if (error) throw new Error(`Could not read the rota (${error.code})`);
  const byWorker = Object.entries(whatIfSchema.parse(data));
  return {
    siteId,
    leave: new Map(byWorker.map(([workerId, w]) => [workerId, w.leave_no_shift ?? []])),
    ranges: new Map(byWorker.map(([workerId, w]) => [workerId, w.rota_days])),
    next: new Map(byWorker.map(([workerId, w]) => [workerId, w.rostered_next ?? []])),
  };
}

/** What the change would have cost on the last released payroll (slice 11.12's comparison). */
export const previewOfficePayEffectSpec: MutationSpec<typeof officePaySchema, PayRuleEffectView> = {
  area: "payroll",
  module: "payroll",
  schema: officePaySchema,
  roles: OFFICE_PAY_WRITERS,
  run: async (ctx) => {
    const run = await lastReleasedRegularRun(ctx.supabase, ctx.organisationId);
    const officeRota = run
      ? await loadOfficeRotaWhatIf(
          ctx.supabase,
          ctx.organisationId,
          ctx.data.siteId,
          ctx.data.follows,
          run.periodStart,
        )
      : undefined;
    return previewPayRuleEffect(ctx, { proposed: officeRota ? { officeRota } : {} });
  },
};

export const officePaySpec: MutationSpec<typeof officePaySchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: officePaySchema,
  roles: OFFICE_PAY_WRITERS,
  run: async (ctx) => {
    await callSet(ctx, ctx.data, false);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** Between the deploy and the migration the table and the read aren't there: no place has a rule. */
export const NOT_THERE_YET = new Set(["42P01", "42883", "PGRST202", "PGRST205"]);

/** One place's versions, or every place's, newest first. */
export async function loadOfficePayVersions(
  supabase: Client,
  organisationId: string,
  siteId?: string,
): Promise<OfficePayVersion[]> {
  let q = supabase
    .from("office_pay_rules")
    .select("id, site_id, version, follows, effective_from, created_at, created_by")
    .eq("organisation_id", organisationId);
  if (siteId) q = q.eq("site_id", siteId);
  const { data, error } = await q.order("created_at", { ascending: false }).limit(1000);
  if (error) {
    if (NOT_THERE_YET.has(error.code)) return [];
    throw new Error(`Could not read how working days count (${error.code})`);
  }
  const ids = [...new Set(data.map((r) => r.created_by))];
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids.slice(0, 200));
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return data.map((r) => ({
    id: r.id,
    siteId: r.site_id,
    version: r.version,
    follows: r.follows as OfficePayVersion["follows"],
    effectiveFrom: r.effective_from,
    createdAt: r.created_at,
    byName: names.get(r.created_by) ?? null,
  }));
}

/** This pay cycle and the six after it, to start the change from. */
export async function loadOfficePayCycles(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<{ start: string; end: string }[]> {
  const current = await loadPayPeriod(supabase, organisationId, today);
  const [y, m, d] = current.start.split("-").map(Number) as [number, number, number];
  const later = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((n) =>
      loadPayPeriod(
        supabase,
        organisationId,
        new Date(Date.UTC(y, m - 1 + n, d)).toISOString().slice(0, 10),
      ),
    ),
  );
  return [current, ...later].map(({ start, end }) => ({ start, end }));
}

/** The places whose rota decides working days on any day of a pay cycle, for the pay run. */
export async function loadRotaOffices(
  supabase: Client,
  organisationId: string,
  period: { start: string; end: string },
): Promise<RotaOffice[]> {
  const held = rotaSpans(await loadOfficePayVersions(supabase, organisationId), period);
  if (held.length === 0) return [];
  const { data, error } = await supabase
    .from("sites")
    .select("id, name")
    .eq("organisation_id", organisationId)
    .in("id", [...new Set(held.map((v) => v.siteId))]);
  if (error) throw new Error(`Could not read your premises (${error.code})`);
  const names = new Map((data ?? []).map((s) => [s.id, s.name]));
  return held
    .map((v) => ({ ...v, name: names.get(v.siteId) ?? "One of your premises" }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.since.localeCompare(b.since));
}

/** Whose shifts or place changed after the run was worked out, in words; null when nobody's did. */
export async function rotaChangedMessage(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("office_rota_changes", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  // It only explains a refusal, which stands either way.
  if (error) return null;
  return rotaChangedText(data.map((r) => ({ name: r.worker_name, place: r.site_name })));
}

/**
 * Those who can approve payroll and changed shifts, in this run's cycle, of people it pays at a
 * place on the rota (security review L3). Shown at the approval; it stops nobody.
 */
export async function loadRotaEditors(
  supabase: Client,
  organisationId: string,
  runId: string,
  userId: string,
): Promise<RotaEditor[]> {
  const { data, error } = await supabase.rpc("office_rota_editors", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  if (error) {
    if (NOT_THERE_YET.has(error.code)) return [];
    throw new Error(`Could not read who changed the rota (${error.code})`);
  }
  return data
    .map((r) => ({ place: r.site_name, name: r.full_name, you: r.user_id === userId }))
    .sort((a, b) => Number(b.you) - Number(a.you) || a.place.localeCompare(b.place));
}
