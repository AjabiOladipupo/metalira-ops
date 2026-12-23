import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import {
  BILLING_SEQUENCE_KINDS,
  MAX_DOCUMENT_NUMBER,
  formatDocumentNumber,
  type BillingSequenceKind,
} from "@/lib/billing/numbers";
import { declarationQualifies, type SmallBusinessDeclaration } from "@/lib/billing/small-business";
import { VAT_RATE_V1, type VatRateVersion } from "@/lib/billing/vat";
import type { Kobo } from "@/lib/money";
import type { Database } from "@/types/db";

import { loadInvoicedLast12Months, loadLatestDeclaration } from "./small-business-data";

/**
 * Reads for Settings > Invoice settings (slice 6.0), under RLS as the signed-in member (owner, admin and
 * finance read vat_rates, billing_sequences and billing_settings; everyone else gets no rows).
 * The "Add a version" preview calls the same SQL function as the write with `p_dry_run`, so the
 * preview and the change can't disagree.
 */

type Client = SupabaseClient<Database>;

export interface StoredVatVersion extends VatRateVersion {
  sourceLabel: string | null;
  reason: string | null;
}

export interface BillingSettingsView {
  today: string;
  registration: { registered: boolean; registeredFrom: string | null };
  tin: string | null;
  vat: {
    /** False until the company's first VAT version is saved (the starting value is shown). */
    stored: boolean;
    /** Null only when no version covers today (never, while versions leave no gap). */
    inForce: StoredVatVersion | null;
    scheduled: StoredVatVersion[];
    earlier: StoredVatVersion[];
  };
  /** The next number of each kind ("INV-0412"), and whether any has been given yet. */
  numbering: { kind: BillingSequenceKind; next: string; started: boolean }[];
  reminders: {
    enabled: boolean;
    daysBeforeDue: number;
    daysAfterDue: number[];
    repeatDays: number;
    cap: number;
  };
  accountant: { confirmedAt: string | null; note: string | null };
  /**
   * AC.2: the latest small-business declaration (null: none) and what the company invoiced in
   * the last 12 months, before VAT and net of credit notes (null: couldn't be read).
   */
  smallBusiness: {
    declaration: SmallBusinessDeclaration | null;
    invoicedLast12MonthsKobo: Kobo | null;
  };
}

const TEMPLATE: StoredVatVersion = {
  id: null,
  rateBps: VAT_RATE_V1.rateBps,
  effectiveFrom: VAT_RATE_V1.effectiveFrom,
  effectiveTo: null,
  sourceLabel: VAT_RATE_V1.sourceLabel,
  reason: null,
};

export const DEFAULT_REMINDERS: BillingSettingsView["reminders"] = {
  enabled: true,
  daysBeforeDue: 3,
  daysAfterDue: [1, 7, 14, 30],
  repeatDays: 30,
  cap: 6,
};

