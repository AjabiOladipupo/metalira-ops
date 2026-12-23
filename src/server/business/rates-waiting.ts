import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  previewAgreedRates,
  waitingForRates,
  type AgreedPreview,
  type AgreedVersion,
  type WaitingContract,
} from "@/lib/billing/waiting-rates";
import { activationIssuesFromDb } from "@/lib/activation";
import { accessFromRole, canSeeArea, type Access } from "@/lib/access";
import { formatMinutes } from "@/lib/billing/pricing";
import { formatDate } from "@/lib/dates";
import type { Kobo } from "@/lib/money";
import { toRateLinePayload } from "@/lib/rate-cards";
import { refusalText } from "@/lib/refusals";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database, Json } from "@/types/db";

import type { ActivationResult } from "./activation";
import { organisationToday } from "./contracts-data";
import { CONTRACT_EDITORS } from "./contracts";
import { rateLinesField } from "./contract-schemas";
import { parseUnbilledInputs, UnbilledReadError } from "./invoicing/unbilled";

/**
 * Slice 13.7: a rota before rates are agreed (docs/PHASE_13.md "What 13.7 built"), as `mutate()`
 * specs over the migration's functions, each run with the signed-in user's own client. The database
 * checks the role, the areas, the dates and the contract's state again. Never through Lira.
 */

type Client = SupabaseClient<Database>;

/** Who may say worked days won't be billed: as a returned milestone (slice 8.7). */
export const DAY_WRITERS_OFF = ["owner", "super_admin", "finance"] as const;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const PLAIN = /^[^\p{Cc}<>]*$/u;

const plain = (min: number, max: number, missing: string) =>
  z
    .string()
    .trim()
    .min(min, missing)
    .max(max, `${max} characters or fewer`)
    .regex(PLAIN, "Plain text only")
    .refine((v) => !/:\/\/|www\./i.test(v), "Leave out web addresses");

const checkbox = z
  .union([z.boolean(), z.string().max(5)])
  .optional()
  .transform((v) => v === true || v === "on" || v === "true");

function fromDbError(error: PostgrestError): never {
  if (error.code === "42501") throw new MutationError("forbidden", error.message);
  if (error.code === "P0002" || error.code === "22023") {
    throw new MutationError("invalid", error.message);
  }
  // The database's own sentence names the days or the post, which the general words can't.
  if (/^ML(NR.|RC\d|PC\d|PO\d|CO\d)$/.test(error.code)) {
    throw new MutationError("invalid", error.message);
  }
  if (/^MLCT\d$/.test(error.code)) {
    // Every missing item in its own words: these forms have no checklist beside them.
    const said = activationIssuesFromDb(error).map((i) => i.message);
    throw new MutationError("invalid", said.length > 0 ? said.join(" ") : error.message);
  }
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words);
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

function activationResult(contractId: string, raw: unknown): ActivationResult {
  const r = (raw ?? {}) as Record<string, unknown>;
  return {
    contractId,
    status: String(r.status ?? ""),
    goLiveDate: typeof r.go_live_date === "string" ? r.go_live_date : null,
    activatedNow: r.activated_now === true,
    sendWelcome: r.send_welcome === true,
    posts: Number(r.posts ?? 0),
    requirements: Number(r.requirements ?? 0),
  };
}

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

export const startWithoutRatesSchema = z.object({
  contractId: z.uuid("Choose a contract"),
  goLiveDate: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || ISO_DATE.test(v), "Choose a date"),
  sendWelcome: checkbox,
});

/** A draft contract with no rate card goes live; its days wait for a price. */
export const startWithoutRatesSpec: MutationSpec<typeof startWithoutRatesSchema, ActivationResult> =
  {
    area: "clients",
    schema: startWithoutRatesSchema,
    roles: CONTRACT_EDITORS,
    run: async ({ supabase, organisationId, data }) => {
      const { data: result, error } = await supabase.rpc("start_contract_without_rates", {
        p_organisation_id: organisationId,
        p_contract_id: data.contractId,
        ...(data.goLiveDate ? { p_go_live_date: data.goLiveDate } : {}),
        p_send_welcome: data.sendWelcome,
      });
      if (error) fromDbError(error);
      return activationResult(data.contractId, result);
    },
  };

