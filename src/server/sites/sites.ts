import "server-only";

import type { PostgrestError } from "@supabase/supabase-js";

import type { SupabaseClient } from "@supabase/supabase-js";

import { areaHiddenMessage, canSeeArea, toAccess, type Access } from "@/lib/access";
import { pointEwkt, polygonEwkt } from "@/lib/geofence";
import type { Role } from "@/lib/roles";
import { CLIENT_EDITORS } from "@/server/business/clients";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import {
  addCheckpointSchema,
  checkpointIdSchema,
  createOfficeSchema,
  createSiteSchema,
  moveCheckpointSchema,
  renameCheckpointSchema,
  setGeofenceSchema,
  setSiteStatusSchema,
  updateSiteSchema,
} from "./schemas";

/**
 * Sites, geofences and QR checkpoints (slice 2.2), as `mutate()` specs. Every write uses the
 * signed-in user's own client, so RLS and the column grants apply again, and the row audit
 * triggers on `sites` and `site_checkpoints` log the before and after (never the QR token) in the
 * same transaction. The database keeps the geofence from the pin, radius or outline
 * (private.sites_before_write) and refuses bad shapes. Nothing here deletes: sites are archived and
 * checkpoints retired.
 */

/** Owner, admin and ops_manager write sites and checkpoints, as they write clients. */
export const SITE_EDITORS = CLIENT_EDITORS;

/**
 * Slice CR.4: a client's site belongs to Clients and an office (`sites.kind = 'office'`) to
 * Settings, so the same specs edit both and check the area by the site they touch. A site or
 * checkpoint the caller can't read is left to the write itself to refuse.
 */
export async function assertSiteArea(
  ctx: {
    supabase: SupabaseClient<Database>;
    organisationId: string;
    who: Access | Role;
  },
  data: { siteId?: string; checkpointId?: string },
): Promise<void> {
  // Most callers show both parts: nothing to look up.
  if (canSeeArea(toAccess(ctx.who), "clients") && canSeeArea(toAccess(ctx.who), "settings")) return;
  let siteId = data.siteId;
  if (!siteId && data.checkpointId) {
    const { data: checkpoint, error } = await ctx.supabase
      .from("site_checkpoints")
      .select("site_id")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", data.checkpointId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the checkpoint (${error.code})`);
    siteId = checkpoint?.site_id;
  }
  if (!siteId) return;
  const { data: site, error } = await ctx.supabase
    .from("sites")
    .select("kind")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", siteId)
    .maybeSingle();
  // A failed lookup refuses (security review L1); a site that isn't there is the change's own
  // "not found" to give.
  if (error) throw new Error(`Could not read the site (${error.code})`);
  if (!site) return;
  const area = site.kind === "office" ? "settings" : "clients";
  if (!canSeeArea(toAccess(ctx.who), area))
    throw new MutationError("forbidden", areaHiddenMessage(area));
}

const DUPLICATE_SITE = "This client already has a site with this name.";
const DUPLICATE_OFFICE = "You already have an office with this name.";
const DUPLICATE_CHECKPOINT = "This site already has a checkpoint with this name.";

const DB_REFUSALS: Record<string, { message: string; field?: string }> = {
  MLST1: {
    message: "The outline crosses itself. Draw it again around the site.",
    field: "outline",
  },
  MLST2: { message: "An outline can have 200 corners or fewer.", field: "outline" },
  MLST3: { message: "An outline can cover 4 square kilometres or less.", field: "outline" },
  MLST4: { message: "The geofence must be in Nigeria.", field: "lat" },
  MLST5: { message: "A site can't move to another client." },
  // Slice 6.11: a site never changes between a client's site and an office.
  MLHO1: { message: "A client's site can't become an office, or an office a client's site." },
  MLCP1: { message: "A retired checkpoint can't be changed. Add a new one." },
  MLCP2: { message: "This site is archived. Restore it to add checkpoints." },
  MLCP3: { message: "A checkpoint can't move to another site." },
  MLCP4: { message: "The checkpoint must be in Nigeria." },
  MLCP5: {
    message: "A site can have 200 checkpoints or fewer. Retire some first.",
    field: "name",
  },
};

