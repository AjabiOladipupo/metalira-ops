import "server-only";

import { randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  ACTIONS_WITH_REASON,
  CONDITIONS,
  EQUIPMENT_ACTIONS,
  EQUIPMENT_KEEPERS,
  EQUIPMENT_READERS,
  MAX_EQUIPMENT_REASON,
  MAX_WRONG_NOTE,
  WRONG_REASONS,
  equipmentImportCountsSchema,
  heldBySchema,
  type EquipmentImportCounts,
  type FreeItem,
} from "@/lib/equipment";
import { lagosToday } from "@/lib/dates";
import { parseNairaToKobo } from "@/lib/money";
import { refusalText } from "@/lib/refusals";
import { hasPersonalNumber } from "@/lib/worker-requests";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import type { Database, Json } from "@/types/db";

import { loadFreeItems } from "./equipment-data";
import { equipmentFileRows } from "./equipment-file";

/**
 * The equipment register (slice 2.4; docs/PHASE_12_WAVE_2.md "What 2.4 built"). Each change is one call to
 * a database function, which checks who, whose record, the switch and where the item is now. Nothing here
 * reaches pay, costs or the materials store, and nothing reaches Lira but the one read.
 */
type Client = SupabaseClient<Database>;

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const optionalId = z.preprocess(blankToNull, z.uuid().nullable().default(null));
const plain = (max: number, message: string) =>
  z
    .string(message)
    .trim()
    .min(1, message)
    .max(max, `Keep it to ${max} characters.`)
    .regex(/^[^\p{Cc}<>]*$/u, "Use plain text on one line.")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave web addresses out.");
const noNumbers = (v: string) => !hasPersonalNumber(v);
const NUMBERS = "Leave phone, account and ID numbers out.";
const reason = (message: string) => plain(MAX_EQUIPMENT_REASON, message).refine(noNumbers, NUMBERS);
const optionalText = (max: number) =>
  z.preprocess(
    blankToNull,
    plain(max, "Type something, or leave it blank.").nullable().default(null),
  );

/** Turns a refusal of the register's functions into words. The database's own sentence names the item. */
export function fromEquipmentDbError(error: PostgrestError): never {
  if (["42501", "MLAR1", "MLEQ6", "MLEQ7"].includes(error.code)) {
    throw new MutationError("forbidden", error.message);
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the details: something isn't allowed there.");
  }
  // Two people added the same tag or name at once.
  if (error.code === "23505") {
    throw new MutationError("invalid", refusalText("MLEQ9") ?? "Something else has that tag.");
  }
  if (/^(MLEQ[2-589]|22023)$/.test(error.code)) throw new MutationError("invalid", error.message);
  const words = refusalText(error.code);
  if (words) throw new MutationError("invalid", words, {}, { cause: error });
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------
// Kinds and items
// ---------------------------------------------------------------------------

export const saveKindSchema = z.object({
  kindId: optionalId,
  name: plain(60, "Name the kind.").refine(noNumbers, NUMBERS),
  counted: z.preprocess((v) => v === true || v === "yes" || v === "true", z.boolean()),
});

export const saveEquipmentKindSpec: MutationSpec<typeof saveKindSchema, null> = {
  area: "people",
  module: "people",
  schema: saveKindSchema,
  roles: EQUIPMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("save_equipment_kind", {
      p_organisation_id: organisationId,
      p_kind_id: data.kindId ?? undefined,
      p_name: data.name,
      p_counted: data.counted,
    });
    if (error) fromEquipmentDbError(error);
    return null;
  },
};

export const archiveKindSchema = z.object({ kindId: z.uuid(), archive: z.boolean() });

export const archiveEquipmentKindSpec: MutationSpec<typeof archiveKindSchema, null> = {
  area: "people",
  module: "people",
  schema: archiveKindSchema,
  roles: EQUIPMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("archive_equipment_kind", {
      p_organisation_id: organisationId,
      p_kind_id: data.kindId,
      p_archive: data.archive,
    });
    if (error) fromEquipmentDbError(error);
    return null;
  },
};

