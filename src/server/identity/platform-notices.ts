import "server-only";

import { cache } from "react";

import { isPlatformFeature, type PlatformFeature } from "@/lib/admin/features";
import { createServerSupabase } from "@/lib/supabase/server";
import type { Announcement } from "@/components/shell/announcement-banner";

/**
 * Slice AP.4: what Metalira support has set for the signed-in person's companies, read as that
 * person (the database returns only their own companies' rows, never an admin's name).
 */

/** Live announcements for the person's companies (managers only), at most 5. */
export async function loadMyAnnouncements(): Promise<Announcement[]> {
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.rpc("my_announcements");
    if (error) return [];
    return (data ?? []).map((a) => ({
      id: a.id,
      title: a.title,
      body: a.body,
      level: a.level === "warning" ? "warning" : "info",
    }));
  } catch {
    return [];
  }
}

/** The features paused for one of the person's companies (empty if none, or on any failure). */
export const pausedFeatures = cache(async (organisationId: string): Promise<PlatformFeature[]> => {
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.rpc("my_paused_features", {
      p_organisation_id: organisationId,
    });
    if (error || !Array.isArray(data)) return [];
    return data.filter(isPlatformFeature);
  } catch {
    return [];
  }
});
