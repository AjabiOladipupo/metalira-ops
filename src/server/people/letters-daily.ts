import "server-only";

import { z } from "zod";

import { createAdminSupabase } from "@/server/supabase/admin";

import { finishSignedLetter } from "./letter-files";
import { emailLetterNotices } from "./letter-notices";
import { finishOffers } from "./offer-files";

const FINISH_AT_ONCE = 4;

const dailySchema = z.object({
  joiners: z.number(),
  failed: z.number(),
  notices: z.array(
    z.object({
      organisation_id: z.uuid(),
      worker_id: z.uuid(),
      item_id: z.uuid(),
      reminder: z.boolean(),
    }),
  ),
});

export interface LettersDailyResult {
  joiners: number;
  notices: number;
  emailed: number;
  failed: number;
  finished: number;
  /** Slice 2.2b: accepted job offers made into a copy, or put on somebody's file. */
  offers: number;
}

/**
 * Letters' part of the 06:00 job (slice 2.2a): policies to people who joined, the reminder after 3 days and
 * the one on the date, all in the database; then the emails; then signed copies still to be made or put in
 * Documents. Stops starting new work at `deadline`; the next day takes what is left.
 */
export async function runLettersDaily(deadline: number): Promise<LettersDailyResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const { data, error } = await admin.rpc("letters_daily");
  if (error) throw new Error(`The daily letters run failed (${error.code})`);
  const day = dailySchema.parse(data);
  const notices = (reminder: boolean) =>
    day.notices
      .filter((n) => n.reminder === reminder)
      .map((n) => ({
        organisationId: n.organisation_id,
        workerId: n.worker_id,
        itemId: n.item_id,
      }));
  const emailed =
    Date.now() < deadline
      ? (await emailLetterNotices(notices(false), "sent")) +
        (await emailLetterNotices(notices(true), "reminder"))
      : 0;

  let finished = 0;
  const { data: open, error: unread } = await admin.rpc("letters_to_finish", { p_limit: 200 });
  if (unread) throw new Error(`Could not list signed letters to finish (${unread.code})`);
  const rows = open ?? [];
  for (let i = 0; i < rows.length && Date.now() < deadline; i += FINISH_AT_ONCE) {
    const done = await Promise.all(
      rows
        .slice(i, i + FINISH_AT_ONCE)
        .map((r) => finishSignedLetter(r.organisation_id, r.letter_id)),
    );
    finished += done.filter(Boolean).length;
  }
  const offers = Date.now() < deadline ? await finishOffers(deadline) : 0;
  return {
    joiners: day.joiners,
    notices: day.notices.length,
    emailed,
    failed: day.failed,
    finished,
    offers,
  };
}
