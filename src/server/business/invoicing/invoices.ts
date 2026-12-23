import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";
import { z } from "zod";

import type { ComputedDraft, ManualLineRecord } from "@/lib/billing/drafts";
import { formatInvoiceNumber } from "@/lib/billing/numbers";
import { formatVatRate, vatOffWording } from "@/lib/billing/vat";
import { addDays, formatDate } from "@/lib/dates";
import { formatNaira, parseNairaToKobo, sumKobo, type Kobo } from "@/lib/money";
import { DEFAULT_WHT_BPS, SERVICE_TYPES, type ServiceType } from "@/lib/rate-cards";
import type { ManagerRole } from "@/lib/roles";
import { organisationToday } from "@/server/business/contracts-data";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Json } from "@/types/db";

import { DepositError } from "@/lib/billing/deposits";

import {
  DraftReadError,
  loadDraftExtras,
  priceDraft,
  type DraftExtras,
  type PricedDraft,
} from "./invoice-drafts";
import { draftPayload } from "@/lib/billing/drafts";
import { loadUnbilledQueue, UnbilledReadError } from "./unbilled";

/**
 * Invoice drafts and posting (slice 6.2; docs/PHASE_6.md decisions 1, 2, 8, 9, 12 and 28).
 *
 * - Drafting, refreshing and manual lines: the server reads the inputs as the signed-in user
 *   (public.invoice_draft_inputs checks the role and the trusted session), prices them with the
 *   billing engine and writes the figures with the secret key through create_invoice_drafts or
 *   refresh_invoice_draft, naming the user; the database checks the role again and every figure
 *   it can. A signed-in user can't write invoice figures at all.
 * - Posting: the server re-gathers the inputs as the user for the chosen issue date, prices the
 *   draft again and passes the hash it got and the draft's payment terms to post_invoice (secret
 *   key, naming the user, owner or Finance); a different hash or different terms are refused ("Something changed since this draft was made: refresh
 *   it"), and the database re-checks the sources, VAT and posting facts under locks.
 * - Discarding is the user's own call (public.discard_invoice_draft), with a reason.
 * Every write has a preview, used by the screen's confirm step and the capability registry.
 */

/** Who reads invoices (docs/PHASE_6.md "Roles and access"). */
export const INVOICE_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Who drafts, refreshes, edits manual lines on and discards drafts. */
export const INVOICE_DRAFTERS = [
  "owner",
  "super_admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Who posts (and, from 6.3, sends). */
export const INVOICE_POSTERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export const STALE_MESSAGE = "Something changed since this draft was made: refresh it.";

const money = (k: Kobo) => formatNaira(k);
const moneyShort = (k: Kobo) => formatNaira(k, { whole: k % 100n === 0n });

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

// FP.5 adds the deposit refusals (MLDP1 to MLDP6); AP.4 (review L7) a feature paused by Metalira
// support (MLFK1: client emails).
const PLAIN_CODES = /^(MLHE1|MLIN[0-9A-Z]|MLHO4|MLINB|MLDP[1-7]|MLFK1)$/;

/** Maps a refusal from the invoice functions to a MutationError, never echoing input. */
export function fromInvoiceDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", "That invoice wasn't found. Reload the page.");
  }
  if (PLAIN_CODES.test(error.code)) {
    // The functions' messages are written for the screen and carry no personal data.
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "23505" || error.code === "23P01") {
    throw new MutationError(
      "invalid",
      "Some of this work is already on another invoice. Reload the queue.",
    );
  }
  // The code only: a constraint's details can carry row values (security review L7).
  throw new MutationError(
    "failed",
    "The change was not saved.",
    {},
    { cause: { code: error.code } },
  );
}

function fromReadError(error: unknown): never {
  if (error instanceof DraftReadError || error instanceof UnbilledReadError) {
    fromInvoiceDbError({ code: error.code, message: error.message });
  }
  throw error;
}

// ---------------------------------------------------------------------------
// Reads used by the writes
// ---------------------------------------------------------------------------

export interface InvoiceHead {
  id: string;
  contractId: string;
  clientId: string;
  lifecycle: "draft" | "posted" | "discarded";
  periodFrom: string;
  periodTo: string;
  inputsSha256: string;
  billedEarlyReason: string | null;
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  lineCount: number;
}

