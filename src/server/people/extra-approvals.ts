import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  EXTRA_KINDS,
  EXTRA_ROLES,
  extraSetupSchema,
  extraWaitingSchema,
  type ExtraKind,
  type ExtraSetup,
  type ExtraWaiting,
} from "@/lib/extra-approvals";
import { parseNairaToKobo } from "@/lib/money";
import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

/**
 * The extra approval step (slice 4.2a; docs/PHASE_12_WAVE_4.md). The database decides who may set
 * it and give it, and refuses the last approval without it; nothing here reaches Lira.
 */
type Client = SupabaseClient<Database>;

function fromDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLXA0", "MLXA2"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (/^ML(XA|EX)[1-9A-Z]$/.test(code) || code === "22023" || code === "P0002") {
    throw new MutationError("invalid", message);
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;
const flag = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());

export const extraStepSchema = z
  .object({
    kind: z.enum(EXTRA_KINDS),
    enabled: flag,
    /** "role:hr" or "person:<membership id>". */
    approver: z.preprocess(blankToUndefined, z.string().max(60).optional()),
    over: z.preprocess(blankToUndefined, z.string().trim().max(20).optional()),
  })
  .transform((v, ctx) => {
    const fail = (message: string) => {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    };
    let role: (typeof EXTRA_ROLES)[number] | undefined;
    let membershipId: string | undefined;
    let overDays: number | undefined;
    let overKobo: bigint | undefined;
    if (v.enabled) {
      const [type, id] = (v.approver ?? "").split(":");
      if (type === "role") role = EXTRA_ROLES.find((r) => r === id);
      if (type === "person" && z.uuid().safeParse(id).success) membershipId = id;
      if (!role && !membershipId) return fail("Choose who approves.");
      if (v.over && v.kind === "leave") {
        overDays = Number(v.over);
        if (!(overDays >= 0 && overDays <= 366 && Number.isInteger(overDays * 2))) {
          return fail("Enter whole or half days, up to 366, or leave it empty.");
        }
      }
      if (v.over && v.kind === "expense") {
        try {
          overKobo = parseNairaToKobo(v.over);
        } catch {
          return fail("Enter an amount in naira, or leave it empty.");
        }
        if (overKobo < 0n || overKobo > 100_000_000_000n) {
          return fail("Enter an amount up to ₦1,000,000,000.");
        }
      }
    }
    return { kind: v.kind, enabled: v.enabled, role, membershipId, overDays, overKobo };
  });

export const extraStepSpec: MutationSpec<
  typeof extraStepSchema,
  { changed: boolean; id?: string }
> = {
  area: "settings",
  module: "people",
  schema: extraStepSchema,
  roles: ["owner", "super_admin"],
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("set_approval_extra_step", {
      p_organisation_id: organisationId,
      p_kind: data.kind,
      p_enabled: data.enabled,
      p_role: data.role,
      p_membership_id: data.membershipId,
      p_over_days: data.overDays,
      p_over_kobo: data.overKobo === undefined ? undefined : Number(data.overKobo),
    });
    if (error) fromDbError(error);
    return z.object({ changed: z.boolean(), id: z.string().optional() }).parse(saved);
  },
};

export const decideExtraSchema = z.object({
  kind: z.enum(EXTRA_KINDS),
  id: z.uuid(),
  approve: flag,
  reason: z.preprocess(blankToUndefined, z.string().trim().max(500).optional()),
  business: flag,
});

/** Any manager's roles: the database says whether this approval is theirs. */
export const decideExtraSpec: MutationSpec<
  typeof decideExtraSchema,
  { id: string; kind: ExtraKind; status: string }
> = {
  area: "people",
  module: "people",
  schema: decideExtraSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("decide_extra_approval", {
      p_organisation_id: organisationId,
      p_kind: data.kind,
      p_id: data.id,
      p_approve: data.approve,
      p_reason: data.approve ? undefined : data.reason,
      p_business: data.approve && data.business,
    });
    if (error) fromDbError(error);
    const { status } = z.object({ status: z.string() }).parse(saved);
    return { id: data.id, kind: data.kind, status };
  },
};

export async function loadExtraSetup(
  supabase: Client,
  organisationId: string,
): Promise<ExtraSetup> {
  const { data, error } = await supabase.rpc("approval_extra_setup", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the approval steps (${error.code})`);
  return extraSetupSchema.parse(data);
}

/** What waits for this person's extra approval, oldest first. */
export async function loadExtraWaiting(
  supabase: Client,
  organisationId: string,
): Promise<ExtraWaiting[]> {
  const { data, error } = await supabase.rpc("extra_approvals_waiting", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read what waits (${error.code})`);
  return extraWaitingSchema.parse(data);
}

/** Of these leave requests, the ones whose HR approval waits, and for whom. */
export async function loadLeaveWaitingFor(
  supabase: Client,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase.rpc("extra_waiting_for", {
    p_organisation_id: organisationId,
    p_kind: "leave",
    p_ids: [...ids],
  });
  if (error) throw new Error(`Could not read the approval steps (${error.code})`);
  return new Map((data ?? []).map((r) => [r.id, r.waiting_for]));
}

/**
 * Of these requests or claims, the ones this person can't approve because they, or someone for
 * them, already approved a step (slice 4.6). Declining stays open.
 */
export async function loadApprovalsBarred(
  supabase: Client,
  organisationId: string,
  kind: ExtraKind,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { data, error } = await supabase.rpc("approvals_barred", {
    p_organisation_id: organisationId,
    p_kind: kind,
    p_ids: [...ids],
  });
  if (error) throw new Error(`Could not read the approval steps (${error.code})`);
  return new Set(data ?? []);
}

export interface ExtraDecisionRow {
  decision: "approved" | "declined";
  note: string | null;
  at: string;
  by: string | null;
}

/** The extra decision on each leave request the person may read, for the managers' pages. */
export async function loadLeaveExtraDecisions(
  supabase: Client,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, ExtraDecisionRow>> {
  if (ids.length === 0) return new Map();
  const { data, error } = await supabase.rpc("leave_extra_decisions", {
    p_organisation_id: organisationId,
    p_ids: [...ids],
  });
  if (error) throw new Error(`Could not read the approval steps (${error.code})`);
  return new Map(
    (data ?? []).map((r) => [
      r.id,
      {
        decision: r.decision === "approved" ? "approved" : "declined",
        note: r.note,
        at: r.decided_at ?? "",
        by: r.actor_name,
      },
    ]),
  );
}
