import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  EQUIPMENT_PAGE_SIZE,
  equipmentCountsSchema,
  equipmentItemSchema,
  freeItemSchema,
  heldBySchema,
  myEquipmentSchema,
  personEquipmentSchema,
  registerSchema,
  type EquipmentCounts,
  type EquipmentItem,
  type EquipmentView,
  type FreeItem,
  type MyEquipment,
  type PersonEquipment,
  type Register,
} from "@/lib/equipment";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import type { Database } from "@/types/db";

/**
 * Reads of the equipment register (slice 2.4), always with the person's own client: the database decides
 * what each one sees. A site comes as its number, and its name is read here under the person's own rules,
 * so somebody who doesn't see Clients isn't told a client's site.
 */
type Client = SupabaseClient<Database>;

/** Hidden for the role, switched off, or nothing to do with this person. */
const NOT_FOR_THEM = new Set(["42501", "MLAR1", "MLEQ2"]);

export interface RegisterFilter {
  kindId?: string | null;
  siteId?: string | null;
  q?: string | null;
  page?: number;
  limit?: number;
}

export async function loadRegister(
  supabase: Client,
  organisationId: string,
  view: EquipmentView,
  filter: RegisterFilter = {},
): Promise<Register> {
  const limit = filter.limit ?? EQUIPMENT_PAGE_SIZE;
  const { data, error } = await supabase.rpc("equipment_register", {
    p_organisation_id: organisationId,
    p_view: view,
    p_kind_id: filter.kindId ?? undefined,
    p_site_id: filter.siteId ?? undefined,
    p_q: filter.q ?? undefined,
    p_limit: limit,
    p_offset: ((filter.page ?? 1) - 1) * limit,
  });
  if (error) throw new Error(`Could not read the equipment list (${error.code})`);
  return registerSchema.parse(data);
}

export async function loadEquipmentCounts(
  supabase: Client,
  organisationId: string,
): Promise<EquipmentCounts> {
  const { data, error } = await supabase.rpc("equipment_counts", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count equipment (${error.code})`);
  return equipmentCountsSchema.parse(data);
}

/** For Home: with people who left, and what somebody says is wrong. */
export async function loadEquipmentToDo(
  supabase: Client,
  organisationId: string,
): Promise<{ leavers: number; wrong: number }> {
  const { data, error } = await supabase.rpc("equipment_to_do", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not count equipment (${error.code})`);
  return z.object({ leavers: z.number(), wrong: z.number() }).parse(data);
}

export async function loadFreeItems(
  supabase: Client,
  organisationId: string,
  q = "",
  limit = 20,
): Promise<FreeItem[]> {
  const { data, error } = await supabase.rpc("equipment_to_give", {
    p_organisation_id: organisationId,
    p_q: q,
    p_limit: limit,
  });
  if (error) throw new Error(`Could not read what can be given (${error.code})`);
  return z.array(freeItemSchema).parse(data);
}

/** What a person holds, or null when this viewer has none of it to see. */
export async function loadPersonEquipment(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<PersonEquipment | null> {
  const { data, error } = await supabase.rpc("person_equipment", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
  });
  if (error && NOT_FOR_THEM.has(error.code)) return null;
  if (error) throw new Error(`Could not read the person's equipment (${error.code})`);
  return personEquipmentSchema.parse(data);
}

export async function loadEquipmentItem(
  supabase: Client,
  organisationId: string,
  itemId: string,
): Promise<EquipmentItem | null> {
  const { data, error } = await supabase.rpc("equipment_item", {
    p_organisation_id: organisationId,
    p_item_id: itemId,
  });
  if (error?.code === "MLEQ2") return null;
  if (error) throw new Error(`Could not read the item (${error.code})`);
  return equipmentItemSchema.parse(data);
}

/**
 * What these people still hold, for the leaving screens and the final-pay form. Information only: it never
 * stops anything, so a part that is off, hidden or unreadable simply shows nothing.
 */