/** How the client will pay, as the start form asks it: the contract's type and its posts' unit. */
export const PAY_WAYS = {
  month: { type: "fixed_monthly", unit: "shift" },
  shift: { type: "manned_post", unit: "shift" },
  hour: { type: "manned_post", unit: "hour" },
  visit: { type: "per_visit", unit: "visit" },
  // "I don't know yet": treated as a month until someone changes it (`changePayWaySpec`).
  unknown: { type: "fixed_monthly", unit: "shift" },
} as const;
export type PayWay = keyof typeof PAY_WAYS;

export const MAX_START_SHIFTS = 10;

const startShift = z.object({
  role: plain(1, 80, "Say who is needed, such as a guard or a cleaner"),
  band: z.string().trim().max(40, "40 characters or fewer").regex(PLAIN, "Plain text only"),
  days: z.array(z.number().int().min(1).max(7)).min(1, "Choose at least one day"),
  start: z.string().regex(TIME, "Choose a start time on the quarter hour"),
  end: z.string().regex(TIME, "Choose an end time on the quarter hour"),
  count: z
    .string()
    .trim()
    .regex(/^\d{1,3}$/, "How many people: 1 to 200")
    .transform(Number)
    .refine((n) => n >= 1 && n <= 200, "How many people: 1 to 200"),
});

/** The shifts travel as one JSON field, each value as typed. */
const startShifts = z
  .string()
  .max(20_000)
  .transform((text, ctx) => {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    const parsed = z.array(startShift).min(1).max(MAX_START_SHIFTS).safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const index = typeof issue?.path[0] === "number" ? issue.path[0] : null;
      const message = issue?.message ?? "Add at least one shift";
      ctx.addIssue({
        code: "custom",
        message: index === null ? "Add at least one shift" : `Shift ${index + 1}: ${message}`,
      });
      return z.NEVER;
    }
    return parsed.data;
  });

export const startRotaSchema = z.object({
  clientId: z.uuid("Choose the client"),
  siteId: z.uuid("Choose the site"),
  payWay: z.enum(["month", "shift", "hour", "visit", "unknown"], "Choose how the client will pay"),
  startDate: z.string().trim().regex(ISO_DATE, "Choose the first day"),
  shifts: startShifts,
});

export interface StartRotaResult extends ActivationResult {
  siteId: string;
  startDate: string;
}

/** The one form: the site, the shifts and how many people. Makes the contract, posts and shifts. */
export const startRotaSpec: MutationSpec<typeof startRotaSchema, StartRotaResult> = {
  area: "clients",
  schema: startRotaSchema,
  roles: CONTRACT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const way = PAY_WAYS[data.payWay];
    const { data: result, error } = await supabase.rpc("start_rota_without_rates", {
      p_organisation_id: organisationId,
      p_rota: {
        client_id: data.clientId,
        site_id: data.siteId,
        type: way.type,
        unit: way.unit,
        start_date: data.startDate,
        posts: data.shifts.map((s) => ({
          role: s.role,
          band: s.band,
          days: s.days,
          start: s.start,
          end: s.end,
          count: s.count,
        })),
      } as Json,
    });
    if (error) fromDbError(error);
    const contractId = String((result as Record<string, unknown> | null)?.contract_id ?? "");
    return {
      ...activationResult(contractId, result),
      siteId: data.siteId,
      startDate: data.startDate,
    };
  },
};

// ---------------------------------------------------------------------------
// What waits
// ---------------------------------------------------------------------------

