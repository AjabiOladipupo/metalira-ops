import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { BoardRow } from "@/lib/attendance-board";
import { NO_SHOW_NUDGE_TITLE, noShowNudgeBody, nudgeTime } from "@/lib/no-show-nudge";
import { MANAGER_ROLES } from "@/lib/roles";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { loadTeamMembers } from "@/server/people/team";
import type { Database } from "@/types/db";

import { BoardForbiddenError, loadAttendanceBoard } from "./attendance-board";
import { emailWorkerNotice, type NotifyResult } from "./notify";

/**
 * The no-show nudge (slice L2.8, docs/LIRA.md stage 2 decision 34). A line manager sends one of
 * their reportees one fixed message about a shift they haven't clocked in for: an inbox item in
 * the worker app and an email under the inbox caps. Lira offers it as a card; nothing is sent
 * until the person presses Confirm.
 *
 * - The database decides (public.no_show_nudge, migration 20261204150000): the board's own gate
 *   and status, the worker is the caller's reportee, the roster is published, the worker is a
 *   no-show now, the shift hasn't ended, and at most one nudge per shift (a unique index). It
 *   writes the item with fixed words as the caller, so the audit row names them (and says `lira`
 *   through a card).
 * - The preview reads the same board and the caller's reportees with their own client, so the
 *   card shows what the database will check; `noShowNudgeBody` is the database's wording.
 * - The email goes from the server with the secret key (`emailWorkerNotice`) only after the item
 *   exists; a failed email never undoes the item.
 */

type Client = SupabaseClient<Database>;
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

/** Any manager who is the worker's line manager; the database checks the reportee. */
export const NUDGE_SENDERS = MANAGER_ROLES;

export const nudgeNoShowSchema = z.object({
  assignmentId: z.uuid("Choose the shift."),
});

/** Plain refusals the database gives, by code. */
const DB_REFUSALS: Record<string, string> = {
  "42501": "Only the worker's line manager can nudge them.",
  MLNN1: "That nudge doesn't match its shift.",
  MLNN2: "That shift isn't on your live attendance board now.",
  MLNN3: "That week's roster isn't published, so the worker wasn't told about this shift.",
  MLNN4: "That worker isn't a no-show on this shift now, or the shift is over.",
  MLNN5: "That worker was already nudged about this shift. At most one nudge a shift.",
  MLNN6: "That site's name can't go in a message. Call the worker instead.",
};

function fromNudgeDbError(error: { code?: string }): never {
  const message = error.code ? DB_REFUSALS[error.code] : undefined;
  if (message) {
    throw new MutationError(error.code === "42501" ? "forbidden" : "invalid", message);
  }
  throw new Error(`Could not send the nudge (${error.code ?? "unknown"})`);
}

/** A board row the person may nudge now, or why not. Mirrors private.no_show_nudge's checks. */
export function nudgeRefusal(row: BoardRow, boardAt: string): string | null {
  if (!row.published) return DB_REFUSALS.MLNN3!;
  if (row.status !== "no_show" || Date.parse(boardAt) >= Date.parse(row.endsAt)) {
    return DB_REFUSALS.MLNN4!;
  }
  return null;
}

export interface NudgeTarget {
  row: BoardRow;
  timeZone: string;
  boardAt: string;
}

/** The person's own reportees on their live board now (their own client, their own gate). */
export async function loadNudgeBoard(
  ctx: ReadCtx,
): Promise<{ rows: BoardRow[]; timeZone: string; at: string }> {
  let board;
  try {
    board = await loadAttendanceBoard(ctx.supabase as Client, ctx.organisationId);
  } catch (error) {
    if (error instanceof BoardForbiddenError) {
      throw new MutationError("forbidden", "Your role can't see live attendance.");
    }
    throw error;
  }
  const team = new Set(
    (await loadTeamMembers(ctx.supabase as Client, ctx.organisationId)).map((m) => m.id),
  );
  return {
    rows: board.rows.filter((r) => team.has(r.workerId)),
    timeZone: board.timeZone,
    at: board.at,
  };
}