/** "250,000" to kobo as digits; blank: none. */
function koboOrNull(text: string | null): string | null {
  if (text === null) return null;
  let kobo: bigint;
  try {
    kobo = parseNairaToKobo(text);
  } catch {
    const message = "Type an amount in naira, such as 250,000.";
    throw new MutationError("invalid", message, { value: message });
  }
  if (kobo <= 0n || kobo > 100_000_000_000n) {
    const message = "Type an amount between ₦0.01 and ₦1,000,000,000, or leave it blank.";
    throw new MutationError("invalid", message, { value: message });
  }
  return kobo.toString();
}

export const saveItemSchema = z.object({
  itemId: optionalId,
  kindId: z.uuid("Choose the kind."),
  name: optionalText(80),
  tag: optionalText(40),
  condition: z.preprocess(blankToNull, z.enum(CONDITIONS).nullable().default(null)),
  /** Left out by a form that doesn't show it; blank clears it. */
  value: z.string().trim().max(30).optional(),
});

/** Adds an item or corrects its kind, name and tag; with a value, also what it cost. */
export const saveEquipmentItemSpec: MutationSpec<typeof saveItemSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: saveItemSchema,
  roles: EQUIPMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    // Read before anything is saved, so a mistyped amount never leaves half a save.
    const kobo = data.value === undefined ? undefined : koboOrNull(data.value || null);
    const { data: id, error } = await supabase.rpc("save_equipment_item", {
      p_organisation_id: organisationId,
      p_item_id: data.itemId ?? undefined,
      p_kind_id: data.kindId,
      p_name: data.name ?? undefined,
      p_tag: data.tag ?? undefined,
      p_condition: data.condition ?? undefined,
    });
    if (error) fromEquipmentDbError(error);
    if (kobo !== undefined && (kobo !== null || data.itemId)) {
      const { error: refused } = await supabase.rpc("set_equipment_value", {
        p_organisation_id: organisationId,
        p_item_id: id!,
        p_value_kobo: (kobo ?? undefined) as number | undefined,
      });
      if (refused) fromEquipmentDbError(refused);
    }
    return { id: id! };
  },
};

export const stopItemSchema = z.object({ itemId: z.uuid(), stop: z.boolean() });

export const stopEquipmentItemSpec: MutationSpec<typeof stopItemSchema, null> = {
  area: "people",
  module: "people",
  schema: stopItemSchema,
  roles: EQUIPMENT_KEEPERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("stop_equipment_item", {
      p_organisation_id: organisationId,
      p_item_id: data.itemId,
      p_stop: data.stop,
    });
    if (error) fromEquipmentDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Giving, taking back and the rest
// ---------------------------------------------------------------------------

export const recordSchema = z
  .object({
    action: z.enum(EQUIPMENT_ACTIONS),
    items: z
      .array(
        z.object({
          itemId: z.uuid(),
          /** The number of its last line on the screen. */
          seen: z.number().int().min(0),
          quantity: z.coerce
            .number("Say how many.")
            .int("Use a whole number.")
            .min(1, "At least 1.")
            .max(1000, "At most 1,000 at a time.")
            .default(1),
        }),
      )
      .min(1, "Choose what to give.")
      .max(50, "At most 50 at a time."),
    workerId: optionalId,
    siteId: optionalId,
    condition: z.preprocess(blankToNull, z.enum(CONDITIONS).nullable().default(null)),
    on: z.preprocess(
      blankToNull,
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the date.")
        .nullable()
        .default(null),
    ),
    reason: z.preprocess(blankToNull, reason("Say what happened.").nullable().default(null)),
    /** One number a press, made by the screen: pressing twice records once. */
    press: z.uuid(),
  })
  .refine((v) => v.action !== "give" || v.workerId !== null, {
    message: "Choose the person.",
    path: ["workerId"],
  })
  .refine((v) => v.action !== "to_site" || v.siteId !== null, {
    message: "Choose where it goes.",
    path: ["siteId"],
  })
  .refine((v) => !ACTIONS_WITH_REASON.includes(v.action) || v.reason !== null, {
    message: "Say what happened.",
    path: ["reason"],
  });

export interface EquipmentNotice {
  organisationId: string;
  workerId: string;
  itemId: string;
}

/** Records one press. `given`: whom to email, after the inbox item the database added. */
export const recordEquipmentSpec: MutationSpec<
  typeof recordSchema,
  { recorded: number; given: EquipmentNotice | null }
> = {
  area: "people",
  module: "people",
  schema: recordSchema,
  roles: EQUIPMENT_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: done, error } = await supabase.rpc("record_equipment", {
      p_organisation_id: organisationId,
      p_action: data.action,
      p_items: data.items.map((i) => ({
        item_id: i.itemId,
        seen: i.seen,
        quantity: i.quantity,
      })) as unknown as Json,
      p_request_id: data.press,
      p_worker_id: data.workerId ?? undefined,
      p_site_id: data.siteId ?? undefined,
      p_condition: data.condition ?? undefined,
      p_happened_on: data.on ?? undefined,
      p_reason: data.reason ?? undefined,
    });
    if (error) fromEquipmentDbError(error);
    const r = z.object({ recorded: z.number(), item_id: z.uuid().nullish() }).parse(done);
    return {
      recorded: r.recorded,
      given:
        r.item_id && data.workerId
          ? { organisationId, workerId: data.workerId, itemId: r.item_id }
          : null,
    };
  },
};