export async function loadHeldBy(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<Map<string, string[]>> {
  const held = new Map<string, string[]>();
  for (let i = 0; i < workerIds.length; i += 500) {
    const { data, error } = await supabase.rpc("equipment_held_by", {
      p_organisation_id: organisationId,
      p_worker_ids: workerIds.slice(i, i + 500),
    });
    if (error) {
      if (!NOT_FOR_THEM.has(error.code)) console.error("equipment.held_by_failed:", error.code);
      return held;
    }
    for (const row of heldBySchema.parse(data)) {
      const label = row.quantity > 1 ? `${row.quantity} × ${row.item}` : row.item;
      held.set(row.worker_id, [...(held.get(row.worker_id) ?? []), label]);
    }
  }
  return held;
}

/** The signed-in person's own. Null while Equipment is off. */
export async function loadMyEquipment(
  supabase: Client,
  organisationId: string,
): Promise<MyEquipment | null> {
  const { data, error } = await supabase.rpc("my_equipment", { p_organisation_id: organisationId });
  if (error?.code === "MLAR1") return null;
  if (error) throw new Error(`Could not read your equipment (${error.code})`);
  return myEquipmentSchema.parse(data);
}

export interface EquipmentKind {
  id: string;
  name: string;
  counted: boolean;
  archived: boolean;
}

/** The company's kinds, by name. Empty for a line manager, who picks from the items themselves. */
export async function loadEquipmentKinds(
  supabase: Client,
  organisationId: string,
): Promise<EquipmentKind[]> {
  const { data, error } = await supabase
    .from("equipment_kinds")
    .select("id, name, counted, status")
    .eq("organisation_id", organisationId)
    .order("name")
    .limit(1000);
  if (error) throw new Error(`Could not read the kinds (${error.code})`);
  return (data ?? []).map((k) => ({
    id: k.id,
    name: k.name,
    counted: k.counted,
    archived: k.status === "archived",
  }));
}

/** What an item cost, in kobo as digits, for those who see it. */
export async function loadEquipmentValue(
  supabase: Client,
  organisationId: string,
  itemId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("equipment_values")
    .select("value_kobo::text")
    .eq("organisation_id", organisationId)
    .eq("item_id", itemId)
    .maybeSingle();
  if (error) throw new Error(`Could not read what it cost (${error.code})`);
  const value = (data as { value_kobo: string | null } | null)?.value_kobo;
  return value ?? null;
}

export interface EquipmentSites {
  /** In use, to put something at. Offices first. */
  options: { value: string; label: string }[];
  /** Every site this person may see, closed ones marked. */
  names: Map<string, string>;
}

/** The sites this person may see, page by page: a company can have more than one read carries. */
export async function loadEquipmentSites(
  supabase: Client,
  organisationId: string,
): Promise<EquipmentSites> {
  const rows: {
    id: string;
    name: string;
    kind: string;
    status: string;
    client_id: string | null;
  }[] = [];
  for (let after = ""; ;) {
    let query = supabase
      .from("sites")
      .select("id, name, kind, status, client_id")
      .eq("organisation_id", organisationId)
      .order("id")
      .limit(1000);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(`Could not read sites (${error.code})`);
    if (!data?.length) break;
    rows.push(...data);
    after = data[data.length - 1]!.id;
    if (data.length < 1000) break;
  }
  const shown = rows.filter((s) => s.kind === "office" || s.name !== NO_FIXED_SITE_NAME);
  // Two clients can each have "Apapa Warehouse 1": only then is the client's name read.
  const count = new Map<string, number>();
  for (const s of shown) count.set(s.name, (count.get(s.name) ?? 0) + 1);
  const twins = shown.filter((s) => s.client_id && count.get(s.name)! > 1);
  const clients = new Map<string, string>();
  const ids = [...new Set(twins.map((s) => s.client_id!))];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from("clients")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .in("id", ids.slice(i, i + 200));
    if (error) throw new Error(`Could not read clients (${error.code})`);
    for (const c of data ?? []) clients.set(c.id, c.name);
  }
  const label = (s: (typeof shown)[number]) => {
    const client = count.get(s.name)! > 1 && s.client_id ? clients.get(s.client_id) : undefined;
    return client ? `${s.name}, ${client}` : s.name;
  };
  shown.sort(
    (a, b) =>
      Number(b.kind === "office") - Number(a.kind === "office") || a.name.localeCompare(b.name),
  );
  return {
    options: shown
      .filter((s) => s.status === "active")
      .map((s) => ({ value: s.id, label: label(s) })),
    names: new Map(
      shown.map((s) => [s.id, s.status === "active" ? label(s) : `${label(s)} (closed)`]),
    ),
  };
}