async function readHead(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
): Promise<InvoiceHead> {
  const { data, error } = await ctx.supabase
    .from("invoices")
    .select(
      "id, contract_id, client_id, lifecycle, period_from, period_to, inputs_sha256, billed_early_reason, subtotal_kobo::text, vat_kobo::text, total_kobo::text, invoice_lines!invoice_lines_invoice_fkey(count)",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("id", invoiceId)
    .maybeSingle();
  if (error) fromInvoiceDbError(error);
  if (!data) throw new MutationError("invalid", "That invoice wasn't found. Reload the page.");
  const row = data as unknown as {
    id: string;
    contract_id: string;
    client_id: string;
    lifecycle: InvoiceHead["lifecycle"];
    period_from: string;
    period_to: string;
    inputs_sha256: string;
    billed_early_reason: string | null;
    subtotal_kobo: string;
    vat_kobo: string;
    total_kobo: string;
    invoice_lines: { count: number }[];
  };
  return {
    id: row.id,
    contractId: row.contract_id,
    clientId: row.client_id,
    lifecycle: row.lifecycle,
    periodFrom: row.period_from,
    periodTo: row.period_to,
    inputsSha256: row.inputs_sha256,
    billedEarlyReason: row.billed_early_reason,
    subtotalKobo: BigInt(row.subtotal_kobo),
    vatKobo: BigInt(row.vat_kobo),
    totalKobo: BigInt(row.total_kobo),
    lineCount: row.invoice_lines[0]?.count ?? 0,
  };
}

export async function draftHead(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
  /** The draft as the person saw it (its inputs hash): a draft changed since is refused. */
  expectedSha?: string,
): Promise<InvoiceHead> {
  const head = await readHead(ctx, invoiceId);
  if (head.lifecycle !== "draft") {
    throw new MutationError(
      "invalid",
      head.lifecycle === "posted"
        ? "This invoice is posted and never changes. Credit it instead."
        : "This draft was discarded.",
    );
  }
  if (expectedSha !== undefined && expectedSha !== head.inputsSha256) {
    throw new MutationError(
      "invalid",
      "Someone changed this draft while you were looking at it. Reload it and check again.",
    );
  }
  return head;
}

/** A draft's manual lines, deposit and deductions, as stored (FP.5 adds the last two). */
export async function draftExtras(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
): Promise<DraftExtras> {
  return loadDraftExtras(ctx.supabase, ctx.organisationId, invoiceId).catch(fromReadError);
}

export async function repriceDraft(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  head: InvoiceHead,
  issueDate: string,
  extras: DraftExtras,
): Promise<PricedDraft> {
  try {
    return await priceDraft(ctx.supabase, ctx.organisationId, {
      contractId: head.contractId,
      period: { from: head.periodFrom, to: head.periodTo },
      issueDate,
      invoiceId: head.id,
      manualLines: extras.manual,
      deposit: extras.deposit,
      deductions: extras.deductions,
    });
  } catch (error) {
    // FP.5: a deduction the engine refuses (written for the screen, no personal data).
    if (error instanceof DepositError) throw new MutationError("invalid", error.message);
    fromReadError(error);
  }
}

export type RefreshEvent =
  | "refreshed"
  | "manual_line_added"
  | "manual_line_removed"
  | "deposit_deducted"
  | "deposit_deduction_removed";

export async function writeRefresh(
  ctx: Pick<MutationContext, "organisationId" | "userId">,
  head: InvoiceHead,
  priced: PricedDraft,
  event: RefreshEvent,
): Promise<{ invoiceId: string }> {
  if (priced.draft.lines.length === 0) {
    throw new MutationError(
      "invalid",
      "Nothing is left to bill on this draft. Discard it instead.",
    );
  }
  const admin = createAdminSupabase({ channel: "web" });
  const { error } = await admin.rpc("refresh_invoice_draft", {
    p_organisation_id: ctx.organisationId,
    p_actor: ctx.userId,
    p_invoice_id: head.id,
    p_expected_sha256: head.inputsSha256,
    p_draft: draftPayload(
      priced.draft,
      priced.inputs,
      priced.inputsSha256,
      head.billedEarlyReason,
    ) as unknown as Json,
    p_event: event,
  });
  if (error) fromInvoiceDbError(error);
  return { invoiceId: head.id };
}

export function totalsChanges(
  before: { subtotalKobo: Kobo; vatKobo: Kobo; totalKobo: Kobo; lines: number } | null,
  after: ComputedDraft,
): CapabilityPreview["changes"] {
  const row = (label: string, b: Kobo | undefined, a: Kobo) => ({
    label,
    ...(b !== undefined ? { before: money(b) } : {}),
    after: money(a),
  });
  return [
    {
      label: "Lines",
      ...(before ? { before: String(before.lines) } : {}),
      after: String(after.lines.length),
    },
    row("Subtotal", before?.subtotalKobo, after.totals.subtotalKobo),
    row(vatLabel(after), before?.vatKobo, after.totals.vatKobo),
    row("Total", before?.totalKobo, after.totals.totalKobo),
  ];
}

export function vatLabel(draft: Pick<ComputedDraft, "vatTreatment" | "vatRateBps">): string {
  switch (draft.vatTreatment) {
    case "standard":
      return `VAT ${formatVatRate(draft.vatRateBps)}`;
    case "zero_rated":
      return "VAT 0.00%";
    case "exempt":
      return "VAT (exempt)";
    case "not_charged":
      return "VAT (not charged)";
    default:
      return "VAT (not registered)";
  }
}

// ---------------------------------------------------------------------------
// Draft from work ready to bill
// ---------------------------------------------------------------------------

const isoDate = (message: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, message);
const uuid = z.uuid("Reload the page and try again.");
export const plainReason = (min: number, max: number, message: string) =>
  z
    .string()
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .refine(
      (v) =>
        v.length >= min && v.length <= max && !/[\p{Cc}<>]/u.test(v) && !/:\/\/|www\./i.test(v),
      message,
    );

export const createDraftsSchema = z
  .object({
    upTo: isoDate("Choose the period."),
    billToToday: z
      .enum(["on", "true", ""])
      .optional()
      .transform((v) => v === "on" || v === "true"),
    reason: z.string().max(400).optional(),
    clientIds: z
      .string()
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(uuid).min(1, "Pick at least one client.").max(200)),
  })
  .transform((v, ctx) => {
    const reason = (v.reason ?? "").replace(/\s+/g, " ").trim();
    if (v.billToToday) {
      if (reason.length < 3 || /[\p{Cc}<>]/u.test(reason) || /:\/\/|www\./i.test(reason)) {
        ctx.addIssue({
          code: "custom",
          path: ["reason"],
          message: "Say why you are billing the running period early.",
        });
        return z.NEVER;
      }
    }
    return { ...v, reason: v.billToToday ? reason : null };
  });

