import "server-only";

import { cache } from "react";

import { createServerSupabase } from "@/lib/supabase/server";

import { loadMyPhoto } from "./profile-photos";

/** One's own picture, read once a request: the top bar, Your account, Me and the phone's home. */
export const loadMyPhotoForPage = cache(async (organisationId: string) =>
  loadMyPhoto(await createServerSupabase(), organisationId),
);