/** The assignment's row on the person's board, or a refusal. */
export async function findNudgeTarget(
  ctx: ReadCtx,
  assignmentId: string,
): Promise<NudgeTarget | string> {
  const board = await loadNudgeBoard(ctx);
  const row = board.rows.find((r) => r.assignmentId === assignmentId);
  if (!row)
    return "That shift isn't on your team's live board now. Only the worker's line manager can nudge them.";
  const refusal = nudgeRefusal(row, board.at);
  if (refusal) return refusal;
  return { row, timeZone: board.timeZone, boardAt: board.at };
}

/** What the card shows: the worker, the shift and the fixed words, before anything is sent. */
export function describeNudge(target: NudgeTarget): CapabilityPreview {
  const { row, timeZone } = target;
  const body = noShowNudgeBody(row.siteName, row.startsAt, timeZone);
  return {
    summary: `Sends ${row.workerName} one message in the worker app and by email: "${body}" At most one nudge a shift.`,
    changes: [
      {
        label: "Worker",
        after: row.staffId ? `${row.workerName} · ${row.staffId}` : row.workerName,
      },
      {
        label: "Shift",
        after: `${row.siteName} · ${row.postName} · due ${nudgeTime(row.startsAt, timeZone)}`,
      },
      { label: "Message", after: `${NO_SHOW_NUDGE_TITLE}. ${body}` },
      {
        label: "How they are told",
        after: "In the worker app, and by email if they have one (within the daily email limit)",
      },
    ],
  };
}

export async function previewNudgeNoShow(
  ctx: ReadCtx,
  data: z.output<typeof nudgeNoShowSchema>,
): Promise<CapabilityPreview> {
  const target = await findNudgeTarget(ctx, data.assignmentId);
  if (typeof target === "string") return { summary: target, changes: [] };
  return describeNudge(target);
}

export const nudgeNoShowPreview: PreviewFn<typeof nudgeNoShowSchema> = (ctx) =>
  previewNudgeNoShow(ctx, ctx.data);

const nudgeResult = z.object({
  item_id: z.uuid(),
  worker_id: z.uuid(),
  title: z.string(),
  body: z.string(),
});

export interface NudgeSent {
  itemId: string;
  email: NotifyResult["email"];
}

/** Sends the nudge: the database writes the item; the server then emails it. */
export const nudgeNoShowSpec: MutationSpec<typeof nudgeNoShowSchema, NudgeSent> = {
  area: "attendance",
  schema: nudgeNoShowSchema,
  roles: NUDGE_SENDERS,
  module: "shifts",
  run: async (ctx) => {
    const { data, error } = await ctx.supabase.rpc("no_show_nudge", {
      p_organisation_id: ctx.organisationId,
      p_assignment_id: ctx.data.assignmentId,
    });
    if (error) fromNudgeDbError(error);
    const sent = nudgeResult.parse(data);
    let email: NotifyResult["email"];
    try {
      // The worker comes from the database's own answer, never from input.
      email = await emailWorkerNotice(
        { organisationId: ctx.organisationId, workerId: sent.worker_id },
        sent.item_id,
        { kind: "no_show_nudge", title: sent.title, body: sent.body, link: "/m" },
      );
    } catch (cause) {
      console.error(
        "workforce.nudge_email_failed:",
        cause instanceof Error ? cause.name : "unknown error",
      );
      email = "failed";
    }
    return { itemId: sent.item_id, email };
  },
};

/** The panel's sentence once the nudge is sent. */
export function nudgeSentMessage(email: NotifyResult["email"] | undefined): string {
  switch (email) {
    case "sent":
      return "Nudge sent in the worker app and by email.";
    case "skipped_no_email":
      return "Nudge sent in the worker app. They have no email address on file.";
    case "skipped_cap":
      return "Nudge sent in the worker app. Today's email limit is reached, so it wasn't emailed.";
    case "skipped_no_key":
      return "Nudge sent in the worker app. Email isn't set up here.";
    default:
      return "Nudge sent in the worker app. The email couldn't be sent.";
  }
}
