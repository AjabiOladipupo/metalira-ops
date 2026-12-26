/**
 * Slice 5.1b, review rounds (docs/PHASE_12_WAVE_5.md). Isomorphic. A form the company builds, a
 * self-review, the manager's review and a sign-off. Owner, super admin and HR run them; a line manager
 * writes their own team's. Nothing here is scored automatically or reaches pay. The database repeats
 * every rule.
 */
export const REVIEW_PAGE_SIZE = 50;

export type ReviewStatus = "open" | "shared" | "signed" | "cancelled";

export interface ReviewQuestion {
  id: string;
  text: string;
  scored: boolean;
}

/** The company's own name for its scale and its steps, lowest first. No steps: no scores. */
export interface ReviewScale {
  name: string | null;
  steps: string[];
}

export type ReviewAnswers = Record<string, { words?: string; score?: number }>;

export interface ReviewForm {
  id: string;
  name: string;
  questions: ReviewQuestion[];
  scale: ReviewScale;
}

export interface ReviewRound {
  id: string;
  name: string;
  questions: ReviewQuestion[];
  scale: ReviewScale;
  selfDueOn: string;
  dueOn: string;
}

export interface Review {
  id: string;
  roundId: string;
  workerId: string;
  status: ReviewStatus;
  selfSubmittedAt: string | null;
  /** What `save_manager_review` compares: the draft as the screen showed it. */
  managerSavedAt: string | null;
  sharedAt: string | null;
  signedAt: string | null;
  closedWithoutSignature: boolean;
}

export interface ReviewNote {
  id: string;
  reviewId: string;
  kind: "correction" | "closed" | "cancelled";
  note: string | null;
  reason: string;
  writtenAt: string;
}

/** Everything written that this viewer may read. A part they may not is simply absent. */
export interface ReviewWords {
  self: ReviewAnswers | null;
  manager: ReviewAnswers | null;
  summary: string | null;
  comment: string | null;
}

/** What is still missing, and whether its date has passed. */
export function reviewState(
  review: Pick<Review, "status" | "selfSubmittedAt" | "closedWithoutSignature">,
  round: Pick<ReviewRound, "selfDueOn" | "dueOn">,
  today: string,
): { words: string; late: boolean } {
  switch (review.status) {
    case "cancelled":
      return { words: "Cancelled", late: false };
    case "signed":
      return {
        words: review.closedWithoutSignature ? "Closed without signature" : "Signed",
        late: false,
      };
    case "shared":
      return { words: "Waiting for sign-off", late: round.dueOn < today };
    default: {
      const self = review.selfSubmittedAt === null;
      return {
        words: self
          ? "Waiting for self-review and manager"
          : "Self-review sent, waiting for manager",
        late: round.dueOn < today || (self && round.selfDueOn < today),
      };
    }
  }
}
