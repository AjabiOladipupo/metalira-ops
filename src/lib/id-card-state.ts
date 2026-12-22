/** What an ID card action answers: one sentence, shown where it was asked. */
export interface IdCardActionState {
  ok: boolean;
  message: string;
  /** Making many: who has no card and why. */
  left?: { name: string; why: string }[];
}
