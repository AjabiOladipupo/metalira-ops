import type { ManagerRole } from "@/lib/roles";

/**
 * Phase 12 wave 2: the staff file's parts a company turns on for itself (slice 2.1). Isomorphic. Each is
 * off until an owner or an admin turns it on (public.set_staff_part), and off again whatever its switch
 * says while People is off. Turning one off hides it and deletes nothing. The database repeats every rule.
 */
export const STAFF_PARTS = [
  {
    id: "documents",
    name: "Documents",
    body: "A private file for each person: ID copy, signed contract, guarantor form and any other paper, with expiry dates.",
    ready: true,
  },
  {
    id: "letters",
    name: "Letters",
    body: "Contracts, letters and policies people read and sign in the app, on their own phone.",
    ready: true,
  },
  {
    id: "checklists",
    name: "Checklists",
    body: "A list of tasks that starts by itself when somebody joins or leaves, with who does each and by when.",
    ready: true,
  },
  {
    id: "equipment",
    name: "Equipment",
    body: "Who has which laptop, radio, key or uniform, and who had it before.",
    ready: true,
  },
  {
    id: "training",
    name: "Training",
    body: "Your own courses: who is given each, when it is due and who has finished.",
    ready: true,
  },
  {
    id: "surveys",
    name: "Surveys",
    body: "Short questions, answered without names.",
    ready: true,
  },
  {
    id: "headcount",
    name: "Headcount plan",
    body: "How many people each branch or department should have, against how many it has.",
    ready: true,
  },
  {
    id: "goals",
    name: "Goals",
    body: "Goals with a due date and progress, set by a manager or proposed by the person.",
    ready: true,
  },
  {
    id: "hiring",
    name: "Hiring",
    body: "Your job openings, who applied, their CVs and where each one stands. For owners and HR.",
    ready: true,
  },
  {
    id: "reviews",
    name: "Review rounds",
    body: "A self-review, the manager's review and a sign-off, on a form you build. Never tied to pay.",
    ready: true,
  },
  {
    id: "pay_reviews",
    name: "Pay reviews",
    body: "Raise pay for a group, see the monthly cost, and have a second person approve it. Only people who see pay see it.",
    ready: true,
  },
] as const;

export type StaffPartId = (typeof STAFF_PARTS)[number]["id"];
export type StaffParts = Record<StaffPartId, boolean>;

export const STAFF_PART_IDS = STAFF_PARTS.map((p) => p.id) as [StaffPartId, ...StaffPartId[]];

/** The parts built so far: the only ones a company is offered. A slice sets `ready` when it ships. */
export const READY_STAFF_PARTS = STAFF_PARTS.filter((p) => p.ready);

export const NO_STAFF_PARTS: StaffParts = {
  documents: false,
  letters: false,
  checklists: false,
  equipment: false,
  training: false,
  surveys: false,
  headcount: false,
  goals: false,
  hiring: false,
  reviews: false,
  pay_reviews: false,
};

export const STAFF_PART_SETTERS = [
  "owner",
  "super_admin",
  "admin",
] as const satisfies readonly ManagerRole[];

export function isStaffPart(value: unknown): value is StaffPartId {
  return STAFF_PARTS.some((p) => p.id === value);
}

export function staffPartName(id: StaffPartId): string {
  return STAFF_PARTS.find((p) => p.id === id)?.name ?? id;
}
