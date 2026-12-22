import "server-only";

import { createHmac } from "node:crypto";

import { formatDate } from "@/lib/dates";
import { CARD_CODE } from "@/lib/id-cards";
import { errorSummary } from "@/lib/observability/scrub";
import { derivePiiSubkey } from "@/server/crypto/pii";
import { ORG_ASSETS_BUCKET } from "@/server/identity/company";
import { createAdminSupabase } from "@/server/supabase/admin";

import { codeHashHex } from "./id-card-code";
import { ID_CARD_PHOTOS_BUCKET } from "./id-card-photos";
import { fileData } from "./id-cards";

/**
 * The public check of an ID card (docs/ID_CARDS.md "The public page"): the one place somebody
 * with no login reads anything about an employee.
 *
 * - `invalid` is the one answer for a code nobody has and for every card that doesn't work: no
 *   name, no company, no reason, so it never tells a stranger that someone left.
 * - `unavailable` is for our own trouble and for the limits: never "valid", never "not valid".
 * - The picture is sent inside the page, so it has no address that outlives the card.
 * - Nothing about the visitor is kept but a keyed hash of their address, for a day.
 */

export type CardCheck =
  | { state: "invalid" }
  | { state: "unavailable" }
  | {
      state: "valid";
      companyName: string;
      companyPhone: string | null;
      logo: string | null;
      photo: string;
      name: string;
      jobTitle: string;
      staffId: string;
      validUntil: string;
      timeZone: string;
    };

/** The visitor's address as a keyed hash. Null without the platform's address for them. */
function addressKey(ip: string | null): string | null {
  const address = ip ?? (process.env.VERCEL ? null : "local");
  if (!address) return null;
  return createHmac("sha256", derivePiiSubkey("id-card-check-address"))
    .update(address)
    .digest("hex");
}

export async function checkIdCard(raw: unknown, ip: string | null): Promise<CardCheck> {
  if (typeof raw !== "string" || !CARD_CODE.test(raw)) return { state: "invalid" };
  try {
    const key = addressKey(ip);
    if (!key) return { state: "unavailable" };
    const admin = createAdminSupabase();
    const { data, error } = await admin.rpc("id_card_check", {
      p_code_hash: codeHashHex(raw),
      p_address_key: key,
    });
    if (error) throw error;
    const row = data[0] as
      | (Omit<(typeof data)[number], "organisation_phone" | "organisation_logo_path"> & {
          organisation_phone: string | null;
          organisation_logo_path: string | null;
        })
      | undefined;
    if (row?.state === "invalid") return { state: "invalid" };
    if (row?.state !== "valid") return { state: "unavailable" };
    const [photo, logo] = await Promise.all([
      fileData(admin, ID_CARD_PHOTOS_BUCKET, row.photo_path),
      row.organisation_logo_path
        ? fileData(admin, ORG_ASSETS_BUCKET, row.organisation_logo_path)
        : null,
    ]);
    // Without the picture nobody can match the face, so this is not a "valid" to show.
    if (!photo) return { state: "unavailable" };
    return {
      state: "valid",
      companyName: row.organisation_name,
      companyPhone: row.organisation_phone,
      logo,
      photo,
      name: row.full_name,
      jobTitle: row.job_title,
      staffId: row.staff_id,
      validUntil: formatDate(row.valid_until),
      timeZone: row.timezone,
    };
  } catch (error) {
    console.error("people.id_card_check_failed:", errorSummary(error));
    return { state: "unavailable" };
  }
}