export interface DraftPlan {
  today: string;
  drafts: PricedDraft[];
  billedEarlyReason: string | null;
}

/** Prices one draft per contract and period of the picked clients, as the queue shows them. */
export async function planDrafts(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createDraftsSchema>,
): Promise<DraftPlan> {
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  if (data.upTo > today) throw new MutationError("invalid", "Choose a day up to today.");
  let queue;
  try {
    queue = await loadUnbilledQueue(ctx.supabase, ctx.organisationId, {
      upTo: data.billToToday ? today : data.upTo,
      billToToday: data.billToToday,
      clientIds: data.clientIds,
    });
  } catch (error) {
    fromReadError(error);
  }
  const all = queue.clients.flatMap((c) =>
    c.contracts.flatMap((k) => k.drafts.map((d) => ({ contractId: k.id, period: d.period }))),
  );
  // Work approved late into a period that already has a draft is billed by refreshing that draft.
  const { data: open, error: openError } = await ctx.supabase
    .from("invoices")
    .select("contract_id, period_from, period_to")
    .eq("organisation_id", ctx.organisationId)
    .eq("lifecycle", "draft")
    .in("contract_id", [...new Set(all.map((p) => p.contractId))]);
  if (openError) fromInvoiceDbError(openError);
  const hasDraft = (p: (typeof all)[number]) =>
    (open ?? []).some(
      (o) =>
        o.contract_id === p.contractId &&
        o.period_from <= p.period.to &&
        o.period_to >= p.period.from,
    );
  const picks = all.filter((p) => !hasDraft(p));
  if (picks.length === 0 && all.length > 0) {
    throw new MutationError(
      "invalid",
      "These periods already have drafts. Open them on Invoices and refresh them to add late work.",
    );
  }
  if (picks.length === 0) {
    throw new MutationError("invalid", "Nothing is waiting to be billed for these clients.");
  }
  if (picks.length > 200) {
    throw new MutationError("invalid", "Draft up to 200 invoices at a time. Pick fewer clients.");
  }
  const drafts: PricedDraft[] = [];
  for (const pick of picks) {
    let priced: PricedDraft;
    try {
      priced = await priceDraft(ctx.supabase, ctx.organisationId, {
        contractId: pick.contractId,
        period: pick.period,
        issueDate: today,
      });
    } catch (error) {
      fromReadError(error);
    }
    if (priced.draft.lines.length > 0) drafts.push(priced);
  }
  if (drafts.length === 0) {
    throw new MutationError("invalid", "Nothing is waiting to be billed for these clients.");
  }
  // A period still running (Bill to today) carries the reason.
  return { today, drafts, billedEarlyReason: data.reason };
}

