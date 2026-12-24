import "server-only";

import { z } from "zod";

import { markChecklistTaskPin } from "@/server/capabilities/checklist-previews";
import { nameKey } from "@/server/capabilities/ops-card-data";
import { markChecklistTaskSpec } from "@/server/people/checklists";

import type { CardConfig } from "./cards";
import { text } from "./onboarding-cards";
import { selectChecklistsLeft } from "./reads/checklists";

/**
 * "Tick that Musa has his uniform" as one card (slice 2.3): one task of one person, done or not needed.
 *
 * It runs the person page's own spec as the person, so whose task it is and the `lira` audit channel apply,
 * and the database refuses anything else through Lira. The model names the person and the task; the prepare
 * step finds the task among those the asker sees. A task the app ticks itself is refused here and there.
 */
type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const MARK_INPUT = z.object({
  person: z.string().describe("Whose list, by full name."),
  task: z.string().describe("The task, in the list's own words or part of them."),
  what: z
    .string()
    .describe('"done" when it has been done, "not needed" when it doesn\'t apply to them.'),
  reason: z
    .string()
    .optional()
    .describe(
      "Why it isn't needed, in the person's own words. Needed for \"not needed\"; never make one up.",
    ),
});

async function prepareMark(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const person = text(raw, "person");
  const task = text(raw, "task", 200);
  const what = text(raw, "what").toLowerCase();
  const skip = /^(not needed|doesn'?t apply|not applicable|skip)/.test(what);
  if (!skip && !/^(done|yes|finished|tick)/.test(what)) {
    return "Say whether the task is done or isn't needed.";
  }
  if (!person) return "Say whose list it is.";
  if (!task) return "Say which task.";
  const reason = text(raw, "reason", 300);
  if (skip && !reason) return `Say why "${task}" doesn't apply to ${person}.`;

  const found = await selectChecklistsLeft(ctx.supabase, ctx.organisationId, { person, limit: 50 });
  if (typeof found === "string") return found;
  const exact = found.rows.filter((r) => nameKey(r.person) === nameKey(person));
  const rows = exact.length > 0 ? exact : found.rows;
  const people = new Set(rows.map((r) => r.worker_id));
  if (people.size === 0) return `${person} has nothing left to do that you can see.`;
  if (people.size > 1) {
    return `More than one person called ${person} has a list. Tick it on their page.`;
  }
  const left = rows.flatMap((r) => r.left);
  const same = left.filter((t) => nameKey(t.task) === nameKey(task));
  const matches =
    same.length > 0 ? same : left.filter((t) => nameKey(t.task).includes(nameKey(task)));
  const name = rows[0]!.person;
  if (matches.length === 0) {
    return `"${task}" isn't one of ${name}'s open tasks. Left: ${left
      .slice(0, 10)
      .map((t) => t.task)
      .join("; ")}.`;
  }
  if (matches.length > 1) return `More than one of ${name}'s tasks says that. Name it in full.`;
  const one = matches[0]!;
  if (!one.by_hand) {
    return `The app ticks "${one.task}" itself, once it is true. ${skip ? "Say it doesn't apply on their page." : "Nobody ticks it by hand."}`;
  }
  if (skip ? !one.can_skip : !one.can_tick) return `"${one.task}" is somebody else's task.`;
  return { taskId: one.id, mark: skip ? "skip" : "done", note: reason };
}

export const CHECKLIST_CARDS: Readonly<Record<string, CardConfig>> = {
  "checklists.mark": {
    spec: markChecklistTaskSpec,
    title: "Tick a task",
    toolInput: MARK_INPUT,
    fields: { person: "For", task: "Task said", what: "What happened", reason: "Why" },
    refuse: { taskId: "Name the person and the task; Lira finds it." },
    prepare: prepareMark,
    pin: markChecklistTaskPin,
    pinMessage: "This task changed since the card was made. Ask Lira again.",
    done: () => ({
      message: "Saved.",
      link: { href: "/app/people/checklists", label: "Open joining and leaving" },
    }),
    revalidate: [{ path: "/app/people/checklists" }, { path: "/app/people/[id]", type: "page" }],
  },
};
