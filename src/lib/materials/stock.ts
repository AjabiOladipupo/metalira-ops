import { roundHalfUp, type Kobo } from "@/lib/money";
import type { Role } from "@/lib/roles";

/**
 * Slice 7.2: the materials store (docs/PHASE_7.md "What 7.2 built"). Pure maths for the stock
 * ledger, the twin of the database's `private.stock_average_value`:
 *
 * - Quantities are whole thousandths of a unit (`qtyMilli`, 3 decimals), never floats.
 * - Every movement carries its own value in kobo. What a store holds of an item is the sum of its
 *   movements: on hand = Σ qty, value = Σ value. Nothing is stored as a running column.
 * - Moving weighted average: a movement out of q takes value × q ÷ on hand, rounded half up
 *   (away from zero) once per movement. Taking everything takes the whole value, so the remainder
 *   of every earlier rounding stays in the store and the value never drifts.
 * - Beyond what is on hand (an override, or nothing on hand), the rest is valued at a fallback
 *   unit cost (kobo per whole unit): the average while something is on hand, else the last
 *   purchase's.
 */

/** Who sets up stores and items, overrides an issue below zero (owner default 5). */
export const STOCK_MANAGERS = [
  "owner",
  "super_admin",
  "ops_manager",
] as const satisfies readonly Role[];

/**
 * Who may be named a store's keeper, and so who may move stock (the database checks the keeper
 * of each store): the managers, Finance, admins and line managers.
 */
export const STOCK_MOVERS = [
  ...STOCK_MANAGERS,
  "admin",
  "finance",
  "line_manager",
] as const satisfies readonly Role[];

/** Who reads the stores: the managers, Finance and admin (keepers read their own stores). */
export const STOCK_READERS = [
  ...STOCK_MANAGERS,
  "admin",
  "finance",
] as const satisfies readonly Role[];

export const STOCK_UNITS = [
  "piece",
  "litre",
  "kg",
  "pack",
  "roll",
  "box",
  "pair",
  "metre",
  "set",
] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];

/** How a unit reads after a quantity ("2.5 L"). */
export const STOCK_UNIT_LABELS: Record<StockUnit, string> = {
  piece: "pcs",
  litre: "L",
  kg: "kg",
  pack: "packs",
  roll: "rolls",
  box: "boxes",
  pair: "pairs",
  metre: "m",
  set: "sets",
};

export const STOCK_MOVEMENT_KINDS = [
  "purchase",
  "issue",
  "return",
  "transfer_out",
  "transfer_in",
  "adjustment",
  "write_off",
] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];

/** What a person records on the form; a transfer becomes the out and in pair. */
export const STOCK_ENTRY_KINDS = [
  "purchase",
  "issue",
  "return",
  "transfer",
  "adjustment",
  "write_off",
] as const;
export type StockEntryKind = (typeof STOCK_ENTRY_KINDS)[number];

export const STOCK_MOVEMENT_LABELS: Record<StockMovementKind, string> = {
  purchase: "Purchase",
  issue: "Issue to a site",
  return: "Return from a site",
  transfer_out: "Transfer out",
  transfer_in: "Transfer in",
  adjustment: "Adjustment",
  write_off: "Write-off",
};

/** Equipment above ₦100,000 a unit goes to costs, spread over 12 months (owner default 3). */
export const EQUIPMENT_THRESHOLD_KOBO = 10_000_000n;
export const EQUIPMENT_SPREAD_MONTHS = 12;

/** The most one movement moves: 1,000,000,000 units. */
export const MAX_QTY_MILLI = 1_000_000_000_000n;
/** ₦10,000,000,000, as a cost entry. */
export const MAX_STOCK_KOBO = 1_000_000_000_000n;

const MILLI = 1000n;

/** "2.5" → 2500n thousandths. Up to 3 decimals, no sign, no grouping beyond commas. */
export function parseQuantityToMilli(input: string): bigint {
  const text = input.trim().replace(/,/g, "");
  const match = /^(\d{1,10})(?:\.(\d{1,3}))?$/.exec(text);
  if (!match) throw new RangeError("Enter a quantity like 12 or 2.5");
  const whole = BigInt(match[1]!);
  const fraction = BigInt((match[2] ?? "").padEnd(3, "0"));
  return whole * MILLI + fraction;
}