export async function previewCreateDrafts(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof createDraftsSchema>,
): Promise<CapabilityPreview> {
  return draftsPreviewOf(await planDrafts(ctx, data));
}

/** The drafts preview from a plan already priced (a Lira card pins the same plan, slice L2.2). */
export function draftsPreviewOf(plan: DraftPlan): CapabilityPreview {
  const n = plan.drafts.length;
  const sub = sumKobo(plan.drafts.map((d) => d.draft.totals.subtotalKobo));
  const vat = sumKobo(plan.drafts.map((d) => d.draft.totals.vatKobo));
  const total = sumKobo(plan.drafts.map((d) => d.draft.totals.totalKobo));
  const held = plan.drafts.reduce(
    (s, d) => s + d.draft.heldOut.reduce((t, g) => t + g.workUnitIds.length, 0),
    0,
  );
  return {
    summary: `Drafts ${n} ${n === 1 ? "invoice" : "invoices"} for ${moneyShort(total)} including VAT. Nothing is posted or sent; drafts stay editable until you post them.${held > 0 ? ` ${held} held-out Work ${held === 1 ? "Unit stays" : "Units stay"} off them.` : ""}`,
    changes: [
      { label: "Invoices to create", after: String(n) },
      { label: "Subtotal", after: money(sub) },
      { label: "VAT", after: money(vat) },
      { label: "Total", after: money(total) },
      ...plan.drafts.map((d) => {
        const contract = d.inputs.contracts[0];
        return {
          label: `${contract?.clientName ?? "Client"} · ${d.draft.periodLabel}`,
          after: money(d.draft.totals.totalKobo),
        };
      }),
    ],
  };
}

/** "Draft N invoices" on the unbilled queue. */
export const createDraftsSpec: MutationSpec<typeof createDraftsSchema, { invoiceIds: string[] }> = {
  area: "invoices",
  schema: createDraftsSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => writeDrafts(ctx, await planDrafts(ctx, ctx.data)),
};

/** Writes the drafts of a plan already priced (a Lira card writes the very plan it pinned). */
export async function writeDrafts(
  ctx: Pick<MutationContext, "organisationId" | "userId">,
  plan: DraftPlan,
): Promise<{ invoiceIds: string[] }> {
  const admin = createAdminSupabase({ channel: "web" });
  const { data, error } = await admin.rpc("create_invoice_drafts", {
    p_organisation_id: ctx.organisationId,
    p_actor: ctx.userId,
    p_drafts: plan.drafts.map((d) =>
      draftPayload(
        d.draft,
        d.inputs,
        d.inputsSha256,
        // Only a period that runs to today was billed early.
        plan.billedEarlyReason !== null && d.draft.period.to === plan.today
          ? plan.billedEarlyReason
          : null,
      ),
    ) as unknown as Json,
  });
  if (error) fromInvoiceDbError(error);
  const ids = ((data ?? {}) as { invoice_ids?: string[] }).invoice_ids ?? [];
  return { invoiceIds: ids };
}

// ---------------------------------------------------------------------------
// Refresh
// ---------------------------------------------------------------------------

/** The draft's inputs hash as the screen showed it (the confirm press changes that draft only). */
export const requiredSha = z.string().regex(/^[0-9a-f]{64}$/, "Reload the page and try again.");
/** Optional only on "Refresh draft", which Lira may offer (it re-prices whatever is there). */
const expectedSha = requiredSha.optional();

export const invoiceIdSchema = z.object({ invoiceId: uuid, expectedSha });

/** The draft as it is and as it would be re-priced today (also what a Lira card pins, slice L2.2). */
export async function refreshPlan(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
  sha?: string,
) {
  const head = await draftHead(ctx, invoiceId, sha);
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const priced = await repriceDraft(ctx, head, today, await draftExtras(ctx, head.id));
  return { head, priced };
}

export async function previewRefreshDraft(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof invoiceIdSchema>,
): Promise<CapabilityPreview> {
  return refreshPreviewOf(await refreshPlan(ctx, data.invoiceId, data.expectedSha));
}

