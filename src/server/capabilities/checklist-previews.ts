import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import type { markChecklistTaskSchema } from "@/server/people/checklists";

import type { PreviewFn } from "./types";

/** One checklist task (slice 2.3), as the person asking may see it: one they may not know of isn't found. */
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const taskSchema = z.object({
  id: z.uuid(),
  person: z.string(),
  kind: z.enum(["joiner", "leaver"]),
  task: z.string(),
  state: z.string(),
  due_on: z.string(),
  by_hand: z.boolean(),
  can_tick: z.boolean(),
  can_skip: z.boolean(),
});

async function loadTask(ctx: ReadCtx, taskId: string) {
  const { data, error } = await ctx.supabase.rpc("checklist_task", {
    p_organisation_id: ctx.organisationId,
    p_task_id: taskId,
  });
  if (error) throw new Error(`Could not read the task (${error.code})`);
  return data === null ? null : taskSchema.parse(data);
}

/** The task as the card showed it: ticked, skipped, closed or moved since, and Confirm refuses. */
export async function markChecklistTaskPin(
  ctx: ReadCtx,
  data: { taskId: string },
): Promise<string> {
  return createHash("sha256")
    .update(JSON.stringify(await loadTask(ctx, data.taskId)), "utf8")
    .digest("hex");
}

export const previewMarkChecklistTask: PreviewFn<typeof markChecklistTaskSchema> = async (ctx) => {
  const t = await loadTask(ctx, ctx.data.taskId);
  if (!t) throw new MutationError("invalid", "That task wasn't found.");
  const skip = ctx.data.mark === "skip";
  return {
    summary: skip
      ? `Says "${t.task}" doesn't apply to ${t.person}, with your reason. You can put it back on their page.`
      : `Ticks "${t.task}" for ${t.person}, in your name. You can take it back on their page.`,
    changes: [
      { label: "Person", after: t.person },
      { label: "List", after: t.kind === "joiner" ? "Joining" : "Leaving" },
      { label: "Task", after: `${t.task} · due ${formatDate(t.due_on)}` },
      { label: "Now", after: skip ? "Doesn't apply" : "Done" },
      ...(ctx.data.note ? [{ label: skip ? "Reason" : "Note", after: ctx.data.note }] : []),
    ],
  };
};
