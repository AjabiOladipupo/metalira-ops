/** Purchase requests (slice 6.2; docs/PHASE_12_WAVE_6.md "What 6.2 built"). Isomorphic, no I/O. */

export const PURCHASE_QUOTES_BUCKET = "purchase-quotes";

/** A quote is opened by a link that lasts this long. */
export const QUOTE_LINK_SECONDS = 60;

export const PURCHASE_PAGE_SIZE = 50;

export const PURCHASE_LISTS = [
  ["all", "All"],
  ["to_decide", "Waiting for you"],
  ["mine", "Yours"],
] as const;
export type PurchaseList = (typeof PURCHASE_LISTS)[number][0];

export type PurchaseStatus = "waiting" | "approved" | "rejected" | "withdrawn";
export type PurchaseStep = "first" | "final";

export interface PurchaseDecision {
  version: number;
  step: PurchaseStep;
  decision: "approved" | "rejected";
  reason: string | null;
  noSecondApprover: boolean;
  name: string;
  at: string;
}

export interface PurchaseRequest {
  id: string;
  status: PurchaseStatus;
  version: number;
  title: string;
  reason: string;
  amountKobo: bigint;
  neededBy: string;
  quoteId: string | null;
  requestedByName: string;
  mine: boolean;
  sentAt: string;
  /** The step the viewer may decide now, or null. */
  /** "reject_only": the requester has left, so an owner can only turn it down. */
  turn: PurchaseStep | "reject_only" | null;
  waitingStep: PurchaseStep | null;
  history: PurchaseDecision[];
}

export interface PurchaseState {
  enabled: boolean;
  canRaise: boolean;
  firstApproverId: string | null;
  firstApproverName: string | null;
  /** False when nobody is chosen, or the chosen person can no longer approve. */
  firstApproverOk: boolean;
  canSwitch: boolean;
  canChoose: boolean;
  candidates: { userId: string; name: string; roles: string[] }[];
}

export function purchaseStatusLine(
  r: Pick<PurchaseRequest, "status" | "waitingStep" | "history" | "version">,
) {
  if (r.status === "waiting") {
    return r.waitingStep === "final" ? "Waiting for the owner" : "Waiting for the first approval";
  }
  if (r.status === "rejected") return "Not approved";
  if (r.status === "withdrawn") return "Taken back";
  const alone = r.history.some((d) => d.version === r.version && d.noSecondApprover);
  return alone ? "Approved (no second approver)" : "Approved";
}