/** The refresh preview from a plan already priced (a Lira card pins the same plan, slice L2.2). */
export function refreshPreviewOf({
  head,
  priced,
}: Awaited<ReturnType<typeof refreshPlan>>): CapabilityPreview {
  const same = priced.inputsSha256 === head.inputsSha256;
  const d = priced.draft.totals.totalKobo - head.totalKobo;
  return {
    summary: same
      ? "Nothing changed since this draft was made: refreshing keeps the same figures."
      : `Re-prices this draft from today's approved work and rates: the total ${d === 0n ? "stays" : d > 0n ? `rises by ${money(d)} to` : `falls by ${money(-d)} to`} ${money(priced.draft.totals.totalKobo)}. Nothing is posted or sent.`,
    changes: totalsChanges(
      {
        subtotalKobo: head.subtotalKobo,
        vatKobo: head.vatKobo,
        totalKobo: head.totalKobo,
        lines: head.lineCount,
      },
      priced.draft,
    ),
  };
}

/** "Refresh draft": re-prices it from current work, rates, VAT and client settings. */
export const refreshDraftSpec: MutationSpec<typeof invoiceIdSchema, { invoiceId: string }> = {
  area: "invoices",
  schema: invoiceIdSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => {
    const { head, priced } = await refreshPlan(ctx, ctx.data.invoiceId, ctx.data.expectedSha);
    return writeRefresh(ctx, head, priced, "refreshed");
  },
};

// ---------------------------------------------------------------------------
// Manual lines
// ---------------------------------------------------------------------------

/** "2", "2.5", "10" as basis points; null when it isn't a percentage from 0 to 20. */
export function percentToBps(text: string): number | null {
  const m = /^\s*(\d{1,2})(?:\.(\d{1,2}))?\s*%?\s*$/.exec(text);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps <= 2000 ? bps : null;
}

const ticked = z
  .enum(["on", "true", ""])
  .optional()
  .transform((v) => v === "on" || v === "true");

export const addManualLineSchema = z
  .object({
    invoiceId: uuid,
    expectedSha: requiredSha,
    description: plainReason(1, 300, "Describe the line in plain text, up to 300 characters."),
    quantity: z
      .string()
      .regex(/^\s*\d{1,7}\s*$/, "Enter a whole quantity from 1.")
      .transform((v) => Number(v.trim()))
      .refine((v) => v >= 1 && v <= 1_000_000, "Enter a whole quantity from 1 to 1,000,000."),
    unitRate: z.string().transform((v, ctx) => {
      try {
        const kobo = parseNairaToKobo(v);
        if (kobo > 0n && kobo <= 100_000_000_000_000n) return kobo;
      } catch {
        // fall through
      }
      ctx.addIssue({ code: "custom", message: "Enter the rate in naira, above zero." });
      return z.NEVER;
    }),
    serviceType: z.enum(SERVICE_TYPES, "Choose the service type."),
    whtRate: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (v === undefined || v.trim() === "") return null;
        const bps = percentToBps(v);
        if (bps === null) {
          ctx.addIssue({ code: "custom", message: "Enter WHT as a percentage from 0 to 20." });
          return z.NEVER;
        }
        return bps;
      }),
    reason: plainReason(3, 300, "Say why the line is added, in plain text of 3 to 300 characters."),
    disbursement: ticked,
    clientNamedInvoice: ticked,
    clientLiable: ticked,
    atCost: ticked,
    onClientInstruction: ticked,
  })
  .transform((v, ctx) => {
    if (BigInt(v.quantity) * v.unitRate > 100_000_000_000_000n) {
      ctx.addIssue({ code: "custom", path: ["unitRate"], message: "That line is too large." });
      return z.NEVER;
    }
    const all = v.clientNamedInvoice && v.clientLiable && v.atCost && v.onClientInstruction;
    if (v.disbursement && !all) {
      ctx.addIssue({
        code: "custom",
        path: ["disbursement"],
        message:
          "A disbursement needs all 4 conditions. Otherwise leave it unticked: VAT then applies to the whole line.",
      });
      return z.NEVER;
    }
    return v;
  });

