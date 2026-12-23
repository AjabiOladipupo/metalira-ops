/**
 * Invoice drafts (slice 6.2; docs/PHASE_6.md decisions 2, 8, 9 and 12, "Calculation and matching
 * design"). Pure: no database, no clock.
 *
 * A draft is one contract's billing period priced with the engine exactly as the unbilled queue
 * prices it (`priceContractPeriod`), plus its manual lines, with VAT worked out for the issue
 * date (`resolveVatTreatment`, the rate in force that day) and the client's tax settings. Its
 * canonical inputs (`draftCanonicalInputs`) are hashed by the server: the Work Units and their
 * minutes, the rate card versions in force in the period with their lines, the contract's terms,
 * the payment terms in days (slice 6.10, so the due date can't move after the preview),
 * the client's tax settings, the VAT treatment and rate, and the manual lines. Posting re-gathers
 * them and refuses a different hash (decision 8): "Something changed since this draft was made:
 * refresh it".
 */

import { formatDate, lagosToday } from "@/lib/dates";
import { canonicalJson } from "@/lib/payroll/run";
import { applyBps, type Kobo } from "@/lib/money";
import {
  DEFAULT_WHT_BPS,
  formatPercentBps,
  SERVICE_TYPE_LABELS,
  type ServiceType,
} from "@/lib/rate-cards";

import {
  deductionLine,
  deductionRefusal,
  DepositError,
  depositLine,
  type DeductionRecord,
  type DepositFacts,
} from "./deposits";
import type { BillingPeriod } from "./periods";
import { milestoneKey, milestoneLinesFor } from "./milestones";
import { costLinesFor, rebillKey } from "./rebill";
import { formatPeriod, manualLine, type PricedLine, type PricedLineUnit } from "./pricing";
import { dueDate, invoiceTotals, type InvoiceTotals } from "./totals";
import {
  groupHeldOut,
  lineDates,
  priceContractPeriod,
  type HeldOutGroup,
  type UnbilledInputs,
  type UnbilledUnit,
} from "./unbilled";
import {
  smallBusinessChecks,
  smallBusinessFooterFor,
  type SmallBusinessCheckCode,
  type SmallBusinessDeclaration,
} from "./small-business";
import {
  isVatRegisteredOn,
  resolveVatTreatment,
  vatOffWording,
  type InvoiceVatTreatment,
  type VatOffBasis,
} from "./vat";

/** The kind of an invoice line, from its unit (the database's `invoice_lines.kind`). */
export type InvoiceLineKind =
  | "work"
  | "overtime"
  | "fixed"
  | "job"
  | "manual"
  | "deposit"
  | "deposit_deduction"
  | "cost"
  | "milestone";

export function lineKind(unit: PricedLineUnit): InvoiceLineKind {
  switch (unit) {
    case "overtime_hour":
      return "overtime";
    case "month":
      return "fixed";
    case "job":
      return "job";
    case "manual":
      return "manual";
    case "deposit":
      return "deposit";
    case "deposit_deduction":
      return "deposit_deduction";
    case "cost":
      return "cost";
    case "milestone":
      return "milestone";
    default:
      return "work";
  }
}

/**
 * FP.5: a deposit invoice's deposit, as stored on its draft (the invoice's deposit columns and its
 * one line).
 */
export interface DepositRecord {
  /** What "Advance Deposit for <service>" names. */
  service: string;
  /** The deposit's amount before VAT. */
  amountKobo: Kobo;
  serviceType: ServiceType;
  whtRateBps: number;
  /** How the amount was worked out, kept on the invoice: the sum and percentage, if any. */
  baseKobo: Kobo | null;
  percentBps: number | null;
  /** A deposit received by transfer before any invoice (answer 7): the bank's value date. */
  paidOn: string | null;
  statementLineId: string | null;
}

/** A manual line as stored on a draft (`invoice_lines` of kind manual). */
export interface ManualLineRecord {
  description: string;
  /** A whole number from 1. */
  quantity: number;
  unitRateKobo: Kobo;
  serviceType: ServiceType;
  whtRateBps: number;
  reason: string;
  /** A disbursement that met all 4 agency conditions: no VAT, no WHT. */
  disbursement: boolean;
}