/** Everything Settings > Invoice settings shows. */
export async function loadBillingSettings(
  supabase: Client,
  organisationId: string,
): Promise<BillingSettingsView> {
  const [org, rates, sequences, settings] = await Promise.all([
    supabase
      .from("organisations")
      .select("timezone, vat_registered, vat_registered_from, invoice_number_start, tin")
      .eq("id", organisationId)
      .maybeSingle(),
    supabase
      .from("vat_rates")
      .select("id, rate_bps, effective_from, effective_to, source_label, reason")
      .eq("organisation_id", organisationId)
      .order("effective_from", { ascending: true }),
    supabase
      .from("billing_sequences")
      .select("kind, next_value")
      .eq("organisation_id", organisationId),
    supabase
      .from("billing_settings")
      .select(
        "accountant_confirmed_at, accountant_note, reminders_enabled, reminder_days_before_due, reminder_days_after_due, reminder_repeat_days, reminder_cap",
      )
      .eq("organisation_id", organisationId)
      .maybeSingle(),
  ]);
  for (const r of [org, rates, sequences, settings]) {
    if (r.error) throw new Error(`Could not load the billing settings (${r.error.code})`);
  }
  if (!org.data) throw new Error("Could not load the billing settings (no company)");
  const today = todayIn(org.data.timezone ?? LAGOS_TIME_ZONE);

  const versions: StoredVatVersion[] = (rates.data ?? []).map((r) => ({
    id: r.id,
    rateBps: r.rate_bps,
    effectiveFrom: r.effective_from,
    effectiveTo: r.effective_to,
    sourceLabel: r.source_label,
    reason: r.reason,
  }));
  const stored = versions.length > 0;
  // Every company's first version starts 1 Jan 2026 and versions never leave a gap, so one is
  // always in force; null only if that ever breaks, shown as "No VAT rate in force".
  const inForce = stored
    ? (versions.find(
        (v) => v.effectiveFrom <= today && (v.effectiveTo === null || v.effectiveTo >= today),
      ) ?? null)
    : TEMPLATE;

  const next = new Map((sequences.data ?? []).map((s) => [s.kind, s.next_value]));
  const numbering = BILLING_SEQUENCE_KINDS.map((kind) => {
    const value = next.get(kind);
    const start = kind === "invoice" ? org.data!.invoice_number_start : 1;
    return {
      kind,
      // Past the last number (999,999,999) there is no next one.
      next:
        Number(value ?? start) > MAX_DOCUMENT_NUMBER
          ? "Numbers used up"
          : formatDocumentNumber(kind, Number(value ?? start)),
      started: value !== undefined,
    };
  });

  const [declaration, invoicedLast12MonthsKobo] = await Promise.all([
    loadLatestDeclaration(supabase, organisationId),
    loadInvoicedLast12Months(supabase, organisationId, today),
  ]);

  const s = settings.data;
  return {
    smallBusiness: { declaration, invoicedLast12MonthsKobo },
    today,
    registration: {
      registered: org.data.vat_registered,
      registeredFrom: org.data.vat_registered_from,
    },
    tin: org.data.tin,
    vat: {
      stored,
      inForce,
      scheduled: versions.filter((v) => v.effectiveFrom > today),
      earlier: versions.filter((v) => v.effectiveTo !== null && v.effectiveTo < today).reverse(),
    },
    numbering,
    reminders: s
      ? {
          enabled: s.reminders_enabled,
          daysBeforeDue: s.reminder_days_before_due,
          daysAfterDue: s.reminder_days_after_due,
          repeatDays: s.reminder_repeat_days,
          cap: s.reminder_cap,
        }
      : DEFAULT_REMINDERS,
    accountant: {
      confirmedAt: s?.accountant_confirmed_at ?? null,
      note: s?.accountant_note ?? null,
    },
  };
}

export interface VatVersionPreview {
  rateBps: number;
  effectiveFrom: string;
  unchanged: boolean;
  dryRun: boolean;
  /** The version the new one follows (the starting value when none is saved yet). */
  before: { rateBps: number; effectiveFrom: string } | null;
  /** Scheduled versions the new one replaces. */
  replaces: { rateBps: number; effectiveFrom: string }[];
}

interface RawVatVersionResult {
  rate_bps: number;
  effective_from: string;
  dry_run: boolean;
  unchanged: boolean;
  before: { rate_bps: number; effective_from: string } | null;
  replaces: { rate_bps: number; effective_from: string }[];
}

/** Turns add_vat_rate_version's result into the preview. */
export function toVatVersionPreview(raw: unknown): VatVersionPreview {
  const r = raw as RawVatVersionResult;
  return {
    rateBps: r.rate_bps,
    effectiveFrom: r.effective_from,
    unchanged: r.unchanged,
    dryRun: r.dry_run,
    before: r.before
      ? { rateBps: r.before.rate_bps, effectiveFrom: r.before.effective_from }
      : null,
    replaces: r.replaces.map((x) => ({ rateBps: x.rate_bps, effectiveFrom: x.effective_from })),
  };
}

/** For the registry's summary read: figures and dates only. */
export async function loadBillingSettingsSummary(supabase: Client, organisationId: string) {
  const s = await loadBillingSettings(supabase, organisationId);
  return {
    vatRegistered: s.registration.registered,
    vatRegisteredFrom: s.registration.registeredFrom,
    vatInForce: s.vat.inForce
      ? { rateBps: s.vat.inForce.rateBps, effectiveFrom: s.vat.inForce.effectiveFrom }
      : null,
    vatScheduled: s.vat.scheduled.map((v) => ({
      rateBps: v.rateBps,
      effectiveFrom: v.effectiveFrom,
    })),
    nextNumbers: Object.fromEntries(s.numbering.map((n) => [n.kind, n.next])),
    remindersEnabled: s.reminders.enabled,
    accountantConfirmed: s.accountant.confirmedAt !== null,
    hasTin: s.tin !== null,
    // AC.2: whether the latest small-business declaration meets all three conditions (null:
    // none recorded), and when it was recorded.
    smallBusinessConfirmed: s.smallBusiness.declaration
      ? declarationQualifies(s.smallBusiness.declaration)
      : null,
    smallBusinessDeclaredAt: s.smallBusiness.declaration?.declaredAt ?? null,
  };
}
