import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { SendableAuditChannel } from "@/lib/audit-channel";
import { errorSummary } from "@/lib/observability/scrub";
import { PROFILE_PHOTO_NOTICE_VERSION } from "@/lib/profile-photo-notice";
import {
  MAX_PHOTO_BYTES,
  PHOTO_MIME,
  REMOVAL_REASON_MAX,
  REMOVAL_REASON_MIN,
  checkPhoto,
  type PhotoProblem,
} from "@/lib/profile-photos";
import type { ManagerRole } from "@/lib/roles";
import { MANAGER_PACKS } from "@/server/home/email-preference";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { deleteStoppedCardPhotos } from "./id-card-photos";

/**
 * Profile pictures (docs/PROFILE_PICTURES.md): reading, adding and removing them.
 *
 * - Reading: public.people_photos names the files for everyone on a page at once, as the reader
 *   (the policies follow who may read the person), and one Storage call signs them all for
 *   10 minutes. A failed read shows the drawn face or initials, never an error.
 * - Adding: only one's own. The database starts the picture (the notice, 10 a day, Lira refused)
 *   and names its file; the server checks and cleans the bytes (src/lib/profile-photos.ts) and
 *   uploads them with the secret key, because members have no write policy on the bucket; the
 *   person's own session then puts it on show, which ends the one before.
 * - Removing: one's own at any time; or somebody else's with a reason, by an owner, a super
 *   admin, an admin or HR.
 * - Files of ended pictures are deleted at once; the daily job deletes any that failed.
 *
 * Logs carry error names and codes only, never a path or a link.
 */

type Client = SupabaseClient<Database>;

export const PROFILE_PHOTOS_BUCKET = "profile-photos";
const SIGNED_SECONDS = 10 * 60;

/** Who may remove somebody else's picture. */
export const PHOTO_REMOVERS: readonly ManagerRole[] = ["owner", "super_admin", "admin", "hr"];

export interface PeoplePhotos {
  /** By employee record id: a short-lived link. */
  workers: ReadonlyMap<string, string>;
  /** By team membership id. */
  members: ReadonlyMap<string, string>;
}

export const NO_PHOTOS: PeoplePhotos = { workers: new Map(), members: new Map() };

/** The pictures of these people that the reader may see, signed in one call. */
export async function loadPeoplePhotos(
  supabase: Client,
  organisationId: string,
  people: { workerIds?: readonly string[]; membershipIds?: readonly string[] },
): Promise<PeoplePhotos> {
  const workerIds = [...new Set(people.workerIds ?? [])];
  const membershipIds = [...new Set(people.membershipIds ?? [])];
  if (workerIds.length + membershipIds.length === 0) return NO_PHOTOS;
  try {
    const { data, error } = await supabase.rpc("people_photos", {
      p_organisation_id: organisationId,
      p_worker_ids: workerIds,
      p_membership_ids: membershipIds,
    });
    if (error) throw error;
    // The generated types say never null; a row names a record, a membership or both.
    const rows = (data ?? []) as {
      worker_id: string | null;
      membership_id: string | null;
      storage_path: string;
    }[];
    const links = await signPaths(
      supabase,
      rows.map((row) => row.storage_path),
    );
    const workers = new Map<string, string>();
    const members = new Map<string, string>();
    for (const row of rows) {
      const link = links.get(row.storage_path);
      if (!link) continue;
      if (row.worker_id) workers.set(row.worker_id, link);
      if (row.membership_id) members.set(row.membership_id, link);
    }
    return { workers, members };
  } catch (error) {
    console.error("people.photos_read_failed:", errorSummary(error));
    return NO_PHOTOS;
  }
}

async function signPaths(supabase: Client, paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths)];
  if (unique.length === 0) return new Map();
  const { data, error } = await supabase.storage
    .from(PROFILE_PHOTOS_BUCKET)
    .createSignedUrls(unique, SIGNED_SECONDS);
  if (error) throw error;
  return new Map(data.flatMap((d) => (d.path && d.signedUrl ? [[d.path, d.signedUrl]] : [])));
}

/** Short-lived links to these pictures, by path. A failure leaves none, as for a list. */
export async function signPhotoLinks(
  supabase: Client,
  paths: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  try {
    return await signPaths(supabase, [...paths]);
  } catch (error) {
    console.error("people.photos_read_failed:", errorSummary(error));
    return new Map();
  }
}

