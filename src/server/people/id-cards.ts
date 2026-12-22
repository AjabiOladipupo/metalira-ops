import "server-only";

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { formatDate } from "@/lib/dates";
import {
  CARDS_AT_ONCE,
  CARD_CODE,
  type IdCardFace,
  type IdCardState,
  type IdCardStop,
  type MyIdCard,
} from "@/lib/id-cards";
import { ID_CARD_NOTICE_VERSION } from "@/lib/id-card-notice";
import { PHOTO_MIME, sniffPhoto } from "@/lib/profile-photos";
import { textOn } from "@/lib/pdf-theme";
import { refusalText } from "@/lib/refusals";
import type { ManagerRole } from "@/lib/roles";
import { MANAGER_PACKS } from "@/server/home/email-preference";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { ORG_ASSETS_BUCKET } from "@/server/identity/company";
import { PII_KEY_VERSION } from "@/server/crypto/pii";
import { loadDocumentStyle } from "@/server/pdf/document-style";
import { loadLogoPng } from "@/server/pdf/logo";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { cardCode, codeHashHex, codeSquares, issuedCode } from "./id-card-code";
import { ID_CARD_PHOTOS_BUCKET, deleteStoppedCardPhotos } from "./id-card-photos";
import { PROFILE_PHOTOS_BUCKET, readPhotoFile, type PhotoContext } from "./profile-photos";

/**
 * Employee ID cards (docs/ID_CARDS.md): the switch, the notice, making and stopping cards, and
 * reading them for the person page, the phone and My time. The public check is id-card-check.ts.
 *
 * - The database decides everything (private.issue_id_card, private.stop_id_card); this file puts
 *   the picture's copy in place first, because members have no write policy on the bucket.
 * - A card's words and picture are the ones it was made with. Only the company's name, logo,
 *   colour, address and phone are today's.
 * - Logs carry error names and codes only, never a code, a path or a name.
 */

type Client = SupabaseClient<Database>;

/** Who makes, replaces, renews, ends and downloads cards (owner's decision 2). */
export const ID_CARD_MAKERS: readonly ManagerRole[] = ["owner", "super_admin", "hr"];
export const ID_CARD_READERS: readonly ManagerRole[] = ["owner", "super_admin", "admin", "hr"];
export const ID_CARD_SWITCHERS: readonly ManagerRole[] = ["owner", "super_admin"];

const dbError = (what: string, error: { code?: string }) =>
  new Error(`Could not ${what} (${error.code ?? "unknown"})`, { cause: error });