export const undoSchema = z.object({
  itemId: z.uuid(),
  /** In numbers: whose line. */
  workerId: optionalId,
  seen: z.number().int().min(1),
  reason: reason("Say what was wrong."),
});

export const undoEquipmentSpec: MutationSpec<typeof undoSchema, null> = {
  area: "people",
  module: "people",
  schema: undoSchema,
  roles: EQUIPMENT_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("undo_equipment", {
      p_organisation_id: organisationId,
      p_item_id: data.itemId,
      p_worker_id: data.workerId ?? undefined,
      p_seen: data.seen,
      p_reason: data.reason,
    });
    if (error) fromEquipmentDbError(error);
    return null;
  },
};

export const paperSchema = z.object({ movementId: z.uuid(), documentId: optionalId });

export const equipmentOnPaperSpec: MutationSpec<typeof paperSchema, null> = {
  area: "people",
  module: "people",
  schema: paperSchema,
  roles: EQUIPMENT_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("equipment_signed_on_paper", {
      p_organisation_id: organisationId,
      p_movement_id: data.movementId,
      p_document_id: data.documentId ?? undefined,
    });
    if (error) fromEquipmentDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// The person's own answer (worker app, and a linked manager's Me)
// ---------------------------------------------------------------------------

export const answerSchema = z
  .object({
    movementId: z.uuid(),
    received: z.boolean(),
    why: z.preprocess(blankToNull, z.enum(WRONG_REASONS).nullable().default(null)),
    note: z.preprocess(
      blankToNull,
      plain(MAX_WRONG_NOTE, "Say what is wrong.")
        .refine(noNumbers, NUMBERS)
        .nullable()
        .default(null),
    ),
  })
  .refine((v) => v.received || v.why !== null, { message: "Choose what is wrong.", path: ["why"] })
  .refine((v) => v.received || v.why !== "other" || v.note !== null, {
    message: "Say what is wrong.",
    path: ["note"],
  });

export async function answerEquipment(
  ctx: { supabase: Client; organisationId: string },
  data: z.output<typeof answerSchema>,
): Promise<void> {
  const { error } = await ctx.supabase.rpc("answer_equipment", {
    p_organisation_id: ctx.organisationId,
    p_movement_id: data.movementId,
    p_received: data.received,
    p_wrong_reason: data.received ? undefined : (data.why ?? undefined),
    p_note: data.received ? undefined : (data.note ?? undefined),
  });
  if (error) fromEquipmentDbError(error);
}

// ---------------------------------------------------------------------------
// Finding a person and a thing
// ---------------------------------------------------------------------------

export const findSchema = z.object({ text: z.string().trim().max(80).default("") });

export interface FoundHolder {
  id: string;
  name: string;
  staffId: string;
  /** How many things they hold now. */
  held: number;
}

/** Someone who works here, by name or staff ID: up to 8. A line manager's own rules give them their team. */
export const findEquipmentPersonSpec: MutationSpec<typeof findSchema, FoundHolder[]> = {
  area: "people",
  module: "people",
  schema: findSchema,
  roles: EQUIPMENT_READERS,
  run: async ({ supabase, organisationId, data }) => {
    // Letters, digits, spaces, hyphens and apostrophes only: nothing that means something in a filter.
    const words = data.text
      .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3);
    let query = supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .eq("status", "active");
    for (const w of words) {
      query = query.or(`first_name.ilike.%${w}%,last_name.ilike.%${w}%,staff_id.ilike.%${w}%`);
    }
    const { data: rows, error } = await query.order("last_name").order("first_name").limit(8);
    if (error) throw new Error(`Could not search people (${error.code})`);
    if (!rows?.length) return [];
    const held = await supabase.rpc("equipment_held_by", {
      p_organisation_id: organisationId,
      p_worker_ids: rows.map((r) => r.id),
    });
    if (held.error) fromEquipmentDbError(held.error);
    const lines = heldBySchema.parse(held.data);
    return rows.map((r) => ({
      id: r.id,
      name: `${r.first_name} ${r.last_name}`.trim(),
      staffId: r.staff_id,
      held: lines.filter((l) => l.worker_id === r.id).length,
    }));
  },
};