export interface MyPhoto {
  url: string | null;
  noticeRead: boolean;
  /** Set when an owner, admin or HR took the last one down. */
  removedByCompany: { at: string; reason: string } | null;
}

/** The signed-in person's own picture in this company. */
export async function loadMyPhoto(supabase: Client, organisationId: string): Promise<MyPhoto> {
  const { data, error } = await supabase.rpc("my_profile_photo", {
    p_organisation_id: organisationId,
    p_version: PROFILE_PHOTO_NOTICE_VERSION,
  });
  if (error) {
    console.error("people.my_photo_read_failed:", errorSummary(error));
    return { url: null, noticeRead: false, removedByCompany: null };
  }
  const row = data[0] as
    | {
        storage_path: string | null;
        notice_read_at: string | null;
        removed_by_company_at: string | null;
        removed_reason: string | null;
      }
    | undefined;
  let url: string | null = null;
  if (row?.storage_path) {
    try {
      url = (await signPaths(supabase, [row.storage_path])).get(row.storage_path) ?? null;
    } catch (signError) {
      console.error("people.my_photo_read_failed:", errorSummary(signError));
    }
  }
  return {
    url,
    noticeRead: Boolean(row?.notice_read_at),
    removedByCompany:
      row?.removed_by_company_at && row.removed_reason
        ? { at: row.removed_by_company_at, reason: row.removed_reason }
        : null,
  };
}

/** Whose own picture it is: the session's client and company. */
export interface PhotoContext {
  supabase: Client;
  organisationId: string;
  channel?: SendableAuditChannel;
}

const refused = (message: string) => new MutationError("invalid", message);
const dbError = (what: string, error: { code?: string }) =>
  new Error(`Could not ${what} (${error.code ?? "unknown"})`, { cause: error });

export async function readPhotoNotice(ctx: PhotoContext): Promise<void> {
  const { error } = await ctx.supabase.rpc("read_profile_photo_notice", {
    p_organisation_id: ctx.organisationId,
    p_version: PROFILE_PHOTO_NOTICE_VERSION,
  });
  if (error) throw dbError("record the notice", error);
}

const PROBLEMS: Record<PhotoProblem, string> = {
  empty: "Choose a picture.",
  too_big: "That picture is too big. Choose it again.",
  not_image: "That file isn't a picture we can use. Choose a JPEG, PNG or WebP.",
  wrong_size: "That picture is the wrong size. Choose it again.",
};

/** The square the browser made, checked and cleaned (also HR's picture for an ID card). */
export async function readPhotoFile(file: unknown) {
  if (!(file instanceof Blob)) throw refused(PROBLEMS.empty);
  // The size first, so a large file is never read into memory.
  if (file.size > MAX_PHOTO_BYTES) throw refused(PROBLEMS.too_big);
  const photo = checkPhoto(new Uint8Array(await file.arrayBuffer()));
  if (!photo.ok) throw refused(PROBLEMS[photo.problem]);
  return photo;
}

/** Checks, stores and shows one's own new picture. `file` is the square the browser made. */
export async function saveMyPhoto(ctx: PhotoContext, file: unknown): Promise<void> {
  const photo = await readPhotoFile(file);
  const begun = await ctx.supabase.rpc("begin_profile_photo", {
    p_organisation_id: ctx.organisationId,
    p_file_ext: photo.ext,
    p_version: PROFILE_PHOTO_NOTICE_VERSION,
  });
  if (begun.error) throw dbError("start the picture", begun.error);
  const started = begun.data[0];
  if (!started) throw new Error("The picture was not started");

  const admin = createAdminSupabase({ channel: ctx.channel });
  const bucket = admin.storage.from(PROFILE_PHOTOS_BUCKET);
  const upload = await bucket.upload(started.storage_path, photo.bytes, {
    contentType: PHOTO_MIME[photo.ext],
    upsert: false,
    // No longer than its link: a removed picture must not live on in a browser or a cache.
    cacheControl: String(SIGNED_SECONDS),
  });
  if (upload.error) throw new Error("Could not store the picture", { cause: upload.error });
  const shown = await ctx.supabase.rpc("finish_profile_photo", {
    p_organisation_id: ctx.organisationId,
    p_photo_id: started.photo_id,
  });
  if (shown.error) {
    // Never shown: the file goes now, and the daily job closes the row.
    await bucket.remove([started.storage_path]);
    throw dbError("show the picture", shown.error);
  }
  await deletePhotoFiles(shown.data);
}

