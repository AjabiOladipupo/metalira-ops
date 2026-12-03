import "server-only";

import { after } from "next/server";

import { formatNotifyTally, type PublishResult } from "@/lib/roster-publish";
import { createServerSupabase } from "@/lib/supabase/server";
import type { BulkLineManagerChanged } from "@/server/people/bulk";
import type { BulkMapped } from "@/server/people/bulk-mapping";
import { planBulkMappingNotices, sendPlannedNotices } from "@/server/people/bulk-mapping-notices";
import { notifyNewLineManager } from "@/server/people/bulk-notices";
import type { SavedMapping } from "@/server/people/mapping";
import { notifyLineManager, shouldNotifyLineManager } from "@/server/people/mapping-notify";
import { notifyPublishedRoster } from "@/server/workforce/roster-notify";

/**
 * What the screens' own actions do after a change is saved, for the same change confirmed from a
 * Lira card (slice L2.5): the notices to the people it affects, under the same daily caps, with
 * the person's own client. Each returns a sentence for the card, or null. They run after the
 * card is finished, so a failed notice never undoes or fails the change (as on the screens).
 */

const people = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "person" : "people"}`;

/** Roster publish (publishRosterAction): tells each affected worker, in the app and by email. */
export async function followPublish(result: unknown): Promise<string | null> {
  const published = result as PublishResult & { organisationId: string };
  const tally = await notifyPublishedRoster(published.organisationId, published);
  return `${formatNotifyTally(tally)}.`;
}

/** One person's mapping (saveMappingAction): their new line manager is told. */
export async function followSaveMapping(result: unknown): Promise<string | null> {
  const saved = result as SavedMapping;
  if (shouldNotifyLineManager(saved)) {
    const supabase = await createServerSupabase();
    after(() => notifyLineManager(supabase, saved));
  }
  return saved.releasedShifts ? `${saved.releasedShifts}.` : null;
}

/** Bulk line manager (bulkSetLineManagerAction): one summary notice to the new line manager. */
export async function followBulkLineManager(result: unknown): Promise<string | null> {
  const changed = result as BulkLineManagerChanged;
  if (changed.changed > 0) {
    const supabase = await createServerSupabase();
    after(() => notifyNewLineManager(supabase, changed));
  }
  return null;
}

/** Bulk mapping (bulkMapAction): each line manager's email, claimed under the daily caps now. */
export async function followBulkMap(result: unknown): Promise<string | null> {
  const mapped = result as BulkMapped;
  const supabase = await createServerSupabase();
  const plan = await planBulkMappingNotices(supabase, mapped);
  if (plan.summaries.length > 0) {
    after(() => sendPlannedNotices(supabase, mapped.organisationId, plan));
  }
  return plan.skipped.length > 0
    ? `The line managers of ${people(plan.skipped.length)} weren't emailed: the daily email limit was reached.`
    : null;
}