/** What posting needs, read with the inputs (public.invoice_draft_inputs). */
export interface PostingFacts {
  hasTin: boolean;
  supplierName: string;
  billingContacts: number;
  opsContacts: number;
  termsDays: number;
  /** Whether the company has an account in force on the issue date. */
  bankKnown: boolean;
  /** That account, masked, for owner, admin and finance; null otherwise or when none. */
  bankName: string | null;
  bankLast4: string | null;
  /**
   * FP.3 (money review L2): the id of the account the invoice would print, so it is part of the
   * draft's hash and a draft can't post a different account than it showed. Left out only by
   * callers that don't read it (fixtures); the server always sets it (null: none).
   */
  bankAccountId?: string | null;
  /**
   * FP.3 (money review M3): when another account has replaced the issue day's account since,
   * when that one took effect (ISO). Posting is refused (MLINO); the issue date must move.
   */
  bankReplacedOn?: string | null;
  /** The latest posted invoice's issue date; null before the first. */
  latestIssueDate: string | null;
  /** The number the next posting gets. */
  nextNumber: number;
}

/** The inputs of one contract and period, as on the issue date. */
export interface DraftInputs extends UnbilledInputs {
  /** The VAT version in force on the issue date: its rate is `vat.rateBps`; false before any. */
  vatRateFound: boolean;
  /** The contract's exemption reference (exempt and zero-rated). */
  vatReference: string | null;
  /**
   * AC.1 (security review M1(c), money review L3/L4): why the contract charges no VAT, as the
   * invoice will print it. In the hash for a not_charged draft, so a change after review makes
   * the draft stale. Left out by callers that don't read it (fixtures keep their hashes).
   */
  vatOff?: { basis: VatOffBasis; note: string | null } | null;
  /**
   * AC.2: the company's latest small-business declaration (null: none) and what it invoiced in
   * the 12 months to the issue date (null: couldn't be read). A not_registered draft's footer
   * follows the declaration and is in the hash, so a change after review makes the draft stale.
   * Left out by callers that don't read it (fixtures keep their hashes).
   */
  smallBusiness?: {
    declaration: SmallBusinessDeclaration | null;
    invoicedLast12MonthsKobo: Kobo | null;
  };
  posting: PostingFacts;
  /**
   * FP.5: the contract's posted deposit invoices, with what is left of each for this draft
   * (private.deposit_facts). Read only for a draft that deducts a deposit.
   */
  deposits?: DepositFacts[];
}

export type DraftWarningCode =
  | SmallBusinessCheckCode
  | "vat_not_charged"
  | "vat_registered_no_date"
  | "no_vat_rate"
  | "no_tin"
  | "no_billing_contact"
  | "ops_contact_only"
  | "no_bank_account"
  | "bank_account_replaced"
  | "held_out"
  | "milestone_wht_unusual";

export interface DraftWarning {
  code: DraftWarningCode;
  /** True when posting is refused until it is fixed. */
  blocksPosting: boolean;
  message: string;
}

export type DraftLine = PricedLine & {
  kind: InvoiceLineKind;
  position: number;
  workUnitCount: number;
  firstDate: string | null;
  lastDate: string | null;
};

export interface ComputedDraft {
  contractId: string;
  clientId: string;
  period: BillingPeriod;
  periodLabel: string;
  issueDate: string;
  vatTreatment: InvoiceVatTreatment;
  vatRateBps: number;
  /**
   * AC.2: "VAT Exempt – Small Business (NTA 2025)" when the invoice would print it (not
   * registered, latest declaration meets all three conditions), else null.
   */
  smallBusinessFooter: string | null;
  lines: DraftLine[];
  totals: InvoiceTotals;
  /** Units not on any line (no rate, outside the contract, over 24 hours), grouped. */
  heldOut: HeldOutGroup[];
  /** Units billed for their normal time only: no overtime rate. */
  overtimeNotBilled: HeldOutGroup[];
  rateGaps: BillingPeriod[];
  warnings: DraftWarning[];
  termsDays: number;
  dueDate: string;
  /** What the server hashes (`canonicalJson`) into the draft's inputs_sha256. */
  canonical: unknown;
  /** FP.5: a deposit invoice's deposit; null for a regular invoice. */
  deposit: DepositRecord | null;
  /** FP.5: the deposits a final invoice deducts, in line order. */
  deductions: DeductionRecord[];
}