export async function removeMyPhoto(ctx: PhotoContext): Promise<void> {
  const { data, error } = await ctx.supabase.rpc("remove_my_profile_photo", {
    p_organisation_id: ctx.organisationId,
  });
  if (error) throw dbError("remove the picture", error);
  await deletePhotoFiles(data);
  // An ID card made from it stopped with it (docs/ID_CARDS.md).
  await deleteStoppedCardPhotos();
}

/**
 * Deletes ended pictures' files and stamps their rows. The database chose them, so a failure here
 * leaves nothing on show: the daily job tries again.
 */
export async function deletePhotoFiles(
  photos: readonly { photo_id: string; storage_path: string }[],
): Promise<boolean> {
  if (photos.length === 0) return true;
  try {
    const admin = createAdminSupabase();
    const removed = await admin.storage
      .from(PROFILE_PHOTOS_BUCKET)
      .remove(photos.map((p) => p.storage_path));
    if (removed.error) throw removed.error;
    const stamped = await admin.rpc("profile_photo_files_deleted", {
      p_photo_ids: photos.map((p) => p.photo_id),
    });
    if (stamped.error) throw stamped.error;
    return true;
  } catch (error) {
    console.error("people.photo_delete_failed:", errorSummary(error));
    return false;
  }
}

const PASS = 500;
const MAX_PASSES = 10;

/**
 * The daily job: hides nothing itself (a leaver's picture stops showing by the policies), marks
 * since when, ends pictures unseen for 30 days and uploads never finished, and deletes the files.
 */
export async function runProfilePhotoSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("sweep_profile_photos", { p_limit: PASS });
    if (error) throw dbError("list profile pictures to delete", error);
    if (data.length === 0) break;
    if (!(await deletePhotoFiles(data))) throw new Error("Could not delete profile pictures");
    deleted += data.length;
    if (data.length < PASS) break;
  }
  return { deleted };
}

// ---------------------------------------------------------------------------------------------
// The manager app's changes, each through mutate()
// ---------------------------------------------------------------------------------------------

const nothing = z.object({});

export const readPhotoNoticeSpec = {
  area: null,
  schema: nothing,
  roles: MANAGER_PACKS,
  run: ({ supabase, organisationId }) => readPhotoNotice({ supabase, organisationId }),
} satisfies MutationSpec<typeof nothing, void>;

export const photoFileSchema = z.object({ photo: z.unknown() });

export const saveMyPhotoSpec = {
  area: null,
  schema: photoFileSchema,
  roles: MANAGER_PACKS,
  run: ({ supabase, organisationId, data }) =>
    saveMyPhoto({ supabase, organisationId }, data.photo),
} satisfies MutationSpec<typeof photoFileSchema, void>;

export const removeMyPhotoSpec = {
  area: null,
  schema: nothing,
  roles: MANAGER_PACKS,
  run: ({ supabase, organisationId }) => removeMyPhoto({ supabase, organisationId }),
} satisfies MutationSpec<typeof nothing, void>;

const reasonSchema = z
  .string({ error: "Say why, in a few words." })
  .trim()
  .min(REMOVAL_REASON_MIN, "Say why, in a few words.")
  .max(REMOVAL_REASON_MAX, `Keep it to ${REMOVAL_REASON_MAX} characters.`);

const workerPhotoSchema = z.object({ workerId: z.uuid(), reason: reasonSchema });
const memberPhotoSchema = z.object({ membershipId: z.uuid(), reason: reasonSchema });

/** An employee's picture, from their page. */
export const removeWorkerPhotoSpec = {
  area: "people",
  schema: workerPhotoSchema,
  roles: PHOTO_REMOVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: ended, error } = await supabase.rpc("remove_profile_photo", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_reason: data.reason,
    });
    if (error) throw dbError("remove the picture", error);
    await deletePhotoFiles(ended);
    await deleteStoppedCardPhotos();
  },
} satisfies MutationSpec<typeof workerPhotoSchema, void>;

/** A manager's picture, from Settings > Team. */
export const removeMemberPhotoSpec = {
  area: "settings",
  schema: memberPhotoSchema,
  roles: PHOTO_REMOVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: ended, error } = await supabase.rpc("remove_profile_photo", {
      p_organisation_id: organisationId,
      p_membership_id: data.membershipId,
      p_reason: data.reason,
    });
    if (error) throw dbError("remove the picture", error);
    await deletePhotoFiles(ended);
    await deleteStoppedCardPhotos();
  },
} satisfies MutationSpec<typeof memberPhotoSchema, void>;
