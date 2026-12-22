import type { HeldOutReason, UnbilledInputs, UnbilledQueue } from "./unbilled";
import { resolveVatTreatment } from "./vat";

/**
 * Invoice readiness per client (docs/LIRA.md stage 2 decision 20): what stops each client's
 * next invoice draft, from the unbilled queue the Unbilled screen builds (`buildUnbilledQueue`)
 * and the inputs it was built from. Counts only: no amounts, no worker names, no contact details.
 *
 * - **No billing contact:** the client has no active billing contact (null when the person's
 *   role can't read contacts, so it is unknown rather than missing).
 * - **No rate:** units held out for no rate line (or overtime only with no overtime rate), and
 *   fixed-monthly periods with no monthly rate.
 * - **Outside the contract's dates:** units before go-live or after the end date.
 * - **Timesheet to correct:** units over 24 hours, or with no minutes.
 * - **Timesheet days not approved:** pending or disputed days, held out until someone decides.
 * - **VAT not charged (a check, not a blocker):** the company is VAT registered and a contract
 *   is standard-rated but set not to charge VAT, so its invoices carry none.
 */

export interface ClientReadiness {
  client: string;
  /** Invoices the Unbilled screen can draft now. */
  invoicesReady: number;
  /** True when nothing below stops a draft. */
  ready: boolean;
  noBillingContact: boolean | null;
  unitsWithoutRate: number;
  periodsWithoutRate: number;
  unitsOutsideContractDates: number;
  unitsToCorrect: number;
  timesheetDaysNotApproved: number;
  contractsNotChargingVat: number;
}

export interface InvoiceReadiness {
  upTo: string;
  clients: ClientReadiness[];
  /** Clients with at least one blocker. */
  clientsBlocked: number;
  /** Clients beyond the first `limit`. */
  more: number;
}

/** Held work whose rate card has no line for it. */
export const NO_RATE: readonly HeldOutReason[] = ["no_rate_line", "overtime_only_no_rate"];
const OUTSIDE_DATES: readonly HeldOutReason[] = ["before_go_live", "after_contract_end"];
const TO_CORRECT: readonly HeldOutReason[] = ["minutes_over_a_day", "no_minutes"];

/** At most this many clients are listed; blocked clients first. */
export const READINESS_LIMIT = 25;

function emptyRow(client: string): ClientReadiness {
  return {
    client,
    invoicesReady: 0,
    ready: true,
    noBillingContact: null,
    unitsWithoutRate: 0,
    periodsWithoutRate: 0,
    unitsOutsideContractDates: 0,
    unitsToCorrect: 0,
    timesheetDaysNotApproved: 0,
    contractsNotChargingVat: 0,
  };
}

function isBlocked(r: ClientReadiness): boolean {
  return (
    r.noBillingContact === true ||
    r.unitsWithoutRate > 0 ||
    r.periodsWithoutRate > 0 ||
    r.unitsOutsideContractDates > 0 ||
    r.unitsToCorrect > 0 ||
    r.timesheetDaysNotApproved > 0
  );
}

export function invoiceReadiness(
  inputs: Pick<UnbilledInputs, "contracts" | "pending" | "vat" | "today">,
  queue: Pick<UnbilledQueue, "upTo" | "clients">,
  /** clientId → whether it has an active billing contact; undefined when unknown. */
  hasBillingContact: ((clientId: string) => boolean | undefined) | null,
  limit = READINESS_LIMIT,
): InvoiceReadiness {
  const rows = new Map<string, ClientReadiness>();
  const row = (clientId: string, name: string) => {
    let r = rows.get(clientId);
    if (!r) {
      r = emptyRow(name);
      rows.set(clientId, r);
    }
    return r;
  };

  for (const c of queue.clients) {
    const r = row(c.clientId, c.clientName);
    r.invoicesReady = c.invoiceCount;
    for (const k of c.contracts) {
      r.periodsWithoutRate += k.rateGaps.length;
      for (const g of k.heldOut) {
        const n = g.workUnitIds.length;
        if (NO_RATE.includes(g.reason)) r.unitsWithoutRate += n;
        else if (OUTSIDE_DATES.includes(g.reason)) r.unitsOutsideContractDates += n;
        else if (TO_CORRECT.includes(g.reason)) r.unitsToCorrect += n;
      }
    }
  }

  const clientOf = new Map(inputs.contracts.map((k) => [k.id, k]));
  for (const p of inputs.pending) {
    const contract = clientOf.get(p.contractId);
    if (!contract || p.days === 0) continue;
    row(contract.clientId, contract.clientName).timesheetDaysNotApproved += p.days;
  }

  for (const contract of inputs.contracts) {
    const r = rows.get(contract.clientId);
    if (!r) continue;
    const treatment = resolveVatTreatment({
      registration: inputs.vat,
      issueDate: inputs.today,
      contractTreatment: contract.vatTreatment,
      contractVatApplies: contract.vatApplies,
    });
    if (treatment === "not_charged") r.contractsNotChargingVat += 1;
  }

  for (const [clientId, r] of rows) {
    const known = hasBillingContact ? hasBillingContact(clientId) : undefined;
    r.noBillingContact = known === undefined ? null : !known;
    r.ready = !isBlocked(r);
  }

  const list = [...rows.values()].sort(
    (a, b) => Number(a.ready) - Number(b.ready) || a.client.localeCompare(b.client, "en"),
  );
  return {
    upTo: queue.upTo,
    clients: list.slice(0, limit),
    clientsBlocked: list.filter((r) => !r.ready).length,
    more: Math.max(0, list.length - limit),
  };
}
