import { z } from "zod";

import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";

/**
 * The equipment register (slice 2.4): names, limits and the shapes the database's reads answer in.
 * Isomorphic. Who does what is the database's decision (migration 20270112150000); the lists here only
 * choose what a screen shows.
 */

/** Keeps the register: adds items, records everything for everyone but themselves. */
export const EQUIPMENT_KEEPERS = [
  "owner",
  "super_admin",
  "hr",
  "admin",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Reads it: the keepers and Finance, and a line manager their own team's. Any manager can be one. */
export const EQUIPMENT_READERS = MANAGER_ROLES;

/** Sees what an item cost, for the company's own reference. */
export const EQUIPMENT_VALUE_READERS = [
  "owner",
  "super_admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];
export const EQUIPMENT_VALUE_SETTERS = [
  "owner",
  "super_admin",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Who may record a signed set-off agreement (LW.1), so who gets the pointer to it. */
export const SET_OFF_POINTER = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

export const MOST_HELD = 50;
export const EQUIPMENT_PAGE_SIZE = 50;
export const EQUIPMENT_FILE_ROWS = 500;
export const MAX_EQUIPMENT_REASON = 300;
export const MAX_WRONG_NOTE = 200;

export const EQUIPMENT_VIEWS = [
  "all",
  "people",
  "unconfirmed",
  "leavers",
  "wrong",
  "sites",
  "in_hand",
  "lost",
  "retired",
] as const;
export type EquipmentView = (typeof EQUIPMENT_VIEWS)[number];
/** Printed through `labelInWords`: a company may call its sites branches. */
export const EQUIPMENT_VIEW_LABELS: Record<EquipmentView, string> = {
  all: "All",
  people: "With people",
  unconfirmed: "Not confirmed",
  leavers: "Not returned",
  wrong: "Said it's wrong",
  sites: "At sites",
  in_hand: "Not given out",
  lost: "Lost",
  retired: "Written off",
};

export const CONDITIONS = ["new", "good", "worn", "damaged"] as const;
export type Condition = (typeof CONDITIONS)[number];
export const CONDITION_LABELS: Record<Condition, string> = {
  new: "New",
  good: "Good",
  worn: "Worn",
  damaged: "Damaged",
};
export const CONDITION_OPTIONS = CONDITIONS.map((c) => ({ value: c, label: CONDITION_LABELS[c] }));

export const EQUIPMENT_ACTIONS = [
  "give",
  "take_back",
  "to_site",
  "lost",
  "found",
  "damaged",
  "write_off",
] as const;
export type EquipmentAction = (typeof EQUIPMENT_ACTIONS)[number];
/** The ones that say why. */
export const ACTIONS_WITH_REASON: readonly EquipmentAction[] = ["lost", "write_off"];

export const WRONG_REASONS = [
  "never_got",
  "different_item",
  "wrong_number",
  "already_back",
  "arrived_damaged",
  "other",
] as const;
export type WrongReason = (typeof WRONG_REASONS)[number];
export const WRONG_REASON_LABELS: Record<WrongReason, string> = {
  never_got: "I never got it",
  different_item: "I got a different one",
  wrong_number: "The number is wrong",
  already_back: "I gave it back already",
  arrived_damaged: "It was damaged when I got it",
  other: "Something else",
};
/** The same, as a manager reads it. */
export const WRONG_REASON_SAYS: Record<WrongReason, string> = {
  never_got: "Never got it",
  different_item: "Got a different one",
  wrong_number: "The number is wrong",
  already_back: "Gave it back already",
  arrived_damaged: "It was damaged on arrival",
  other: "Something else",
};

export const NOT_FROM_PAY = "This takes nothing from their pay.";

// ---------------------------------------------------------------------------
// What the database answers
// ---------------------------------------------------------------------------

const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((v) => v ?? null);
const flag = z
  .boolean()
  .nullish()
  .transform((v) => v === true);
const state = z.enum(["with_person", "at_site", "in_hand", "lost", "retired"]);
export type EquipmentState = z.output<typeof state>;
const answer = optional(z.enum(["received", "wrong"]));

export const registerRowSchema = z.object({
  item_id: z.uuid(),
  kind: z.string(),
  name: optional(z.string()),
  tag: optional(z.string()),
  counted: z.boolean(),
  stopped: flag,
  state,
  condition: z.enum(CONDITIONS),
  quantity: z.number().int(),
  holders: optional(z.number().int()),
  worker_id: optional(z.uuid()),
  worker: optional(z.string()),
  staff_id: optional(z.string()),
  has_left: flag,
  left_on: optional(z.string()),
  site_id: optional(z.uuid()),
  since_on: optional(z.string()),
  answer,
  seen: z.number().int(),
  can_record: flag,
});
export type RegisterRow = z.output<typeof registerRowSchema>;
export const registerSchema = z.object({
  scope: z.enum(["keep", "read", "team"]),
  total: z.number().int(),
  rows: z.array(registerRowSchema),
});
export type Register = z.output<typeof registerSchema>;

export const equipmentCountsSchema = z.object({
  people: z.number().int(),
  sites: z.number().int(),
  in_hand: z.number().int(),
  unconfirmed: z.number().int(),
  wrong: z.number().int(),
  leavers: z.number().int(),
  lost: z.number().int(),
  retired: z.number().int(),
  /** Whether the register holds anything at all. */
  any: z.boolean(),
});
export type EquipmentCounts = z.output<typeof equipmentCountsSchema>;

export const freeItemSchema = z.object({
  item_id: z.uuid(),
  kind: z.string(),
  name: optional(z.string()),
  tag: optional(z.string()),
  counted: z.boolean(),
  condition: z.enum(CONDITIONS),
  site_id: optional(z.uuid()),
  seen: z.number().int(),
});
export type FreeItem = z.output<typeof freeItemSchema>;

export const lineSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["given", "returned", "moved", "lost", "found", "damaged", "retired", "corrected"]),
  item_id: z.uuid(),
  item: z.string(),
  quantity: z.number().int(),
  worker_id: optional(z.uuid()),
  worker: optional(z.string()),
  site_id: optional(z.uuid()),
  condition: z.enum(CONDITIONS),
  happened_on: z.string(),
  recorded_at: z.string(),
  reason: optional(z.string()),
  by: optional(z.string()),
  corrects: optional(z.string()),
  undone: flag,
  answers: z
    .array(
      z.object({
        answer: z.enum(["received", "wrong"]),
        how: z.enum(["app", "paper"]),
        wrong_reason: optional(z.enum(WRONG_REASONS)),
        note: optional(z.string()),
        at: z.string(),
        /** What it was called then. */
        called: z.string(),
        document: flag,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
});
export type EquipmentLine = z.output<typeof lineSchema>;

export const heldSchema = z.object({
  item_id: z.uuid(),
  kind: z.string(),
  name: optional(z.string()),
  tag: optional(z.string()),
  counted: z.boolean(),
  quantity: z.number().int(),
  condition: z.enum(CONDITIONS),
  since_on: z.string(),
  seen: z.number().int(),
  answer,
  /** The hand-over still to be confirmed. */
  movement_id: optional(z.uuid()),
  wrong_reason: optional(z.enum(WRONG_REASONS)),
  note: optional(z.string()),
  how: optional(z.enum(["app", "paper"])),
  /** Somebody else gave it, and the person says nothing is wrong: this viewer may record a signed form. */
  can_paper: flag,
  /** What it was called when they confirmed it, when that has changed since. */
  confirmed_as: optional(z.string()),
  can_undo: flag,
});
export type HeldItem = z.output<typeof heldSchema>;

export const personEquipmentSchema = z.object({
  own: z.boolean(),
  has_left: z.boolean(),
  most: z.number().int(),
  can_record: z.boolean(),
  held: z.array(heldSchema),
  lines: z.array(lineSchema),
});
export type PersonEquipment = z.output<typeof personEquipmentSchema>;

export const equipmentItemSchema = z.object({
  item_id: z.uuid(),
  kind_id: z.uuid(),
  kind: z.string(),
  name: optional(z.string()),
  tag: optional(z.string()),
  counted: z.boolean(),
  stopped: flag,
  state,
  condition: z.enum(CONDITIONS),
  seen: z.number().int(),
  site_id: optional(z.uuid()),
  since_on: optional(z.string()),
  worker_id: optional(z.uuid()),
  worker: optional(z.string()),
  staff_id: optional(z.string()),
  has_left: flag,
  answer,
  can_keep: flag,
  can_record: flag,
  can_undo: flag,
  /** Somebody confirmed it under the name it has now: a new name asks them again. */
  asks_again: flag,
  out: optional(z.number().int()),
  people: optional(z.number().int()),
  /** The first 200. */
  holders: z
    .array(
      z.object({
        worker_id: z.uuid(),
        worker: z.string(),
        staff_id: optional(z.string()),
        quantity: z.number().int(),
        has_left: flag,
        answer,
      }),
    )
    .nullish()
    .transform((v) => v ?? []),
  lines: z.array(lineSchema),
});
export type EquipmentItem = z.output<typeof equipmentItemSchema>;

export const myEquipmentSchema = z.object({
  held: z.array(
    z.object({
      item_id: z.uuid(),
      kind: z.string(),
      name: optional(z.string()),
      tag: optional(z.string()),
      quantity: z.number().int(),
      condition: z.enum(CONDITIONS),
      since_on: z.string(),
      answer,
      to_answer: z
        .array(
          z.object({
            movement_id: z.uuid(),
            quantity: z.number().int(),
            on: z.string(),
            by: optional(z.string()),
            said_wrong: z.boolean(),
            /** A manager says they signed a form: settled, but theirs to say otherwise. */
            on_paper: z.boolean(),
            confirmed_as: optional(z.string()),
            /** This person recorded it themselves, so somebody else has to settle it. */
            mine: z.boolean(),
          }),
        )
        .nullish()
        .transform((v) => v ?? []),
    }),
  ),
  lines: z.array(lineSchema),
});
export type MyEquipment = z.output<typeof myEquipmentSchema>;

export const heldBySchema = z.array(
  z.object({ worker_id: z.uuid(), item: z.string(), quantity: z.number().int() }),
);

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** "Radio R-014", "Motorola R-014", "3 Shirt". */
export function itemLabel(
  item: { kind: string; name: string | null; tag: string | null; quantity?: number },
  withQuantity = false,
): string {
  const label = [item.name ?? item.kind, item.tag].filter(Boolean).join(" ");
  return withQuantity && (item.quantity ?? 1) > 1 ? `${item.quantity} × ${label}` : label;
}

/** What happened, in a line of history. `site`: the site's name, or null when this person can't see it. */
export function lineText(
  line: EquipmentLine,
  site: string | null,
  about: "item" | "person",
): string {
  const who = line.worker ?? "somebody";
  const many = line.quantity > 1 ? `${line.quantity} ` : "";
  const person = about === "item";
  switch (line.kind) {
    case "given":
      return person ? `${many}Given to ${who}` : `${many}Given`;
    case "returned":
      return person && line.worker ? `${many}Back from ${who}` : `${many}Taken back`;
    case "moved":
      return `Put at ${site ?? "a site"}`;
    case "lost":
      return person && line.worker ? `${many}Lost while with ${who}` : `${many}Lost`;
    case "found":
      return "Found";
    case "damaged":
      return person && line.worker ? `Damaged while with ${who}` : "Damaged";
    case "retired":
      return person && line.worker ? `${many}Written off while with ${who}` : `${many}Written off`;
    case "corrected":
      return `Undone: ${UNDONE[line.corrects ?? ""] ?? "the line before"}`;
  }
}
const UNDONE: Record<string, string> = {
  given: "it wasn't given",
  returned: "it wasn't given back",
  moved: "it wasn't put there",
  lost: "it isn't lost",
  found: "it wasn't found",
  damaged: "it isn't damaged",
  retired: "it isn't written off",
};

export function answerLabel(a: "received" | "wrong" | null): string {
  return a === "received" ? "Confirmed" : a === "wrong" ? "Says it's wrong" : "Not confirmed";
}

/** What the confirm-by-hand-over buttons say when the person has nearly or already the most. */
export function heldWarning(held: number, adding: number): { full: boolean; text: string } | null {
  const after = held + adding;
  if (after > MOST_HELD) {
    return {
      full: true,
      text: `They hold ${held} things. A person holds up to ${MOST_HELD}, so take something back first.`,
    };
  }
  return after >= MOST_HELD - 5
    ? { full: false, text: `They hold ${held} things, of up to ${MOST_HELD}.` }
    : null;
}

// ---------------------------------------------------------------------------
// The first load, from a file
// ---------------------------------------------------------------------------

export const EQUIPMENT_COLUMNS = [
  { key: "kind", header: "Kind", required: true },
  { key: "tag", header: "Tag or serial number", required: false },
  { key: "name", header: "Name", required: false },
  { key: "condition", header: "Condition", required: false },
  { key: "staff_id", header: "Staff ID", required: false },
  { key: "site", header: "Place", required: false },
  { key: "given_on", header: "Given on", required: false },
  { key: "quantity", header: "Quantity", required: false },
  { key: "value", header: "What it cost", required: false },
] as const;
export type EquipmentColumn = (typeof EQUIPMENT_COLUMNS)[number]["key"];

const OTHER_NAMES: Record<string, EquipmentColumn> = {
  tag: "tag",
  serial: "tag",
  serialnumber: "tag",
  tagnumber: "tag",
  item: "name",
  description: "name",
  staffno: "staff_id",
  staffnumber: "staff_id",
  sitename: "site",
  office: "site",
  branch: "site",
  location: "site",
  date: "given_on",
  dategiven: "given_on",
  number: "quantity",
  howmany: "quantity",
  qty: "quantity",
  value: "value",
  cost: "value",
};

const headerKey = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Which column each header is; null: ignored. */
export function equipmentColumns(header: readonly string[]): (EquipmentColumn | null)[] {
  return header.map((h) => {
    const key = headerKey(h);
    return (
      EQUIPMENT_COLUMNS.find((c) => headerKey(c.header) === key || headerKey(c.key) === key)?.key ??
      OTHER_NAMES[key] ??
      null
    );
  });
}

export const equipmentImportCountsSchema = z.object({
  items: z.number().int(),
  given: z.number().int(),
  placed: z.number().int(),
  people: z.number().int(),
  left_out: z.number().int(),
  /** Costs in the file that this person's role can't set. */
  values_left_out: z.number().int(),
  /** Of the rows and what was wrong with which: Save has to match it. */
  fingerprint: z.string().regex(/^[0-9a-f]{32}$/),
});
export type EquipmentImportCounts = z.output<typeof equipmentImportCountsSchema>;
