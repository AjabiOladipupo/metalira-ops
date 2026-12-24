import "server-only";

import { createHash } from "node:crypto";

import { formatDate } from "@/lib/dates";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import type { remindLettersSchema } from "@/server/people/letters";

import type { PreviewFn } from "./types";

/**
 * Who a reminder goes to (slice 2.2a), read as the person under RLS, so a letter they may not know of isn't
 * found. Names, the letter's name and its date; never what it says.
 */
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

async function loadRows(ctx: ReadCtx, ids: readonly string[]) {
  if (ids.length === 0) return [];
  const { data, error } = await ctx.supabase
    .from("letters")
    .select(
      "id, name, status, due_on, reminded_at, worker_id, workers!letters_worker_fkey ( first_name, last_name, status )",
    )
    .eq("organisation_id", ctx.organisationId)
    .in("id", [...ids]);
  if (error) throw new Error(`Could not read the letters (${error.code})`);
  const byId = new Map(data.map((l) => [l.id, l]));
  return ids.flatMap((id) => {
    const l = byId.get(id);
    return l ? [l] : [];
  });
}

/** Each letter's state and last reminder as the card showed them. */
export async function remindLettersPin(
  ctx: ReadCtx,
  data: { letterIds: readonly string[] },
): Promise<string> {
  const rows = await loadRows(ctx, data.letterIds);
  return createHash("sha256")
    .update(
      JSON.stringify(
        rows.map((l) => [l.id, l.status, l.due_on, l.reminded_at, l.worker_id, l.workers?.status]),
      ),
      "utf8",
    )
    .digest("hex");
}

export const previewRemindLetters: PreviewFn<typeof remindLettersSchema> = async (ctx) => {
  const ids = ctx.data.letterIds;
  const rows = await loadRows(ctx, ids);
  if (rows.length !== ids.length) {
    throw new MutationError("invalid", "A letter on this card wasn't found.");
  }
  const people = new Set(rows.map((l) => l.worker_id)).size;
  return {
    summary: `Reminds ${people} ${people === 1 ? "person" : "people"} that a letter waits for them: one notice in the app and an email each, with a fixed text that doesn't name the letter. Anybody told in the last 3 days is skipped.`,
    changes: rows.map((l) => ({
      label: l.workers ? `${l.workers.first_name} ${l.workers.last_name}`.trim() : "Someone",
      after: `${l.name}${l.due_on ? ` · answer by ${formatDate(l.due_on)}` : ""}`,
    })),
  };
};