/** The contracts with no agreed price and what waits on each up to today, longest first. */
export async function loadWaitingForRates(
  supabase: Client,
  organisationId: string,
): Promise<WaitingContract[]> {
  // Most companies have none: one small read says so.
  const { data: contracts, error } = await supabase
    .from("contracts")
    .select("id, client_id, rate_cards(id)")
    .eq("organisation_id", organisationId)
    .eq("started_without_rates", true)
    .limit(1000);
  if (error) throw new Error(`Could not read contracts (${error.code})`);
  const waiting = (contracts ?? []).filter((c) => (c.rate_cards ?? []).length === 0);
  if (waiting.length === 0) return [];
  const today = await organisationToday(supabase, organisationId);
  const read = await supabase.rpc("unbilled_inputs", {
    p_organisation_id: organisationId,
    p_up_to: today,
    p_client_ids: [...new Set(waiting.map((c) => c.client_id))].slice(0, 500),
  });
  if (read.error) throw new UnbilledReadError(read.error.code, read.error.message);
  const ids = new Set(waiting.map((c) => c.id));
  return waitingForRates(parseUnbilledInputs(read.data)).filter((w) => ids.has(w.contractId));
}

const waitingState = z.object({
  started_without_rates: z.boolean(),
  waiting: z.boolean(),
  type: z.enum(["manned_post", "per_visit", "fixed_monthly", "per_job"]),
  work_invoiced: z.boolean(),
  invoiced: z.boolean(),
  digest: z.string(),
  posts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      site_id: z.string(),
      role: z.string(),
      band: z.string(),
      unit: z.enum(["shift", "hour", "visit"]),
      opened_on: z.string(),
      closed_on: z.string().nullable(),
    }),
  ),
  write_offs: z.array(
    z.object({
      id: z.string(),
      post_id: z.string().nullable(),
      from: z.string(),
      to: z.string(),
      reason: z.string(),
      created_at: z.string(),
    }),
  ),
});
export type RatesWaiting = z.output<typeof waitingState>;

/** One contract's state: whether it waits, its posts, its write-offs and the fingerprint. */
export async function loadRatesWaiting(
  supabase: Client,
  organisationId: string,
  contractId: string,
): Promise<RatesWaiting> {
  const { data, error } = await supabase.rpc("rates_waiting", {
    p_organisation_id: organisationId,
    p_contract_id: contractId,
  });
  if (error) fromDbError(error);
  return waitingState.parse(data);
}

// ---------------------------------------------------------------------------
// Agreeing
// ---------------------------------------------------------------------------

export const MAX_PRICE_DATES = 12;

const versionsField = z
  .string()
  .max(200_000, "Too many prices")
  .transform((text, ctx): AgreedVersion[] => {
    const fail = (message: string) => {
      ctx.addIssue({ code: "custom", message });
      return z.NEVER;
    };
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return fail("Add the price");
    }
    if (!Array.isArray(raw) || raw.length === 0) return fail("Add the price");
    if (raw.length > MAX_PRICE_DATES) return fail(`Add ${MAX_PRICE_DATES} price dates or fewer`);
    const out: AgreedVersion[] = [];
    for (const item of raw as unknown[]) {
      const { from, lines } = (item ?? {}) as { from?: unknown; lines?: unknown };
      if (typeof from !== "string" || !ISO_DATE.test(from)) {
        return fail("Choose the date each price starts");
      }
      const last = out.at(-1);
      if (last && from <= last.effectiveFrom) {
        return fail("Give each price its own date, oldest first");
      }
      const parsed = rateLinesField.safeParse(JSON.stringify(lines ?? null));
      if (!parsed.success) {
        return fail(
          `Price from ${formatDate(from)}: ${parsed.error.issues[0]?.message ?? "check it"}`,
        );
      }
      out.push({ effectiveFrom: from, lines: parsed.data });
    }
    return out;
  });