const refused = (code: string) =>
  new MutationError("invalid", refusalText(code) ?? "The card was not made.");

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export async function idCardsOn(supabase: Client, organisationId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("id_card_settings")
    .select("enabled")
    .eq("organisation_id", organisationId)
    .order("set_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw dbError("read whether ID cards are on", error);
  return data?.enabled ?? false;
}

export interface CardPerson {
  workerId: string;
  state: IdCardState;
  /** The viewer's own record. */
  own: boolean;
  name: string;
  staffId: string;
  jobTitle: string | null;
  departmentId: string | null;
  departmentName: string | null;
  photoId: string | null;
  photoPath: string | null;
  /** Read in the app, or HR recorded giving it. */
  notice: { at: string; source: "app" | "given" } | null;
  /** They had a picture removed: HR gives the notice again before adding one for the card. */
  noticeAgain: boolean;
  cardId: string | null;
  cardValidUntil: string | null;
  detailsChanged: boolean;
  pictureChanged: boolean;
}

const PAGE = 1000;

/** Everyone who works here, or just these people, and what each card needs. */
export async function loadCardPeople(
  supabase: Client,
  organisationId: string,
  workerIds?: readonly string[],
): Promise<CardPerson[]> {
  const people: CardPerson[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .rpc("id_card_people", {
        p_organisation_id: organisationId,
        p_version: ID_CARD_NOTICE_VERSION,
        ...(workerIds ? { p_worker_ids: [...workerIds] } : {}),
      })
      .range(from, from + PAGE - 1);
    if (error) throw dbError("read who can have an ID card", error);
    // The generated types say never null.
    for (const row of data as (Omit<(typeof data)[number], never> & {
      job_title: string | null;
      department_id: string | null;
      department_name: string | null;
      photo_id: string | null;
      photo_path: string | null;
      notice_read_at: string | null;
      notice_source: string | null;
      card_id: string | null;
      card_valid_until: string | null;
    })[]) {
      people.push({
        workerId: row.worker_id,
        state: row.state as IdCardState,
        own: row.own,
        name: row.full_name,
        staffId: row.staff_id,
        jobTitle: row.job_title,
        departmentId: row.department_id,
        departmentName: row.department_name,
        photoId: row.photo_id,
        photoPath: row.photo_path,
        notice: row.notice_read_at
          ? { at: row.notice_read_at, source: row.notice_source === "given" ? "given" : "app" }
          : null,
        noticeAgain: row.notice_again,
        cardId: row.card_id,
        cardValidUntil: row.card_valid_until,
        detailsChanged: row.details_changed,
        pictureChanged: row.picture_changed,
      });
    }
    if (data.length < PAGE) return people;
  }
}

/** The company's side of every card: its name, logo, colour, address and phone today. */
export interface CardCompany {
  name: string;
  logo: string | null;
  main: string;
  ink: string;
  address: string | null;
  phone: string | null;
}

export async function loadCardCompany(
  supabase: Client,
  organisationId: string,
  /** A PDF prints only a real PNG: anything else leaves the company's first letter. */
  use: "screen" | "pdf" = "screen",
): Promise<CardCompany> {
  const [company, style] = await Promise.all([
    supabase
      .from("organisations")
      .select("name, trading_name, address, phone, logo_path")
      .eq("id", organisationId)
      .single(),
    loadDocumentStyle(supabase, organisationId),
  ]);
  if (company.error) throw dbError("read the company", company.error);
  const org = company.data;
  const png = use === "pdf" ? await loadLogoPng(createAdminSupabase(), org.logo_path) : null;
  return {
    name: org.trading_name ?? org.name,
    // A logo that doesn't load leaves the company's first letter.
    logo:
      use === "pdf"
        ? png && `data:image/png;base64,${Buffer.from(png).toString("base64")}`
        : org.logo_path
          ? await fileData(createAdminSupabase(), ORG_ASSETS_BUCKET, org.logo_path)
          : null,
    main: style.main,
    ink: textOn(style.main).ink,
    address: org.address,
    phone: org.phone,
  };
}

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** A stored picture as a data address, or null when it isn't there or isn't a picture inside. */
export async function fileData(
  client: Client,
  bucket: string,
  path: string,
): Promise<string | null> {
  const type = MIME[path.split(".").at(-1)?.toLowerCase() ?? ""];
  if (!type) return null;
  try {
    const { data, error } = await client.storage.from(bucket).download(path);
    if (error) return null;
    const bytes = new Uint8Array(await data.arrayBuffer());
    const inside = sniffPhoto(bytes);
    if (type !== MIME.svg && (!inside || PHOTO_MIME[inside] !== type)) return null;
    return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
  } catch {
    return null;
  }
}

/** The columns a printed card needs, read with the secret key once the reader's rights are checked. */
const CARD_COLUMNS =
  "id, organisation_id, worker_id, card_number, full_name, job_title, department_name, staff_id, issued_on, valid_until, photo_path, code_hash, code_key_version" as const;

export interface PrintableCard {
  id: string;
  workerId: string;
  face: IdCardFace;
}

/**
 * The faces of these cards, in the order asked. `supabase` is the reader's own client: a card it
 * can't read is left out, so the ids may come from anywhere. The code's hash and the pictures are
 * then read by the server. `codes`: a working code is given only to the person themselves and to
 * someone who may make cards; an admin sees the card without it (security review L3).
 */
export async function loadCardFaces(
  supabase: Client,
  organisationId: string,
  cardIds: readonly string[],
  codes: "with codes" | "no codes",
  company?: CardCompany,
): Promise<PrintableCard[]> {
  if (cardIds.length === 0) return [];
  const mine = await supabase
    .from("id_cards")
    .select("id")
    .eq("organisation_id", organisationId)
    .in("id", [...cardIds]);
  if (mine.error) throw dbError("read the ID cards", mine.error);
  if (mine.data.length === 0) return [];
  const admin = createAdminSupabase();
  const [rows, from] = await Promise.all([
    admin
      .from("id_cards")
      .select(CARD_COLUMNS)
      .eq("organisation_id", organisationId)
      .in(
        "id",
        mine.data.map((c) => c.id),
      ),
    company ?? loadCardCompany(supabase, organisationId),
  ]);
  if (rows.error) throw dbError("read the ID cards", rows.error);
  const cards = new Map(
    await Promise.all(
      rows.data.map(async (card): Promise<[string, PrintableCard]> => {
        const code = codes === "with codes" ? issuedCode(card) : null;
        return [
          card.id,
          {
            id: card.id,
            workerId: card.worker_id,
            face: {
              companyName: from.name,
              logo: from.logo,
              main: from.main,
              ink: from.ink,
              address: from.address,
              phone: from.phone,
              photo: await fileData(admin, ID_CARD_PHOTOS_BUCKET, card.photo_path),
              fullName: card.full_name,
              jobTitle: card.job_title,
              department: card.department_name,
              staffId: card.staff_id,
              issued: formatDate(card.issued_on),
              validUntil: formatDate(card.valid_until),
              code: code && CARD_CODE.test(code) ? codeSquares(code) : null,
            },
          },
        ];
      }),
    ),
  );
  return cardIds.flatMap((id) => cards.get(id) ?? []);
}

export interface CardHistoryRow {
  id: string;
  number: number;
  issuedOn: string;
  validUntil: string;
  confirmedBy: string | null;
  /** HR took this picture for the card only. */
  hrPicture: boolean;
  confirmedAt: string;
  selfConfirmed: boolean;
  works: boolean;
  /** When it was last put in a file to print. */
  printedAt: string | null;
  replacesId: string | null;
  stop: { kind: IdCardStop; at: string; keepUntil: string | null; reason: string | null } | null;
}

/** One person's cards, newest first, with who confirmed each picture and what stopped it. */
export async function loadCardHistory(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<CardHistoryRow[]> {
  const [cards, events] = await Promise.all([
    supabase
      .from("id_cards")
      .select(
        "id, card_number, issued_on, valid_until, photo_source, photo_confirmed_by, self_confirmed, created_at, replaces_card_id",
      )
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("card_number", { ascending: false })
      .limit(20),
    supabase
      .from("id_card_events")
      .select("card_id, kind, at, keep_until, reason")
      .eq("organisation_id", organisationId)
      .eq("worker_id", workerId)
      .order("at", { ascending: false })
      .limit(100),
  ]);
  if (cards.error) throw dbError("read the ID cards", cards.error);
  if (events.error) throw dbError("read the ID cards", events.error);
  if (cards.data.length === 0) return [];
  const [working, printed, names] = await Promise.all([
    supabase.rpc("id_cards_working", {
      p_organisation_id: organisationId,
      p_card_ids: cards.data.map((c) => c.id),
    }),
    supabase.rpc("id_cards_printed", {
      p_organisation_id: organisationId,
      p_card_ids: cards.data.map((c) => c.id),
    }),
    supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", [...new Set(cards.data.map((c) => c.photo_confirmed_by))]),
  ]);
  if (working.error) throw dbError("read the ID cards", working.error);
  if (printed.error) throw dbError("read when the cards were printed", printed.error);
  const printedAt = new Map(printed.data.map((p) => [p.card_id, p.printed_at]));
  const works = new Map(working.data.map((w) => [w.card_id, w.works]));
  const nameOf = new Map((names.data ?? []).map((p) => [p.user_id, p.full_name]));
  return cards.data.map((c) => {
    const own = events.data.filter((e) => e.card_id === c.id);
    // What stopped it for good, else the newest (an older card inside its 14 days).
    const stop = own.find((e) => e.keep_until === null) ?? own[0];
    return {
      id: c.id,
      number: c.card_number,
      issuedOn: c.issued_on,
      validUntil: c.valid_until,
      confirmedBy: nameOf.get(c.photo_confirmed_by) ?? null,
      hrPicture: c.photo_source === "card",
      confirmedAt: c.created_at,
      selfConfirmed: c.self_confirmed,
      works: works.get(c.id) ?? false,
      printedAt: printedAt.get(c.id) ?? null,
      replacesId: c.replaces_card_id,
      stop: stop
        ? {
            kind: stop.kind as IdCardStop,
            at: stop.at,
            keepUntil: stop.keep_until,
            reason: stop.reason,
          }
        : null,
    };
  });
}

/** The signed-in person's own card. Null when their login has no employee record. */
export async function loadMyIdCard(
  supabase: Client,
  organisationId: string,
): Promise<MyIdCard | null> {
  const { data, error } = await supabase.rpc("my_id_card", {
    p_organisation_id: organisationId,
    p_version: ID_CARD_NOTICE_VERSION,
  });
  if (error) throw dbError("read your ID card", error);
  const row = data[0] as
    | {
        enabled: boolean;
        notice_read_at: string | null;
        has_picture: boolean;
        card_id: string | null;
        works: boolean;
        valid_until: string | null;
        stopped_kind: string | null;
        photo_source: string | null;
        notice_source: string | null;
      }
    | undefined;
  if (!row) return null;
  const [cards, company] = await Promise.all([
    row.enabled && row.card_id && row.works
      ? loadCardFaces(supabase, organisationId, [row.card_id], "with codes")
      : [],
    supabase.from("organisations").select("timezone").eq("id", organisationId).maybeSingle(),
  ]);
  return {
    enabled: row.enabled,
    noticeRead: Boolean(row.notice_read_at),
    noticeGivenAt: row.notice_source === "given" ? row.notice_read_at : null,
    hasPicture: row.has_picture,
    card:
      row.card_id && row.valid_until
        ? {
            id: row.card_id,
            works: row.works,
            validUntil: row.valid_until,
            stopped: row.stopped_kind as IdCardStop | null,
            hrPicture: row.photo_source === "card",
          }
        : null,
    face: cards[0]?.face ?? null,
    timeZone: company.data?.timezone ?? "Africa/Lagos",
  };
}

// ---------------------------------------------------------------------------------------------
// Changing
// ---------------------------------------------------------------------------------------------

export async function readIdCardNotice(ctx: PhotoContext): Promise<void> {
  const { error } = await ctx.supabase.rpc("read_id_card_notice", {
    p_organisation_id: ctx.organisationId,
    p_version: ID_CARD_NOTICE_VERSION,
  });
  if (error) throw dbError("record the notice", error);
}

export async function removeMyIdCardPicture(ctx: PhotoContext): Promise<void> {
  const { error } = await ctx.supabase.rpc("remove_my_id_card_picture", {
    p_organisation_id: ctx.organisationId,
  });
  if (error) throw dbError("remove the picture", error);
  await deleteStoppedCardPhotos();
}

/**
 * Which picture goes on a card:
 * - `profile`: a copy of the profile picture the person making the card looked at;
 * - `new`: one HR just took, for the card only, checked and cleaned as profile pictures are;
 * - `same`: a copy of the one on the card being replaced, when HR took that one.
 */
type CardPicture =
  { from: "profile"; photoId: string } | { from: "new"; file: Blob } | { from: "same" };

interface NewCard {
  workerId: string;
  picture: CardPicture;
  replaces?: { cardId: string; kind: "replaced" | "renewed"; reason: string; keepOld: boolean };
}

/** WebP: a picture saved before the app kept them as JPEG. A PDF can't hold one. */
const cannotPrint = () =>
  new MutationError(
    "invalid",
    "This picture is in a format that can't be printed on a card. Ask them to add it again.",
  );

/** Puts the picture in the card's own place, then the database makes the card or refuses. */
async function makeCard(
  { supabase, organisationId }: PhotoContext,
  person: CardPerson | undefined,
  { workerId, picture, replaces }: NewCard,
): Promise<void> {
  if (!person) throw refused("MLID8");
  const storage = createAdminSupabase().storage;
  const cards = storage.from(ID_CARD_PHOTOS_BUCKET);
  const id = randomUUID();
  let ext: string;
  if (picture.from === "new") {
    const photo = await readPhotoFile(picture.file);
    ext = photo.ext;
    if (ext === "webp") throw cannotPrint();
    const saved = await cards.upload(`${organisationId}/${id}.${ext}`, photo.bytes, {
      contentType: PHOTO_MIME[photo.ext],
      upsert: false,
    });
    if (saved.error) throw new Error("Could not store the picture", { cause: saved.error });
  } else {
    let from = person.photoPath;
    if (picture.from === "same") {
      const old = await supabase
        .from("id_cards")
        .select("photo_path")
        .eq("organisation_id", organisationId)
        .eq("worker_id", workerId)
        .eq("id", replaces?.cardId ?? id)
        .eq("photo_source", "card")
        .maybeSingle();
      if (old.error) throw dbError("read the ID card", old.error);
      from = old.data?.photo_path ?? null;
    } else if (person.photoId && person.photoId !== picture.photoId) {
      throw refused("MLIDB");
    }
    if (!from) throw refused("MLID4");
    ext = from.split(".").at(-1)!;
    if (ext === "webp") throw cannotPrint();
    const copied = await storage
      .from(picture.from === "same" ? ID_CARD_PHOTOS_BUCKET : PROFILE_PHOTOS_BUCKET)
      .copy(from, `${organisationId}/${id}.${ext}`, { destinationBucket: ID_CARD_PHOTOS_BUCKET });
    if (copied.error) throw new Error("Could not copy the picture", { cause: copied.error });
  }
  const { error } = await supabase.rpc("issue_id_card", {
    p_organisation_id: organisationId,
    p_worker_id: workerId,
    p_card_id: id,
    p_code_hash: codeHashHex(cardCode(id)),
    p_code_key_version: PII_KEY_VERSION,
    p_version: ID_CARD_NOTICE_VERSION,
    p_photo_source: picture.from === "profile" ? "profile" : "card",
    p_photo_ext: ext,
    ...(picture.from === "profile" ? { p_photo_id: picture.photoId } : {}),
    ...(replaces
      ? {
          p_replaces: replaces.cardId,
          p_kind: replaces.kind,
          p_reason: replaces.reason,
          p_keep_old: replaces.keepOld,
        }
      : {}),
  });
  if (error) {
    // No card: its picture goes now, and the daily job takes any that stays.
    await cards.remove([`${organisationId}/${id}.${ext}`]);
    throw dbError("make the ID card", error);
  }
}

const nothing = z.object({});

export const readIdCardNoticeSpec = {
  area: null,
  schema: nothing,
  roles: MANAGER_PACKS,
  run: ({ supabase, organisationId }) => readIdCardNotice({ supabase, organisationId }),
} satisfies MutationSpec<typeof nothing, void>;

const switchSchema = z.object({ enabled: z.enum(["on", "off"]) });

export const setIdCardsSpec = {
  area: "settings",
  schema: switchSchema,
  roles: ID_CARD_SWITCHERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_id_cards_enabled", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled === "on",
    });
    if (error) throw dbError("turn ID cards on or off", error);
  },
} satisfies MutationSpec<typeof switchSchema, void>;