/** Database refusals in plain English, under the field they belong to. */
export function fromSiteDbError(error: PostgrestError): never {
  const text = `${error.message} ${error.details ?? ""}`;
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", "That checkpoint wasn't found.");
  }
  const known = DB_REFUSALS[error.code];
  if (known) {
    throw new MutationError(
      "invalid",
      known.message,
      known.field ? { [known.field]: known.message } : {},
    );
  }
  if (error.code === "23505" && text.includes("sites_office_name_key")) {
    throw new MutationError("invalid", DUPLICATE_OFFICE, { name: DUPLICATE_OFFICE });
  }
  if (error.code === "23505" && text.includes("sites_client_name_key")) {
    throw new MutationError("invalid", DUPLICATE_SITE, { name: DUPLICATE_SITE });
  }
  if (error.code === "23505" && text.includes("site_checkpoints_active_name_idx")) {
    throw new MutationError("invalid", DUPLICATE_CHECKPOINT, { name: DUPLICATE_CHECKPOINT });
  }
  if (error.code === "23514") {
    throw new MutationError("invalid", "Check the highlighted fields.");
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

const SITE_NOT_FOUND = "That site wasn't found.";
const CHECKPOINT_NOT_FOUND = "That checkpoint wasn't found.";

// ---------------------------------------------------------------------------
// Sites
// ---------------------------------------------------------------------------

export const createSiteSpec: MutationSpec<
  typeof createSiteSchema,
  { id: string; clientId: string }
> = {
  schema: createSiteSchema,
  area: "clients",
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("sites")
      .insert({
        organisation_id: organisationId,
        client_id: data.clientId,
        name: data.name,
        address: data.address,
        state: data.state,
        landmark: data.landmark,
      })
      .select("id, client_id")
      .single();
    if (error) {
      if (error.code === "23503") throw new MutationError("invalid", "That client wasn't found.");
      fromSiteDbError(error);
    }
    return { id: row.id, clientId: row.client_id ?? data.clientId };
  },
};

export function createSite(input: unknown) {
  return mutate(createSiteSpec, input);
}

/**
 * Adds one of the company's own offices (slice 6.11): a branch beside Head office, where staff
 * who don't work at a client's site are mapped. No client; the database refuses a contract,
 * post or headcount there (MLHO2 to MLHO4). Its address, geofence and checkpoints are then set
 * like any site's.
 */
export const createOfficeSpec: MutationSpec<typeof createOfficeSchema, { id: string }> = {
  schema: createOfficeSchema,
  area: "settings",
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: row, error } = await supabase
      .from("sites")
      .insert({
        organisation_id: organisationId,
        kind: "office",
        client_id: null,
        name: data.name,
        address: data.address,
        state: data.state,
        landmark: data.landmark,
      })
      .select("id")
      .single();
    if (error) fromSiteDbError(error);
    return { id: row.id };
  },
};

export function createOffice(input: unknown) {
  return mutate(createOfficeSpec, input);
}

export const updateSiteSpec: MutationSpec<
  typeof updateSiteSchema,
  { id: string; clientId: string | null }
> = {
  schema: updateSiteSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: row, error } = await supabase
      .from("sites")
      .update({
        name: data.name,
        address: data.address,
        state: data.state,
        landmark: data.landmark,
      })
      .eq("id", data.siteId)
      .eq("organisation_id", organisationId)
      .select("id, client_id")
      .maybeSingle();
    if (error) fromSiteDbError(error);
    if (!row) throw new MutationError("invalid", SITE_NOT_FOUND);
    return { id: row.id, clientId: row.client_id };
  },
};

export function updateSite(input: unknown) {
  return mutate(updateSiteSpec, input);
}

/**
 * Sets the geofence: a pin with a radius, or a drawn outline (the database takes the pin from
 * inside the outline). Coordinates go to the database as EWKT built from validated numbers.
 */
export const setGeofenceSpec: MutationSpec<
  typeof setGeofenceSchema,
  { id: string; clientId: string | null }
> = {
  schema: setGeofenceSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { shape } = data;
    const patch =
      shape.kind === "circle"
        ? { centre: pointEwkt(shape.centre), radius_m: shape.radiusM, boundary: null }
        : { centre: null, radius_m: shape.radiusM, boundary: polygonEwkt(shape.points) };
    const { data: row, error } = await supabase
      .from("sites")
      .update(patch)
      .eq("id", data.siteId)
      .eq("organisation_id", organisationId)
      .select("id, client_id")
      .maybeSingle();
    if (error) fromSiteDbError(error);
    if (!row) throw new MutationError("invalid", SITE_NOT_FOUND);
    return { id: row.id, clientId: row.client_id };
  },
};

export function setGeofence(input: unknown) {
  return mutate(setGeofenceSpec, input);
}