export const agreeRatesSchema = z.object({
  contractId: z.uuid("Choose a contract"),
  versions: versionsField,
  /** What waited when the figures were shown; the database refuses when it changed. */
  expected: z.string().trim().max(64).default(""),
  /** Settles the days before the first price as "Won't be billed", by someone who may. */
  writeOffReason: z
    .string()
    .trim()
    .max(500, "500 characters or fewer")
    .regex(PLAIN, "Plain text only")
    .optional()
    .transform((v) => (v ? v : null)),
});

export interface AgreeResult {
  contractId: string;
  versions: number;
}

export const agreeRatesSpec: MutationSpec<typeof agreeRatesSchema, AgreeResult> = {
  area: "clients",
  schema: agreeRatesSchema,
  roles: CONTRACT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: result, error } = await supabase.rpc("agree_contract_rates", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_versions: data.versions.map((v) => ({
        effective_from: v.effectiveFrom,
        lines: v.lines.map(toRateLinePayload),
      })) as unknown as Json,
      p_expected: data.expected,
      ...(data.writeOffReason ? { p_write_off_reason: data.writeOffReason } : {}),
    });
    if (error) fromDbError(error);
    const r = (result ?? {}) as Record<string, unknown>;
    return {
      contractId: data.contractId,
      versions: Number(r.versions ?? 0),
    };
  },
};

/** What the typed prices come to on the days worked so far, with the fingerprint to confirm on. */
export async function loadAgreedPreview(
  supabase: Client,
  organisationId: string,
  contractId: string,
  versions: readonly AgreedVersion[],
): Promise<{ preview: AgreedPreview; digest: string }> {
  // The fingerprint first: a day approved between the two reads makes the confirm ask again.
  const state = await loadRatesWaiting(supabase, organisationId, contractId);
  if (!state.waiting) {
    throw new MutationError(
      "invalid",
      "This contract isn't waiting for its first rates. Use Change rates instead.",
    );
  }
  const { data: contract, error: contractError } = await supabase
    .from("contracts")
    .select("client_id")
    .eq("organisation_id", organisationId)
    .eq("id", contractId)
    .maybeSingle();
  if (contractError || !contract) {
    throw new MutationError("invalid", "That contract wasn't found. Reload the page.");
  }
  const today = await organisationToday(supabase, organisationId);
  const { data, error } = await supabase.rpc("unbilled_inputs", {
    p_organisation_id: organisationId,
    p_up_to: today,
    p_client_ids: [contract.client_id],
  });
  if (error) fromDbError(error);
  return {
    preview: previewAgreedRates(parseUnbilledInputs(data), contractId, versions),
    digest: state.digest,
  };
}

/** What the agree screen shows before Confirm. Amounts are null for a role that sees no billing. */
export interface AgreeView {
  digest: string;
  showsMoney: boolean;
  drafts: {
    period: string;
    lines: {
      description: string;
      source: string;
      quantity: string;
      rateKobo: string | null;
      amountKobo: string | null;
    }[];
  }[];
  subtotalKobo: string | null;
  vatKobo: string | null;
  totalKobo: string | null;
  overtimeNotBilled: string[];
  gap: { from: string; to: string } | null;
  pendingDays: number;
  pendingKobo: string | null;
}

/** Only those who see Ready to bill or Invoices see what the work comes to (security L2). */
export function seesBillingMoney(access: Access): boolean {
  return canSeeArea(access, "unbilled") || canSeeArea(access, "invoices");
}