/** What can be given now, by tag, name or kind. */
export const findEquipmentSpec: MutationSpec<typeof findSchema, FreeItem[]> = {
  area: "people",
  module: "people",
  schema: findSchema,
  roles: EQUIPMENT_READERS,
  run: ({ supabase, organisationId, data }) =>
    loadFreeItems(supabase, organisationId, data.text, 20),
};

// ---------------------------------------------------------------------------
// The first load, from a file
// ---------------------------------------------------------------------------

export const equipmentFileSchema = z.object({
  file: z
    .instanceof(File, { error: "Choose a file" })
    .refine((f) => f.size > 0, "Choose a file")
    .refine((f) => f.size <= 1024 * 1024, "Keep the file under 1 MB."),
  /** What the check said, sent back with Save. */
  expected: z.preprocess((v) => {
    if (typeof v !== "string" || v === "") return undefined;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return null;
    }
  }, equipmentImportCountsSchema.optional()),
  press: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
});

export interface EquipmentFileCheck {
  counts: EquipmentImportCounts;
  problems: { line: number; problem: string }[];
  ignored: string[];
  /** Sent back with Save: one number for one save. */
  press: string;
}

/** Without `expected` it only checks; with it, it saves exactly what the check said or refuses. */
export const equipmentFileSpec: MutationSpec<
  typeof equipmentFileSchema,
  EquipmentFileCheck & { saved: boolean }
> = {
  area: "people",
  module: "people",
  schema: equipmentFileSchema,
  roles: EQUIPMENT_KEEPERS,
  channel: "import",
  run: async ({ supabase, organisationId, data }) => {
    const read = await equipmentFileRows(
      { name: data.file.name, bytes: new Uint8Array(await data.file.arrayBuffer()) },
      lagosToday(),
    );
    if (!read.ok) throw new MutationError("invalid", read.message, { file: read.message });
    const press = data.press ?? randomUUID();
    const save = data.expected !== undefined && read.rows.length > 0;
    const none = {
      items: 0,
      given: 0,
      placed: 0,
      people: 0,
      left_out: 0,
      values_left_out: 0,
      fingerprint: "0".repeat(32),
    };
    let counts = none;
    let problems: EquipmentFileCheck["problems"] = [];
    if (read.rows.length > 0) {
      const { data: done, error } = await supabase.rpc("import_equipment", {
        p_organisation_id: organisationId,
        p_rows: read.rows as unknown as Json,
        p_request_id: press,
        p_save: save,
        p_expected: save
          ? ({
              ...data.expected,
              left_out: data.expected!.left_out - read.problems.length,
            } as unknown as Json)
          : undefined,
      });
      if (error) fromEquipmentDbError(error);
      const r = z
        .object({
          again: z.boolean(),
          counts: equipmentImportCountsSchema.nullish(),
          problems: z.array(z.object({ line: z.number(), problem: z.string() })).nullish(),
        })
        .parse(done);
      counts = r.counts ?? data.expected ?? none;
      problems = r.problems ?? [];
    }
    return {
      saved: save,
      counts: { ...counts, left_out: problems.length + read.problems.length },
      problems: [...problems, ...read.problems].sort((a, b) => a.line - b.line),
      ignored: read.ignored,
      press,
    };
  },
};