const CONFIRM = "Look at the picture and tick the box first.";
const reason = z.string().trim().max(200, "Keep it to 200 characters.");

const pictureFields = {
  /** The profile picture they looked at. Without one, HR's picture for the card. */
  photoId: z.uuid().optional(),
  photo: z.unknown(),
  confirmed: z.literal("on", { error: CONFIRM }),
};

function pictureOf(
  data: { photoId?: string | undefined; photo?: unknown },
  same = false,
): CardPicture {
  if (data.photoId) return { from: "profile", photoId: data.photoId };
  if (data.photo instanceof Blob && data.photo.size > 0) return { from: "new", file: data.photo };
  if (same) return { from: "same" };
  throw new MutationError("invalid", "Take or choose their picture first.");
}

export const makeIdCardSchema = z.object({ workerId: z.uuid(), ...pictureFields });

/** A person's first card, or one after a lost, ended or expired card. */
export const makeIdCardSpec = {
  area: "people",
  schema: makeIdCardSchema,
  roles: ID_CARD_MAKERS,
  run: async ({ supabase, organisationId, data }) => {
    const [person] = await loadCardPeople(supabase, organisationId, [data.workerId]);
    await makeCard({ supabase, organisationId }, person, {
      workerId: data.workerId,
      picture: pictureOf(data),
    });
  },
} satisfies MutationSpec<typeof makeIdCardSchema, void>;

