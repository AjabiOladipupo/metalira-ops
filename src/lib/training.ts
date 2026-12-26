import type { ManagerRole } from "@/lib/roles";

/**
 * Slice 5.2, training (docs/PHASE_12_WAVE_5.md). Isomorphic. A company's own courses, who was given each,
 * when it is due and who finished. Owner, super admin and HR keep courses; a line manager gives them to
 * their own team. The database repeats every rule.
 */
export const TRAINING_KEEPERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

export const TRAINING_PAGE_SIZE = 50;

export const ASSIGNMENT_STATUSES = ["assigned", "waiting", "completed", "cancelled"] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

export const STATUS_WORDS: Record<AssignmentStatus, string> = {
  assigned: "Not done",
  waiting: "Waiting to be confirmed",
  completed: "Finished",
  cancelled: "Cancelled",
};

export interface Course {
  id: string;
  name: string;
  description: string | null;
  link: string | null;
  certificateTypeId: string | null;
  validMonths: number | null;
  status: "active" | "archived";
}

export interface CourseCounts {
  open: number;
  waiting: number;
  late: number;
  done: number;
}

export const NO_COUNTS: CourseCounts = { open: 0, waiting: 0, late: 0, done: 0 };

export function countWords(c: CourseCounts): string {
  return `${c.open + c.waiting} to finish, ${c.waiting} to confirm, ${c.late} late, ${c.done} finished`;
}

export interface Assignment {
  id: string;
  courseId: string;
  workerId: string;
  status: AssignmentStatus;
  dueOn: string | null;
  note: string | null;
  sentBackReason: string | null;
  completedOn: string | null;
  cancelReason: string | null;
}

export interface Confirmed {
  done: number;
  own: number;
  not_yours: number;
  needs_hr: number;
  moved_on: number;
  certificates_added: number;
  certificates_kept: number;
}

export function confirmedWords(c: Confirmed): string {
  const out = [`${c.done} confirmed.`];
  if (c.certificates_added > 0) out.push(`${c.certificates_added} certificates added.`);
  if (c.certificates_kept > 0) {
    out.push(`${c.certificates_kept} already held a certificate that lasts as long.`);
  }
  if (c.own > 0) out.push("Your own was left out. Someone else confirms it.");
  if (c.needs_hr > 0) {
    out.push(`${c.needs_hr} add a certificate, so an owner or HR confirms them.`);
  }
  if (c.not_yours > 0) out.push(`${c.not_yours} are not in your team.`);
  if (c.moved_on > 0) out.push(`${c.moved_on} were already dealt with.`);
  return out.join(" ");
}