export class DraftError extends Error {
  override name = "DraftError";
}

/** A manual line rebuilt with the engine (`manualLine`), so its WHT rounds as every line does. */
export function manualPricedLine(record: ManualLineRecord): PricedLine {
  return manualLine({
    description: record.description,
    quantity: record.quantity,
    unitRateKobo: record.unitRateKobo,
    serviceType: record.serviceType,
    whtRateBps: record.disbursement ? 0 : record.whtRateBps,
    reason: record.reason,
    disbursement: record.disbursement
      ? { clientNamedInvoice: true, clientLiable: true, atCost: true, onClientInstruction: true }
      : null,
  });
}

/** A manual line's WHT, rounded once (the same rule as every line). */
export function manualLineWht(record: ManualLineRecord): Kobo {
  return applyBps(
    BigInt(record.quantity) * record.unitRateKobo,
    record.disbursement ? 0 : record.whtRateBps,
  );
}

/** The WHT rate a manual line starts with for its service type (the accountant's defaults). */
export function defaultManualWht(serviceType: ServiceType): number {
  return DEFAULT_WHT_BPS[serviceType];
}

function overlaps(from: string, to: string | null, period: BillingPeriod): boolean {
  return from <= period.to && (to === null || to >= period.from);
}

/**
 * The draft's canonical inputs: everything its figures follow from, in a fixed order, with
 * amounts as text. Rate card versions are clamped to the period, so scheduling a later version
 * (which closes the current one after the period) doesn't make the draft stale.
 */