/** Archive or restore. Archived sites keep their checkpoints, assignments and history. */
export const setSiteStatusSpec: MutationSpec<
  typeof setSiteStatusSchema,
  { id: string; clientId: string | null }
> = {
  schema: setSiteStatusSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: row, error } = await supabase
      .from("sites")
      .update({ status: data.status })
      .eq("id", data.siteId)
      .eq("organisation_id", organisationId)
      .select("id, client_id")
      .maybeSingle();
    if (error) fromSiteDbError(error);
    if (!row) throw new MutationError("invalid", SITE_NOT_FOUND);
    return { id: row.id, clientId: row.client_id };
  },
};

export function setSiteStatus(input: unknown) {
  return mutate(setSiteStatusSpec, input);
}

// ---------------------------------------------------------------------------
// Checkpoints
// ---------------------------------------------------------------------------

/** Adds a checkpoint last in the site's round. The database makes its QR token. */
export const addCheckpointSpec: MutationSpec<typeof addCheckpointSchema, { id: string }> = {
  schema: addCheckpointSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: row, error } = await supabase
      .from("site_checkpoints")
      .insert({ organisation_id: organisationId, site_id: data.siteId, name: data.name })
      .select("id")
      .single();
    if (error) {
      if (error.code === "23503") throw new MutationError("invalid", SITE_NOT_FOUND);
      fromSiteDbError(error);
    }
    return { id: row.id };
  },
};

export function addCheckpoint(input: unknown) {
  return mutate(addCheckpointSpec, input);
}

export const renameCheckpointSpec: MutationSpec<typeof renameCheckpointSchema, { id: string }> = {
  schema: renameCheckpointSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: row, error } = await supabase
      .from("site_checkpoints")
      .update({ name: data.name })
      .eq("id", data.checkpointId)
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .select("id")
      .maybeSingle();
    if (error) fromSiteDbError(error);
    if (!row) throw new MutationError("invalid", CHECKPOINT_NOT_FOUND);
    return { id: row.id };
  },
};

export function renameCheckpoint(input: unknown) {
  return mutate(renameCheckpointSpec, input);
}

/** Moves a checkpoint one place in the round; the site's round is renumbered in one go. */
export const moveCheckpointSpec: MutationSpec<typeof moveCheckpointSchema, { moved: number }> = {
  schema: moveCheckpointSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: moved, error } = await supabase.rpc("move_site_checkpoint", {
      p_organisation_id: organisationId,
      p_checkpoint_id: data.checkpointId,
      p_direction: data.direction,
    });
    if (error) fromSiteDbError(error);
    return { moved: moved ?? 0 };
  },
};

export function moveCheckpoint(input: unknown) {
  return mutate(moveCheckpointSpec, input);
}

/** Retires a checkpoint for good: its code stops counting, and its history stays. */
export const retireCheckpointSpec: MutationSpec<typeof checkpointIdSchema, { id: string }> = {
  schema: checkpointIdSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { data: row, error } = await supabase
      .from("site_checkpoints")
      .update({ status: "retired" })
      .eq("id", data.checkpointId)
      .eq("organisation_id", organisationId)
      .eq("status", "active")
      .select("id")
      .maybeSingle();
    if (error) fromSiteDbError(error);
    if (!row) throw new MutationError("invalid", CHECKPOINT_NOT_FOUND);
    return { id: row.id };
  },
};

export function retireCheckpoint(input: unknown) {
  return mutate(retireCheckpointSpec, input);
}

/**
 * Gives a checkpoint a new QR code, so a printout that leaked or went missing stops working.
 * The database makes the token and logs `checkpoint.qr_rotated` without it; nothing returns it.
 */
export const rotateCheckpointQrSpec: MutationSpec<typeof checkpointIdSchema, { id: string }> = {
  schema: checkpointIdSchema,
  // CR.4: a client's site is Clients, an office is Settings (assertSiteArea in run).
  area: null,
  roles: SITE_EDITORS,
  run: async ({ supabase, organisationId, data, access, role }) => {
    await assertSiteArea({ supabase, organisationId, who: access ?? role }, data);
    const { error } = await supabase.rpc("rotate_checkpoint_qr", {
      p_organisation_id: organisationId,
      p_checkpoint_id: data.checkpointId,
    });
    if (error) fromSiteDbError(error);
    return { id: data.checkpointId };
  },
};

export function rotateCheckpointQr(input: unknown) {
  return mutate(rotateCheckpointQrSpec, input);
}