function manualRecord(data: z.output<typeof addManualLineSchema>): ManualLineRecord {
  const serviceType: ServiceType = data.disbursement ? "reimbursed_cost" : data.serviceType;
  return {
    description: data.description,
    quantity: data.quantity,
    unitRateKobo: data.unitRate,
    serviceType,
    whtRateBps: data.disbursement ? 0 : (data.whtRate ?? defaultWht(serviceType)),
    reason: data.reason,
    disbursement: data.disbursement,
  };
}

function defaultWht(serviceType: ServiceType): number {
  return DEFAULT_WHT_BPS[serviceType];
}

/** The draft as it is now (refused when it is stale) and with `manual` instead. */
async function manualPlan(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
  change: (manual: ManualLineRecord[]) => ManualLineRecord[],
  sha?: string,
) {
  const head = await draftHead(ctx, invoiceId, sha);
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  const extras = await draftExtras(ctx, head.id);
  if (extras.deposit) {
    throw new MutationError(
      "invalid",
      "A deposit invoice has its deposit line only. Discard it and draft it again to change it.",
    );
  }
  const current = await repriceDraft(ctx, head, today, extras);
  if (current.inputsSha256 !== head.inputsSha256) {
    throw new MutationError(
      "invalid",
      "Something changed since this draft was made. Refresh it first, then change its lines.",
    );
  }
  const next = await repriceDraft(ctx, head, today, {
    ...extras,
    manual: change(extras.manual),
  });
  return { head, current, next };
}

export async function previewAddManualLine(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof addManualLineSchema>,
): Promise<CapabilityPreview> {
  const record = manualRecord(data);
  const { current, next } = await manualPlan(
    ctx,
    data.invoiceId,
    (m) => [...m, record],
    data.expectedSha,
  );
  const line = next.draft.lines[next.draft.lines.length - 1];
  return {
    summary: `Adds "${record.description}", ${record.quantity} × ${money(record.unitRateKobo)} = ${money(line?.amountKobo ?? 0n)}${record.disbursement ? ", a disbursement with no VAT and no WHT" : ""}: the total becomes ${money(next.draft.totals.totalKobo)}.`,
    changes: totalsChanges(
      {
        subtotalKobo: current.draft.totals.subtotalKobo,
        vatKobo: current.draft.totals.vatKobo,
        totalKobo: current.draft.totals.totalKobo,
        lines: current.draft.lines.length,
      },
      next.draft,
    ),
  };
}

/** "Add a line" on a draft: a one-off charge, a reimbursable or a disbursement, with a reason. */
export const addManualLineSpec: MutationSpec<typeof addManualLineSchema, { invoiceId: string }> = {
  area: "invoices",
  schema: addManualLineSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => {
    const record = manualRecord(ctx.data);
    const { head, next } = await manualPlan(
      ctx,
      ctx.data.invoiceId,
      (m) => {
        if (m.length >= 50) {
          throw new MutationError("invalid", "A draft has at most 50 manual lines.");
        }
        return [...m, record];
      },
      ctx.data.expectedSha,
    );
    return writeRefresh(ctx, head, next, "manual_line_added");
  },
};

export const removeManualLineSchema = z.object({
  invoiceId: uuid,
  expectedSha: requiredSha,
  /** The manual line's place among the draft's manual lines, from 1. */
  manualIndex: z.coerce.number().int().min(1).max(50),
});

function withoutLine(manual: ManualLineRecord[], index: number): ManualLineRecord[] {
  if (index > manual.length) {
    throw new MutationError("invalid", "That line wasn't found. Reload the page.");
  }
  return manual.filter((_, i) => i !== index - 1);
}

export async function previewRemoveManualLine(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof removeManualLineSchema>,
): Promise<CapabilityPreview> {
  let removed: ManualLineRecord | undefined;
  const { current, next } = await manualPlan(
    ctx,
    data.invoiceId,
    (m) => {
      removed = m[data.manualIndex - 1];
      return withoutLine(m, data.manualIndex);
    },
    data.expectedSha,
  );
  return {
    summary: `Removes "${removed?.description ?? "the line"}": the total becomes ${money(next.draft.totals.totalKobo)}.`,
    changes: totalsChanges(
      {
        subtotalKobo: current.draft.totals.subtotalKobo,
        vatKobo: current.draft.totals.vatKobo,
        totalKobo: current.draft.totals.totalKobo,
        lines: current.draft.lines.length,
      },
      next.draft,
    ),
  };
}

/** Removes a manual line from a draft. */
export const removeManualLineSpec: MutationSpec<
  typeof removeManualLineSchema,
  { invoiceId: string }