/** `agreeRatesSpec`'s first press: checks the role and the prices, prices the days, writes nothing. */
export const previewAgreeSpec: MutationSpec<typeof agreeRatesSchema, AgreeView> = {
  area: "clients",
  schema: agreeRatesSchema,
  roles: CONTRACT_EDITORS,
  run: async ({ supabase, organisationId, data, role, access }) => {
    const { preview, digest } = await loadAgreedPreview(
      supabase,
      organisationId,
      data.contractId,
      data.versions,
    );
    const showsMoney = seesBillingMoney(access ?? accessFromRole(role));
    const money = (k: Kobo) => (showsMoney ? k.toString() : null);
    return {
      digest,
      showsMoney,
      drafts: preview.drafts.map((d) => ({
        period: d.periodLabel,
        lines: d.lines.map((l) => ({
          description: l.description,
          source: l.sourceSummary,
          quantity:
            l.unit === "hour"
              ? formatMinutes(
                  l.sources.reduce((m, x) => m + (x.kind === "work_unit" ? x.minutes : 0), 0),
                )
              : l.quantity,
          rateKobo: money(l.unitRateKobo),
          amountKobo: money(l.amountKobo),
        })),
      })),
      subtotalKobo: money(preview.subtotalKobo),
      vatKobo: money(preview.vatKobo),
      totalKobo: money(preview.totalKobo),
      overtimeNotBilled: preview.overtimeNotBilled.map((g) => g.label),
      gap: preview.gap,
      pendingDays: preview.pendingDays,
      pendingKobo: money(preview.pendingKobo),
    };
  },
};

export const changePayWaySchema = z.object({
  contractId: z.uuid("Choose a contract"),
  payWay: z.enum(["month", "shift", "hour", "visit"], "Choose how the client will pay"),
});

/** How the client pays, while no price is agreed: the contract, its posts and its waiting days. */
export const changePayWaySpec: MutationSpec<typeof changePayWaySchema, { days: number }> = {
  area: "clients",
  schema: changePayWaySchema,
  roles: CONTRACT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const way = PAY_WAYS[data.payWay];
    const { data: result, error } = await supabase.rpc("change_client_pay_way", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_type: way.type,
      p_unit: way.unit,
    });
    if (error) fromDbError(error);
    return { days: Number((result as { days?: number } | null)?.days ?? 0) };
  },
};

export const takeBackRatesSchema = z.object({
  contractId: z.uuid("Choose a contract"),
  reason: plain(3, 500, "Say why, in a few words"),
});

/** "Take back these rates": only until any invoice, draft or posted, has used them. */
export const takeBackRatesSpec: MutationSpec<typeof takeBackRatesSchema, { contractId: string }> = {
  area: "clients",
  schema: takeBackRatesSchema,
  roles: CONTRACT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("take_back_agreed_rates", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_reason: data.reason,
    });
    if (error) fromDbError(error);
    return { contractId: data.contractId };
  },
};

// ---------------------------------------------------------------------------
// Won't be billed
// ---------------------------------------------------------------------------

export const writeOffDaysSchema = z.object({
  contractId: z.uuid("Choose a contract"),
  postId: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : null))
    .refine((v) => v === null || z.uuid().safeParse(v).success, "Choose a post"),
  from: z.string().trim().regex(ISO_DATE, "Choose the first day"),
  to: z.string().trim().regex(ISO_DATE, "Choose the last day"),
  reason: plain(3, 500, "Say why, in a few words"),
});

/** Days with no agreed price that won't be billed: off Ready to bill for good, undone by a new row. */
export const writeOffDaysSpec: MutationSpec<typeof writeOffDaysSchema, { id: string }> = {
  area: "unbilled",
  schema: writeOffDaysSchema,
  roles: DAY_WRITERS_OFF,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("write_off_unpriced_days", {
      p_organisation_id: organisationId,
      p_contract_id: data.contractId,
      p_from: data.from,
      p_to: data.to,
      p_reason: data.reason,
      ...(data.postId ? { p_post_id: data.postId } : {}),
    });
    if (error) fromDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export const undoWriteOffSchema = z.object({
  writeOffId: z.uuid("Choose the days"),
  reason: plain(3, 500, "Say why, in a few words"),
});

export const undoWriteOffSpec: MutationSpec<typeof undoWriteOffSchema, { id: string }> = {
  area: "unbilled",
  schema: undoWriteOffSchema,
  roles: DAY_WRITERS_OFF,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("undo_billing_write_off", {
      p_organisation_id: organisationId,
      p_write_off_id: data.writeOffId,
      p_reason: data.reason,
    });
    if (error) fromDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};
