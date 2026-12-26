import Link from "next/link";

import { formatDate } from "@/lib/dates";
import { GOAL_STATUS_WORDS, isLate, type Goal } from "@/lib/goals";

export function goalLine(goal: Goal, today: string): string {
  const parts = [GOAL_STATUS_WORDS[goal.status], `Due ${formatDate(goal.dueOn)}`];
  if (goal.status === "active" || goal.status === "done") parts.push(`${goal.progress}% along`);
  if (isLate(goal, today)) parts.push("Late");
  return parts.join(". ");
}

export function GoalRow({ goal, person, today }: { goal: Goal; person: string; today: string }) {
  return (
    <li>
      <Link
        href={`/app/people/goals/${goal.id}`}
        className="flex flex-col gap-0.5 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
      >
        <span className="font-semibold">{goal.title}</span>
        <span className="text-sm">{person}</span>
        <span className="text-sm text-fg-muted tabular-nums">{goalLine(goal, today)}</span>
      </Link>
    </li>
  );
}