> = {
  area: "invoices",
  schema: removeManualLineSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => {
    const { head, next } = await manualPlan(
      ctx,
      ctx.data.invoiceId,
      (m) => withoutLine(m, ctx.data.manualIndex),
      ctx.data.expectedSha,
    );
    return writeRefresh(ctx, head, next, "manual_line_removed");
  },
};

// ---------------------------------------------------------------------------
// Discard
// ---------------------------------------------------------------------------

export const discardDraftSchema = z.object({
  invoiceId: uuid,
  expectedSha: requiredSha,
  reason: plainReason(3, 500, "Say why, in plain text of 3 to 500 characters."),
});

export async function previewDiscardDraft(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof discardDraftSchema>,
): Promise<CapabilityPreview> {
  const head = await draftHead(ctx, data.invoiceId, data.expectedSha);
  return {
    summary: `Discards this draft of ${money(head.totalKobo)}. It has no number, so none is used; its work goes back to Ready to bill.`,
    changes: [{ label: "Draft", before: money(head.totalKobo), after: "Discarded" }],
  };
}

/** "Discard" a draft, with a reason. */
export const discardDraftSpec: MutationSpec<typeof discardDraftSchema, { invoiceId: string }> = {
  area: "invoices",
  schema: discardDraftSchema,
  roles: INVOICE_DRAFTERS,
  run: async (ctx) => {
    await draftHead(ctx, ctx.data.invoiceId, ctx.data.expectedSha);
    const { error } = await ctx.supabase.rpc("discard_invoice_draft", {
      p_organisation_id: ctx.organisationId,
      p_invoice_id: ctx.data.invoiceId,
      p_reason: ctx.data.reason,
      // Checked again under the row lock (MLIN9), so a draft refreshed meanwhile isn't discarded.
      p_expected_sha: ctx.data.expectedSha,
    });
    if (error) fromInvoiceDbError(error);
    return { invoiceId: ctx.data.invoiceId };
  },
};

// ---------------------------------------------------------------------------
// Post
// ---------------------------------------------------------------------------

export const postInvoiceSchema = z.object({
  invoiceId: uuid,
  expectedSha: requiredSha,
  issueDate: isoDate("Choose the issue date."),
});

export interface PostPlan {
  head: InvoiceHead;
  priced: PricedDraft;
  number: string;
  issueDate: string;
  today: string;
}

/** Re-gathers and re-prices the draft for the issue date; refuses what posting would refuse. */
export async function planPost(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof postInvoiceSchema>,
): Promise<PostPlan> {
  const head = await draftHead(ctx, data.invoiceId, data.expectedSha);
  const today = await organisationToday(ctx.supabase, ctx.organisationId);
  if (data.issueDate > today || data.issueDate < addDays(today, -7)) {
    throw new MutationError("invalid", "The issue date is today or up to 7 days back.");
  }
  if (data.issueDate < head.periodTo) {
    throw new MutationError(
      "invalid",
      `The issue date can't be before the period ends (${formatDate(head.periodTo)}).`,
    );
  }
  const priced = await repriceDraft(ctx, head, data.issueDate, await draftExtras(ctx, head.id));
  const latest = priced.inputs.posting.latestIssueDate;
  if (latest !== null && data.issueDate < latest) {
    throw new MutationError(
      "invalid",
      `The issue date can't be before the latest posted invoice's (${formatDate(latest)}).`,
    );
  }
  const blocking = priced.draft.warnings.filter((w) => w.blocksPosting);
  if (blocking.length > 0) {
    throw new MutationError("invalid", blocking.map((w) => w.message).join(" "));
  }
  if (priced.inputsSha256 !== head.inputsSha256) {
    throw new MutationError("invalid", STALE_MESSAGE);
  }
  return {
    head,
    priced,
    number: formatInvoiceNumber(priced.inputs.posting.nextNumber),
    issueDate: data.issueDate,
    today,
  };
}