export function draftCanonicalInputs(
  inputs: DraftInputs,
  contractId: string,
  period: BillingPeriod,
  vat: { treatment: InvoiceVatTreatment; rateBps: number },
  manual: readonly ManualLineRecord[],
  extra: {
    deposit?: DepositRecord | null;
    deductions?: readonly DeductionRecord[];
    /** Slice 7.4: the draft's rebilled cost lines. */
    costLines?: readonly PricedLine[];
    /** Slice 8.5: the draft's project milestone lines. */
    milestoneLines?: readonly PricedLine[];
  } = {},
): unknown {
  const contract = inputs.contracts.find((c) => c.id === contractId);
  if (!contract) throw new DraftError("The contract isn't in the inputs");
  const deposit = extra.deposit ?? null;
  const deductions = extra.deductions ?? [];
  const costs = (extra.costLines ?? []).flatMap((l) => l.sources.filter((s) => s.kind === "cost"));
  const milestones = (extra.milestoneLines ?? []).flatMap((l) =>
    l.sources.filter((s) => s.kind === "milestone"),
  );
  // FP.5: a deposit invoice bills no work, so the day's Work Units and rate cards never make it
  // stale.
  const units = (deposit ? [] : inputs.units)
    .filter(
      (u) => u.contractId === contractId && u.workDate >= period.from && u.workDate <= period.to,
    )
    .map((u: UnbilledUnit) => ({
      id: u.id,
      siteId: u.siteId,
      workDate: u.workDate,
      kind: u.kind,
      unit: u.unit,
      role: u.role,
      band: u.band,
      minutes: u.quantityMinutes,
      otMinutes: u.otMinutes,
      quantity: u.quantity,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const cards = (deposit ? [] : inputs.rateCards)
    .filter((c) => c.contractId === contractId && overlaps(c.effectiveFrom, c.effectiveTo, period))
    .map((c) => ({
      id: c.id,
      from: c.effectiveFrom > period.from ? c.effectiveFrom : period.from,
      to: c.effectiveTo !== null && c.effectiveTo < period.to ? c.effectiveTo : period.to,
      lines: c.lines
        .map((l) => ({
          id: l.id,
          role: l.role,
          band: l.band,
          unit: l.unit,
          rateKobo: l.rateKobo.toString(),
          otRateKobo: l.otRateKobo === null ? null : l.otRateKobo.toString(),
          serviceType: l.serviceType,
          whtRateBps: l.whtRateBps,
        }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return {
    // v2 (slice 6.10): the payment terms are in the inputs, so a terms change after the draft
    // makes it stale instead of moving the due date the person checked.
    v: 2,
    termsDays: inputs.posting.termsDays,
    contract: {
      id: contract.id,
      type: contract.type,
      goLiveDate: contract.goLiveDate,
      endDate: contract.endDate,
      vatApplies: contract.vatApplies,
      vatTreatment: contract.vatTreatment,
      vatReference: inputs.vatReference,
      billedRanges: (deposit ? [] : contract.billedRanges)
        .filter((r) => r.from <= period.to && r.to >= period.from)
        .map((r) => ({ from: r.from, to: r.to }))
        .sort((a, b) => (a.from < b.from ? -1 : 1)),
    },
    client: {
      deductsWht: contract.clientTax.deductsWht,
      withholdsVat: contract.clientTax.withholdsVat,
    },
    period: { from: period.from, to: period.to },
    vat: { treatment: vat.treatment, rateBps: vat.rateBps },
    units,
    rateCards: cards,
    manual: manual.map((m) => ({
      description: m.description,
      quantity: m.quantity,
      unitRateKobo: m.unitRateKobo.toString(),
      serviceType: m.serviceType,
      whtRateBps: m.disbursement ? 0 : m.whtRateBps,
      reason: m.reason,
      disbursement: m.disbursement,
    })),
    // AC.1: the reason a not_charged invoice prints. Only when there is one, so every other
    // draft keeps its hash.
    ...(vat.treatment === "not_charged" && inputs.vatOff
      ? { vatOff: { basis: inputs.vatOff.basis, note: inputs.vatOff.note } }
      : {}),
    // AC.2: the small-business footer a not_registered invoice prints. Only when read, so every
    // other draft and the fixtures keep their hashes.
    ...(vat.treatment === "not_registered" && inputs.smallBusiness !== undefined
      ? {
          smallBusinessFooter:
            smallBusinessFooterFor(vat.treatment, inputs.smallBusiness.declaration) ?? "",
        }
      : {}),
    // FP.3 (money review L2): the account the invoice prints. Only when read, so fixtures that
    // don't carry it keep their hashes.
    ...(inputs.posting.bankAccountId !== undefined
      ? { bank: { accountId: inputs.posting.bankAccountId } }
      : {}),
    // FP.5: a deposit invoice's deposit, and the deposits a final invoice deducts with what was
    // left of each when it was priced. Only when there are any, so every other draft keeps its
    // hash.
    ...(deposit
      ? {
          deposit: {
            service: deposit.service,
            amountKobo: deposit.amountKobo.toString(),
            serviceType: deposit.serviceType,
            whtRateBps: deposit.whtRateBps,
            baseKobo: deposit.baseKobo === null ? null : deposit.baseKobo.toString(),
            percentBps: deposit.percentBps,
            paidOn: deposit.paidOn,
            statementLineId: deposit.statementLineId,
          },
        }
      : {}),
    // Slice 7.4: the rebilled costs and the markup they were priced at. Only when there are any,
    // so every other draft keeps its hash.
    ...(costs.length > 0
      ? {
          costs: costs.map((c) => ({
            key: rebillKey(c),
            costKobo: c.costKobo.toString(),
            markupBps: c.markupBps,
            siteId: c.siteId,
            itemDate: c.itemDate,
            line: (extra.costLines ?? []).find((l) => l.sources.includes(c))?.description ?? null,
          })),
        }
      : {}),
    // Slice 8.5: the milestones billed. Only when there are any, so every other draft keeps its
    // hash.
    ...(milestones.length > 0
      ? {
          milestones: milestones.map((m) => ({
            key: milestoneKey({ reviewId: m.phaseReviewId }),
            amountKobo: m.amountKobo.toString(),
            siteId: m.siteId,
            approvedOn: m.approvedOn,
            line:
              (extra.milestoneLines ?? []).find((l) => l.sources.includes(m))?.description ?? null,
          })),
        }
      : {}),
    ...(deductions.length > 0
      ? {
          deductions: deductions.map((d) => {
            const facts = inputs.deposits?.find((f) => f.invoiceId === d.depositInvoiceId);
            return {
              depositInvoiceId: d.depositInvoiceId,
              amountKobo: d.amountKobo.toString(),
              availableKobo: facts ? facts.availableKobo.toString() : null,
              vatLeftKobo: facts ? facts.vatLeftKobo.toString() : null,
              whtLeftKobo: facts ? facts.whtLeftKobo.toString() : null,
              // Review M2: what of it is paid and left, so a payment recorded or reversed
              // since makes the draft stale.
              deductibleKobo: facts ? facts.deductibleKobo.toString() : null,
              vatRateBps: facts ? facts.vatRateBps : null,
              whtRateBps: facts ? facts.whtRateBps : null,
            };
          }),
        }
      : {}),
  };
}

/** The canonical inputs as one string (key order never matters), for the server's SHA-256. */
export function draftCanonicalText(canonical: unknown): string {
  return canonicalJson(canonical);
}

/**
 * Prices one contract's period as a draft issued on `issueDate`: the queue's lines for that
 * period, then the manual lines, numbered from 1; VAT for the issue date; totals; the units held
 * out; warnings; and the canonical inputs to hash.
 */
export function computeDraft(
  inputs: DraftInputs,
  args: {
    contractId: string;
    period: BillingPeriod;
    issueDate: string;
    manualLines?: readonly ManualLineRecord[];
    /** FP.5: a deposit invoice (no work, no manual lines: its one deposit line). */
    deposit?: DepositRecord | null;
    /** FP.5: deposits a final invoice deducts (needs `inputs.deposits`). */
    deductions?: readonly DeductionRecord[];
  },
): ComputedDraft {
  const { contractId, period, issueDate } = args;
  const manual = args.manualLines ?? [];
  const deposit = args.deposit ?? null;
  const deductions = [...(args.deductions ?? [])];
  const contract = inputs.contracts.find((c) => c.id === contractId);
  if (!contract) throw new DraftError("The contract isn't in the inputs");
  if (deposit && (manual.length > 0 || deductions.length > 0)) {
    throw new DraftError("A deposit invoice has its deposit line only.");
  }
  const cards = inputs.rateCards.filter((c) => c.contractId === contractId);
  const siteNames = new Map(contract.sites.map((s) => [s.id, s.name]));
  const all = inputs.units.filter((u) => u.contractId === contractId);
  const unitsById = new Map(all.map((u) => [u.id, u]));
  const held: {
    workUnitId: string;
    reason: Parameters<typeof groupHeldOut>[0][number]["reason"];
  }[] = [];
  const priceable: UnbilledUnit[] = [];
  for (const unit of deposit ? [] : all) {
    if (unit.workDate < period.from || unit.workDate > period.to) continue;
    if (unit.kind !== "job" && unit.quantityMinutes + unit.otMinutes > 1440) {
      held.push({ workUnitId: unit.id, reason: "minutes_over_a_day" });
      continue;
    }
    priceable.push(unit);
    if (contract.endDate !== null && unit.workDate > contract.endDate) {
      held.push({ workUnitId: unit.id, reason: "after_contract_end" });
    }
  }
  const priced = deposit
    ? { lines: [] as PricedLine[], held: [], rateGaps: [] as BillingPeriod[] }
    : priceContractPeriod(contract, cards, priceable, period, (id) => siteNames.get(id) ?? "Site");
  held.push(...priced.held);
  // Slice 7.4: rebillable costs and materials issued waiting on this contract in the period, at
  // the markup in force on the issue date. A deposit invoice bills none.
  const costLines = deposit
    ? []
    : costLinesFor(
        inputs.rebill?.costs ?? [],
        inputs.rebill?.terms ?? [],
        contractId,
        period,
        issueDate,
      );
  // Slice 8.5: approved phase reviews' milestones waiting on this contract in the period. A
  // deposit invoice bills none.
  const milestoneLines = deposit
    ? []
    : milestoneLinesFor(inputs.milestones ?? [], contractId, period);

  // FP.5 (money review L2): a deposit received by transfer is taxed on its date of payment (its
  // tax point; the caller reads the rate in force that day). Confirm with the accountant.
  const treatment = resolveVatTreatment({
    registration: inputs.vat,
    issueDate: deposit?.paidOn ?? issueDate,
    contractTreatment: contract.vatTreatment,
    contractVatApplies: contract.vatApplies,
  });
  const vat = { treatment, rateBps: inputs.vat.rateBps };
  const vatRateBps = treatment === "standard" ? vat.rateBps : 0;
  const deductionLines = deductions.map((d) => {
    const facts = inputs.deposits?.find((f) => f.invoiceId === d.depositInvoiceId);
    if (!facts) throw new DepositError("That deposit isn't on this contract any more.");
    // The stored rate (the version in force, whatever the treatment), as the database compares.
    const refusal = deductionRefusal(facts, {
      contractId,
      vatTreatment: treatment,
      vatRateBps: vat.rateBps,
      clientDeductsWht: contract.clientTax.deductsWht,
      clientWithholdsVat: contract.clientTax.withholdsVat,
    });
    if (refusal) throw new DepositError(refusal);
    return deductionLine(facts, d.amountKobo);
  });
  if (new Set(deductions.map((d) => d.depositInvoiceId)).size !== deductions.length) {
    throw new DepositError("Deduct each deposit once on an invoice.");
  }
  const lines: PricedLine[] = deposit
    ? [
        depositLine({
          service: deposit.service,
          amountKobo: deposit.amountKobo,
          serviceType: deposit.serviceType,
          whtRateBps: deposit.whtRateBps,
        }),
      ]
    : [
        ...priced.lines,
        ...costLines,
        ...milestoneLines,
        ...manual.map(manualPricedLine),
        ...deductionLines,
      ];
  let totals: InvoiceTotals;
  try {
    totals = invoiceTotals(lines, vat, contract.clientTax);
  } catch (error) {
    if (deductionLines.length > 0 && error instanceof RangeError) {
      throw new DepositError(
        "The deposits deducted are more than this invoice: deduct less of the deposit.",
      );
    }
    throw error;
  }
  const heldOut = groupHeldOut(held, unitsById, [
    "no_rate_line",
    "after_contract_end",
    "before_go_live",
    "overtime_only_no_rate",
    "minutes_over_a_day",
    "no_minutes",
  ]);
  const overtimeNotBilled = groupHeldOut(held, unitsById, ["no_ot_rate"]);

  const p = inputs.posting;
  const warnings: DraftWarning[] = [];
  if (treatment === "not_charged") {
    const wording = inputs.vatOff ? vatOffWording(inputs.vatOff.basis, inputs.vatOff.note) : null;
    warnings.push({
      code: "vat_not_charged",
      blocksPosting: false,
      message: wording
        ? `VAT not charged: the invoice prints "${wording}", the contract's reason. Check it with your accountant.`
        : "VAT not charged: this contract is set not to charge VAT, but your company is VAT registered and these services are standard-rated. Check the contract's VAT with your accountant.",
    });
  }
  // AC.2: checks, never blockers (owner, 3 Dec 2026: "not VAT registered counts as ready").
  if (treatment === "not_registered" && inputs.smallBusiness !== undefined) {
    for (const c of smallBusinessChecks({
      registered: false,
      declaration: inputs.smallBusiness.declaration,
      invoicedLast12MonthsKobo: inputs.smallBusiness.invoicedLast12MonthsKobo,
    })) {
      warnings.push({ code: c.code, blocksPosting: false, message: c.message });
    }
  }
  if (inputs.vat.registered && inputs.vat.registeredFrom === null) {
    warnings.push({
      code: "vat_registered_no_date",
      blocksPosting: false,
      message:
        "Your company is VAT registered with no registration date. Add the date in Settings > Company details so invoices before it carry no VAT.",
    });
  }
  if (treatment === "standard" && !inputs.vatRateFound) {
    warnings.push({
      code: "no_vat_rate",
      blocksPosting: true,
      message: "No VAT rate is in force on the issue date. Check Settings > Invoice settings.",
    });
  }
  if (!p.hasTin) {
    warnings.push({
      code: "no_tin",
      blocksPosting: true,
      message:
        "Your company has no TIN. Every invoice must print it: add it in Settings > Company details before posting.",
    });
  }
  if (p.billingContacts === 0 && p.opsContacts === 0) {
    warnings.push({
      code: "no_billing_contact",
      blocksPosting: true,
      message: "This client has no billing contact. Add one on the client's page before posting.",
    });
  } else if (p.billingContacts === 0) {
    warnings.push({
      code: "ops_contact_only",
      blocksPosting: false,
      message: "This client has no billing contact, so the invoice goes to its operations contact.",
    });
  }
  if (!p.bankKnown) {
    warnings.push({
      code: "no_bank_account",
      blocksPosting: true,
      message:
        "Your company has no bank account in force on the issue date. Add it in Settings before posting.",
    });
  } else if (p.bankReplacedOn) {
    const on = formatDate(lagosToday(new Date(p.bankReplacedOn)));
    warnings.push({
      code: "bank_account_replaced",
      blocksPosting: true,
      message: `Your company bank account changed on ${on}, after this issue date. Use today's date, or ${on} or later, so the invoice shows the account in use.`,
    });
  }
  // Slice 8.7 (review L2): a milestone line whose WHT rate isn't its service type's usual one is
  // a check, never a blocker (an owner, a super admin or Finance chose it on the project page).
  for (const [i, l] of lines.entries()) {
    if (l.unit !== "milestone") continue;
    const usual = DEFAULT_WHT_BPS[l.serviceType];
    if (l.whtRateBps === usual) continue;
    warnings.push({
      code: "milestone_wht_unusual",
      blocksPosting: false,
      message: `Line ${i + 1} is a milestone with WHT at ${formatPercentBps(l.whtRateBps)}, not the usual ${formatPercentBps(usual)} for ${SERVICE_TYPE_LABELS[l.serviceType].toLowerCase()}. Check the tax with your accountant before posting.`,
    });
  }
  const heldCount = heldOut.reduce((s, g) => s + g.workUnitIds.length, 0);
  if (heldCount > 0) {
    warnings.push({
      code: "held_out",
      blocksPosting: false,
      message: `${heldCount} ${heldCount === 1 ? "approved day is" : "approved days are"} held out and not on this invoice.`,
    });
  }

  return {
    contractId,
    clientId: contract.clientId,
    period,
    periodLabel: formatPeriod(period),
    issueDate,
    vatTreatment: treatment,
    vatRateBps,
    smallBusinessFooter: smallBusinessFooterFor(
      treatment,
      inputs.smallBusiness?.declaration ?? null,
    ),
    lines: lines.map((l, i) => ({
      ...l,
      kind: lineKind(l.unit),
      position: i + 1,
      ...lineDates(l, unitsById),
    })),
    totals,
    heldOut,
    overtimeNotBilled,
    rateGaps: priced.rateGaps,
    warnings,
    termsDays: p.termsDays,
    dueDate: dueDate(issueDate, p.termsDays),
    canonical: draftCanonicalInputs(inputs, contractId, period, vat, manual, {
      deposit,
      deductions,
      costLines,
      milestoneLines,
    }),
    deposit,
    deductions,
  };
}

/** Whether the company is VAT registered on the issue date (for the draft's VAT line label). */
export function registeredOn(inputs: DraftInputs, issueDate: string): boolean {
  return isVatRegisteredOn(inputs.vat, issueDate);
}

/**
 * The jsonb `create_invoice_drafts` and `refresh_invoice_draft` take: the header, the lines with
 * their sources, and the totals, with kobo as strings of digits.
 */
export function draftPayload(
  draft: ComputedDraft,
  inputs: DraftInputs,
  inputsSha256: string,
  billedEarlyReason: string | null,
) {
  const contract = inputs.contracts.find((c) => c.id === draft.contractId);
  if (!contract) throw new DraftError("The contract isn't in the inputs");
  return {
    contract_id: draft.contractId,
    period_from: draft.period.from,
    period_to: draft.period.to,
    priced_on: draft.issueDate,
    billed_early_reason: billedEarlyReason,
    vat_treatment: draft.vatTreatment,
    vat_rate_bps: String(inputs.vat.rateBps),
    client_deducts_wht: contract.clientTax.deductsWht,
    client_withholds_vat: String(contract.clientTax.withholdsVat),
    inputs_sha256: inputsSha256,
    // FP.5: a deposit invoice's header (the database checks it against its line).
    kind: draft.deposit ? "deposit" : "regular",
    ...(draft.deposit
      ? {
          deposit_service: draft.deposit.service,
          deposit_base_kobo:
            draft.deposit.baseKobo === null ? null : draft.deposit.baseKobo.toString(),
          deposit_percent_bps:
            draft.deposit.percentBps === null ? null : String(draft.deposit.percentBps),
          deposit_paid_on: draft.deposit.paidOn,
          deposit_statement_line_id: draft.deposit.statementLineId,
        }
      : {}),
    lines: draft.lines.map((l) => {
      const manual = l.sources.find((s) => s.kind === "manual");
      const deduction = l.sources.find((s) => s.kind === "deposit_deduction");
      return {
        position: l.position,
        kind: l.kind,
        description: l.description,
        source_summary: l.sourceSummary,
        rate_line_id: l.rateLineId,
        rate_card_id: l.rateCardId,
        unit: l.unit,
        quantity: l.quantity,
        manual_quantity: l.kind === "manual" ? l.quantity.replace(/,/g, "") : null,
        unit_rate_kobo: l.unitRateKobo.toString(),
        amount_kobo: l.amountKobo.toString(),
        vatable: l.vatable,
        service_type: l.serviceType,
        wht_rate_bps: String(l.whtRateBps),
        expected_wht_kobo: l.expectedWhtKobo.toString(),
        manual_reason: manual && manual.kind === "manual" ? manual.reason : null,
        disbursement: manual && manual.kind === "manual" ? manual.disbursement === true : false,
        // FP.5: the deposit a deduction line takes from, and its VAT share (zero or negative).
        ...(deduction && deduction.kind === "deposit_deduction"
          ? {
              deposit_invoice_id: deduction.depositInvoiceId,
              deduction_vat_kobo: deduction.vatKobo.toString(),
            }
          : {}),
        sources: l.sources.flatMap((s): Record<string, string>[] => {
          if (s.kind === "work_unit") {
            return [
              {
                kind: "work_unit",
                work_unit_id: s.workUnitId,
                minutes: String(s.minutes),
                ot_minutes: String(s.otMinutes),
              },
            ];
          }
          if (s.kind === "fixed_period") return [{ kind: "fixed_period", from: s.from, to: s.to }];
          // Slice 7.4: the cost and the markup it was priced at (the database checks both).
          if (s.kind === "cost") {
            return [
              {
                kind: s.sourceKind,
                ...(s.costEntryId ? { cost_entry_id: s.costEntryId } : {}),
                ...(s.stockMovementId ? { stock_movement_id: s.stockMovementId } : {}),
                ...(s.costMonth ? { cost_month: s.costMonth } : {}),
                cost_kobo: s.costKobo.toString(),
                markup_bps: String(s.markupBps),
              },
            ];
          }
          // Slice 8.5: the approved phase review whose milestone the line bills.
          if (s.kind === "milestone") {
            return [{ kind: "project_milestone", phase_review_id: s.phaseReviewId }];
          }
          return [];
        }),
      };
    }),
    totals: {
      subtotal_kobo: draft.totals.subtotalKobo.toString(),
      vatable_kobo: draft.totals.vatableKobo.toString(),
      vat_kobo: draft.totals.vatKobo.toString(),
      total_kobo: draft.totals.totalKobo.toString(),
      expected_wht_kobo: draft.totals.expectedWhtKobo.toString(),
      expected_vat_withheld_kobo: draft.totals.expectedVatWithheldKobo.toString(),
    },
  };
}
