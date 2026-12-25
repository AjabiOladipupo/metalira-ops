import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { TABLET_COOKIE, TABLET_COOKIE_PATH, TABLET_HEADER } from "@/lib/tablet/shared";
import type { Database } from "@/types/db";

import { secretHash } from "./keys";

/**
 * The tablet's side of a request: its secret is an HttpOnly cookie sent only to /api/tablet, and the
 * database knows only the secret's hash (public.tablet_context).
 */

const COOKIE_SECONDS = 400 * 24 * 60 * 60;
const SHAPE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;

export async function setDeviceCookie(deviceId: string, secret: string): Promise<void> {
  (await cookies()).set(TABLET_COOKIE, `${deviceId}.${secret}`, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: TABLET_COOKIE_PATH,
    maxAge: COOKIE_SECONDS,
  });
}

export async function readDeviceCookie(): Promise<{ deviceId: string; secret: string } | null> {
  const match = SHAPE.exec((await cookies()).get(TABLET_COOKIE)?.value ?? "");
  return match ? { deviceId: match[1]!, secret: match[2]! } : null;
}

export async function deviceContext(admin: SupabaseClient<Database>) {
  const cookie = await readDeviceCookie();
  if (!cookie) return null;
  const hash = secretHash(cookie.secret);
  const { data, error } = await admin
    .rpc("tablet_context", { p_device_id: cookie.deviceId, p_secret_hash: hash })
    .maybeSingle();
  if (error) throw new Error(`Could not check the tablet (${error.code})`);
  if (!data) return null;
  return { ...data, deviceId: cookie.deviceId, secret: cookie.secret, secretHash: hash };
}

/** A call from the tablet page itself: another site can't add the header without a preflight. */
export function fromTabletPage(request: Request): boolean {
  return request.headers.get(TABLET_HEADER) === "1";
}