export const replaceIdCardSchema = z.object({
  workerId: z.uuid(),
  ...pictureFields,
  cardId: z.uuid(),
  kind: z.enum(["replaced", "renewed"]),
  reason: reason.default(""),
  keepOld: z.literal("on").optional(),
});

export const replaceIdCardSpec = {
  area: "people",
  schema: replaceIdCardSchema,
  roles: ID_CARD_MAKERS,
  run: async ({ supabase, organisationId, data }) => {
    const [person] = await loadCardPeople(supabase, organisationId, [data.workerId]);
    await makeCard({ supabase, organisationId }, person, {
      workerId: data.workerId,
      picture: pictureOf(data, true),
      replaces: {
        cardId: data.cardId,
        kind: data.kind,
        reason: data.reason,
        keepOld: data.keepOld === "on",
      },
    });
    await deleteStoppedCardPhotos();
  },
} satisfies MutationSpec<typeof replaceIdCardSchema, void>;

const giveNoticeSchema = z.object({
  workerId: z.uuid(),
  given: z.literal("on", { error: "Give them the notice, then tick the box." }),
});

/** HR records that they gave somebody the notice, for staff who don't use the app. */
export const giveIdCardNoticeSpec = {
  area: "people",
  schema: giveNoticeSchema,
  roles: ID_CARD_MAKERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("record_id_card_notice_given", {
      p_organisation_id: organisationId,
      p_worker_id: data.workerId,
      p_version: ID_CARD_NOTICE_VERSION,
    });
    if (error) throw dbError("record the notice", error);
  },
} satisfies MutationSpec<typeof giveNoticeSchema, void>;

