import type { Assignment } from "@/lib/training";

import type { AssignmentRow } from "./training-forms";

export function toRows(
  list: readonly Assignment[],
  names: Map<string, string>,
  today: string,
  courses?: Map<string, string>,
): AssignmentRow[] {
  return list.map((a) => ({
    ...a,
    person: names.get(a.workerId) ?? "Someone who has left",
    course: courses?.get(a.courseId),
    late: a.status === "assigned" && a.dueOn !== null && a.dueOn < today,
  }));
}