/** 2500n → "2.5"; -1000n → "-1". */
export function formatQuantity(qtyMilli: bigint): string {
  const minus = qtyMilli < 0n;
  const abs = minus ? -qtyMilli : qtyMilli;
  const whole = abs / MILLI;
  const fraction = (abs % MILLI).toString().padStart(3, "0").replace(/0+$/, "");
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${minus ? "-" : ""}${grouped}${fraction ? `.${fraction}` : ""}`;
}

/** The value of `qtyMilli` at `unitKobo` a whole unit, half up. */
export function valueAt(qtyMilli: bigint, unitKobo: Kobo): Kobo {
  return roundHalfUp(qtyMilli * unitKobo, MILLI);
}

/** Kobo per whole unit of a value over a quantity, half up (0 for no quantity). */
export function unitCost(qtyMilli: bigint, valueKobo: Kobo): Kobo {
  if (qtyMilli <= 0n) return 0n;
  return roundHalfUp(valueKobo * MILLI, qtyMilli);
}

export interface StockPosition {
  qtyMilli: bigint;
  valueKobo: Kobo;
}

/**
 * The value of `qtyMilli` (> 0) at the store's moving weighted average: the twin of
 * `private.stock_average_value`. With `onHand.qtyMilli` > 0 and the whole quantity on hand, the
 * share of the value, half up (all of it when everything goes). Beyond what is on hand, the rest
 * at `fallbackUnitKobo`.
 */
export function averageValue(
  onHand: StockPosition,
  qtyMilli: bigint,
  fallbackUnitKobo: Kobo,
): Kobo {
  if (qtyMilli <= 0n) throw new RangeError("averageValue: quantity must be positive");
  if (onHand.qtyMilli > 0n) {
    if (qtyMilli === onHand.qtyMilli) return onHand.valueKobo;
    if (qtyMilli < onHand.qtyMilli) {
      return roundHalfUp(onHand.valueKobo * qtyMilli, onHand.qtyMilli);
    }
    return onHand.valueKobo + valueAt(qtyMilli - onHand.qtyMilli, fallbackUnitKobo);
  }
  return valueAt(qtyMilli, fallbackUnitKobo);
}

/**
 * An in that brings the store to exactly 0 (after an override took it below zero) takes the value
 * left, so nothing on hand is worth ₦0: the twin of `private.stock_settle_value` (review L3).
 */
export function settleValue(onHand: StockPosition, qtyMilli: bigint, valueKobo: Kobo): Kobo {
  return onHand.qtyMilli + qtyMilli === 0n ? -onHand.valueKobo : valueKobo;
}

/** One movement of a replay: in with its own value (purchase), or in or out at average. */
export type LedgerStep =
  | { kind: "purchase"; qtyMilli: bigint; totalKobo: Kobo; label?: string }
  | {
      kind: "issue" | "transfer_out" | "write_off" | "return" | "transfer_in" | "adjustment";
      /** Positive in, negative out. */
      qtyMilli: bigint;
      label?: string;
      /** For an in at a given value (a transfer in carries its out's value). */
      valueKobo?: Kobo;
    };

export interface LedgerRow {
  kind: LedgerStep["kind"];
  label?: string;
  qtyMilli: bigint;
  valueKobo: Kobo;
  /** What the store holds after it. */
  after: StockPosition;
}

/**
 * Replays movements in order for one store and item, as the database values them, so a fixture
 * can check each issue's value and that the sums never drift.
 */
export function replay(steps: readonly LedgerStep[]): LedgerRow[] {
  let position: StockPosition = { qtyMilli: 0n, valueKobo: 0n };
  let lastPurchaseUnit: Kobo = 0n;
  const rows: LedgerRow[] = [];
  for (const step of steps) {
    let value: Kobo;
    let qty: bigint;
    // As private.stock_fallback_unit: the average (never below 0) while something is on hand,
    // else the last purchase's unit cost.
    const average = unitCost(position.qtyMilli, position.valueKobo);
    const fallback = position.qtyMilli > 0n ? (average < 0n ? 0n : average) : lastPurchaseUnit;
    if (step.kind === "purchase") {
      if (step.qtyMilli <= 0n || step.totalKobo < 0n) throw new RangeError("purchase");
      qty = step.qtyMilli;
      lastPurchaseUnit = unitCost(qty, step.totalKobo);
      value = settleValue(position, qty, step.totalKobo);
    } else if (step.qtyMilli < 0n) {
      qty = step.qtyMilli;
      value = -averageValue(position, -qty, fallback);
    } else if (step.qtyMilli > 0n) {
      qty = step.qtyMilli;
      value = settleValue(position, qty, step.valueKobo ?? averageValue(position, qty, fallback));
    } else {
      throw new RangeError("A movement moves something");
    }
    position = { qtyMilli: position.qtyMilli + qty, valueKobo: position.valueKobo + value };
    rows.push({
      kind: step.kind,
      label: step.label,
      qtyMilli: qty,
      valueKobo: value,
      after: position,
    });
  }
  return rows;
}

/** True when an equipment issue of `valueKobo` for `qtyMilli` is above the threshold a unit. */
export function isCostedEquipment(qtyMilli: bigint, valueKobo: Kobo): boolean {
  return qtyMilli > 0n && valueKobo * MILLI > EQUIPMENT_THRESHOLD_KOBO * qtyMilli;
}

/** Low stock: on hand at or below the reorder level (a level of 0 never warns). */
export function isLowStock(qtyMilli: bigint, reorderLevelMilli: bigint): boolean {
  return reorderLevelMilli > 0n && qtyMilli <= reorderLevelMilli;
}