export async function previewPostInvoice(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof postInvoiceSchema>,
): Promise<CapabilityPreview> {
  const plan = await planPost(ctx, data);
  const d = plan.priced.draft;
  const when = plan.issueDate === plan.today ? "today" : `on ${formatDate(plan.issueDate)}`;
  return {
    summary: `${plan.number} will be issued ${when}, due ${formatDate(d.dueDate)}, ${money(d.totals.totalKobo)}. Once posted it never changes: corrections are credit notes.`,
    changes: [
      { label: "Number", after: plan.number },
      { label: "Issue date", after: formatDate(plan.issueDate) },
      { label: "Due", after: d.termsDays === 0 ? "On receipt" : formatDate(d.dueDate) },
      { label: "Subtotal", after: money(d.totals.subtotalKobo) },
      { label: vatLabel(d), after: money(d.totals.vatKobo) },
      // AC.1 (money review L3/L4): the contract's reason a not_charged invoice prints.
      ...(d.vatTreatment === "not_charged"
        ? [
            {
              label: "VAT wording",
              after: plan.priced.inputs.vatOff
                ? (vatOffWording(plan.priced.inputs.vatOff.basis, plan.priced.inputs.vatOff.note) ??
                  "None")
                : "None: the contract records no reason",
            },
          ]
        : []),
      // AC.2: the small-business footer a not_registered invoice prints (in the draft's hash).
      ...(d.vatTreatment === "not_registered"
        ? [
            {
              label: "VAT wording",
              after:
                d.smallBusinessFooter ??
                "None: the small-business conditions aren't confirmed in Settings",
            },
          ]
        : []),
      { label: "Total", after: money(d.totals.totalKobo) },
      {
        label: "Held out",
        after: String(d.heldOut.reduce((s, g) => s + g.workUnitIds.length, 0)),
      },
    ],
  };
}

/** "Post invoice": gives the number, sets the dates and freezes it. Owner or Finance. */
export const postInvoiceSpec: MutationSpec<typeof postInvoiceSchema, PostedResult> = {
  area: "invoices",
  schema: postInvoiceSchema,
  roles: INVOICE_POSTERS,
  run: async (ctx) => writePost(ctx, await planPost(ctx, ctx.data)),
};

export interface PostedResult {
  invoiceId: string;
  number: string;
  organisationId: string;
  actorId: string;
}

/**
 * Posts the planned draft (`planPost`): the database checks everything again under its locks
 * (the number, the inputs hash, the terms, the bank account in force: FP.3). Shared by the screen
 * and Lira's post card (role parity Finance), which writes the very plan it showed and pinned.
 *
 * Call only from inside a mutate() spec run: `postInvoiceSpec.run` or the card's plan write,
 * which runs inside `postInvoiceSpec`'s mutate() (its roles, area, module and audit). It repeats
 * nothing mutate() checks. tests/unit/business/write-post-callers.test.ts allows only those two callers
 * (security review L1).
 */
export async function writePost(
  ctx: Pick<MutationContext, "organisationId" | "userId">,
  plan: PostPlan,
): Promise<PostedResult> {
  const admin = createAdminSupabase({ channel: "web" });
  const { data, error } = await admin.rpc("post_invoice", {
    p_organisation_id: ctx.organisationId,
    p_actor: ctx.userId,
    p_invoice_id: plan.head.id,
    p_issue_date: plan.issueDate,
    p_inputs_sha256: plan.priced.inputsSha256,
    // Slice 6.10 follow-up (money review L1): the terms the re-gathered draft shows; the
    // database refuses (MLIN9) when they aren't the terms it posts with.
    p_terms_days: plan.priced.draft.termsDays,
  });
  if (error) fromInvoiceDbError(error);
  const number = ((data ?? {}) as { number?: string }).number ?? plan.number;
  // The company and the poster, for the PDF made in after() (slice 6.3).
  return {
    invoiceId: plan.head.id,
    number,
    organisationId: ctx.organisationId,
    actorId: ctx.userId,
  };
}

// ---------------------------------------------------------------------------
// Previews in the registry's shape
// ---------------------------------------------------------------------------

export const createDraftsPreview: PreviewFn<typeof createDraftsSchema> = (ctx) =>
  previewCreateDrafts(ctx, ctx.data);
export const refreshDraftPreview: PreviewFn<typeof invoiceIdSchema> = (ctx) =>
  previewRefreshDraft(ctx, ctx.data);
export const addManualLinePreview: PreviewFn<typeof addManualLineSchema> = (ctx) =>
  previewAddManualLine(ctx, ctx.data);
export const removeManualLinePreview: PreviewFn<typeof removeManualLineSchema> = (ctx) =>
  previewRemoveManualLine(ctx, ctx.data);
export const discardDraftPreview: PreviewFn<typeof discardDraftSchema> = (ctx) =>
  previewDiscardDraft(ctx, ctx.data);
export const postInvoicePreview: PreviewFn<typeof postInvoiceSchema> = (ctx) =>
  previewPostInvoice(ctx, ctx.data);