export const removeMyIdCardPictureSpec = {
  area: null,
  schema: nothing,
  roles: MANAGER_PACKS,
  run: ({ supabase, organisationId }) => removeMyIdCardPicture({ supabase, organisationId }),
} satisfies MutationSpec<typeof nothing, void>;

export const stopIdCardSchema = z.object({
  cardId: z.uuid(),
  kind: z.enum(["lost", "ended", "photo_removed"]),
  reason: reason.min(3, "Say why, in a few words."),
});

export const stopIdCardSpec = {
  area: "people",
  schema: stopIdCardSchema,
  roles: ID_CARD_MAKERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("stop_id_card", {
      p_organisation_id: organisationId,
      p_card_id: data.cardId,
      p_kind: data.kind,
      p_reason: data.reason,
    });
    if (error) throw dbError("stop the ID card", error);
    await deleteStoppedCardPhotos();
  },
} satisfies MutationSpec<typeof stopIdCardSchema, void>;

export const makeIdCardsSchema = z.object({
  people: z
    .array(z.object({ workerId: z.uuid(), photoId: z.uuid() }))
    .min(1, "Tick the people whose pictures you have checked.")
    .max(CARDS_AT_ONCE, `Make up to ${CARDS_AT_ONCE} at a time.`)
    .refine(
      (rows) => new Set(rows.map((r) => r.workerId)).size === rows.length,
      "Tick each person once.",
    ),
});

export interface MadeCards {
  made: number;
  /** People whose card wasn't made, and why. */
  left: { name: string; error: unknown }[];
}

/** One card for each ticked person. Each stands alone: one refused card stops no other. */
export const makeIdCardsSpec = {
  area: "people",
  schema: makeIdCardsSchema,
  roles: ID_CARD_MAKERS,
  run: async ({ supabase, organisationId, data }): Promise<MadeCards> => {
    const found = new Map(
      (
        await loadCardPeople(
          supabase,
          organisationId,
          data.people.map((p) => p.workerId),
        )
      ).map((p) => [p.workerId, p]),
    );
    const left: MadeCards["left"] = [];
    let made = 0;
    const queue = [...data.people];
    const work = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const person = found.get(next.workerId);
        try {
          await makeCard({ supabase, organisationId }, person, {
            workerId: next.workerId,
            picture: { from: "profile", photoId: next.photoId },
          });
          made += 1;
        } catch (error) {
          left.push({ name: person?.name ?? "Someone who has left", error });
        }
      }
    };
    await Promise.all(Array.from({ length: 5 }, work));
    return { made, left };
  },
} satisfies MutationSpec<typeof makeIdCardsSchema, MadeCards>;
