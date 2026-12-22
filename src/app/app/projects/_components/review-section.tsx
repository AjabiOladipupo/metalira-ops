import { STAGE_AMOUNT_KEPT } from "@/lib/modules";
import Link from "next/link";

import { Status, type StatusTone } from "@/components/status";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatNaira, koboToMajorString } from "@/lib/money";
import {
  REVIEW_DECISION_LABELS,
  canDecideReview,
  defaultMilestoneServiceType,
  linkUsable,
  MAX_REVIEW_LINKS,
  milestoneEditable,
  milestoneServiceTypesFor,
  phaseReviewState,
  type PhaseReviewState,
} from "@/lib/project-milestones";
import { SERVICE_TYPE_LABELS, formatPercentBps } from "@/lib/rate-cards";
import type { PhaseReviewOverview, PhaseReviewView } from "@/server/projects/reviews";

import {
  CopyLink,
  DecideReviewForm,
  IssueLinkForm,
  MilestoneForm,
  RemoveMilestoneForm,
  RequestReviewForm,
} from "./review-forms";

/**
 * Slice 8.5: each phase's sign-off and milestone, inside the project's Plan section. The milestone
 * is an amount a person enters (never Lira); a review asks for sign-off; the project's manager
 * when it was asked for, an owner or a super admin signs it off or returns it (never the person
 * who asked), or the client accepts through a link. A signed-off phase's milestone goes to
 * Unbilled once.
 */

const STATE_LABELS: Record<PhaseReviewState, string> = {
  open: "Not checked",
  waiting: "Waiting for a check",
  approved: "Checked",
};

const STATE_TONES: Record<PhaseReviewState, StatusTone> = {
  open: "pending",
  waiting: "action",
  approved: "done",
};

function billingNote(review: PhaseReviewView): string | null {
  if (review.decision !== "approved" || review.amountKobo === null) return null;
  if (review.invoice) {
    const label = review.invoice.number ?? "a draft invoice";
    return review.invoice.lifecycle === "draft" ? `On ${label} (draft)` : `Billed on ${label}`;
  }
  return "Waiting in Ready to bill";
}

function ReviewRow({
  projectId,
  review,
  canRun,
  closed,
  billsMilestones,
  linkUrl,
  nowMs,
}: {
  projectId: string;
  review: PhaseReviewView;
  canRun: boolean;
  closed: boolean;
  billsMilestones: boolean;
  linkUrl: string | null;
  nowMs: number;
}) {
  const waiting = review.decision === null;
  const decides = canRun && !closed && canDecideReview(review);
  const link = linkUsable(review.link, nowMs) ? review.link : null;
  const billed = billingNote(review);
  return (
    <li className="flex flex-col gap-2 border-t border-line pt-3" data-testid="phase-review">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Status tone={waiting ? "action" : review.decision === "approved" ? "done" : "pending"}>
          {waiting ? "Waiting" : REVIEW_DECISION_LABELS[review.decision!]}
        </Status>
        <span className="text-[13px] text-fg-muted">
          Asked by {review.requestedByName}, {formatDateTime(review.requestedAt)}
        </span>
      </div>
      <p className="m-0 text-sm break-words whitespace-pre-line">{review.note}</p>
      {review.amountKobo !== null ? (
        <p className="m-0 text-[13px] text-fg-muted">
          Milestone at the time:{" "}
          <span className="tabular-nums">{formatNaira(review.amountKobo)}</span> before VAT
        </p>
      ) : null}
      {!waiting ? (
        <p className="m-0 text-[13px] text-fg-muted" data-testid="phase-review-decision">
          {review.route === "client_link"
            ? `Accepted by the client through ${review.linkMadeByName ? `a link made by ${review.linkMadeByName}` : "the link"}, ${formatDate(review.decidedOn ?? "")}`
            : `${REVIEW_DECISION_LABELS[review.decision!]} by ${review.decidedByName ?? "a team member"}, ${review.decidedAt ? formatDateTime(review.decidedAt) : ""}`}
          {review.reason ? `: ${review.reason}` : ""}
        </p>
      ) : null}
      {billed ? (
        <p className="m-0 text-[13px] font-medium" data-testid="phase-review-billing">
          {billed}
          {billed === "Waiting in Ready to bill" ? (
            <>
              {" "}
              · <Link href="/app/unbilled">Open Ready to bill</Link>
            </>
          ) : review.invoice ? (
            <>
              {" "}
              · <Link href={`/app/invoices/${review.invoice.id}`}>Open the invoice</Link>
            </>
          ) : null}
        </p>
      ) : null}
      {waiting && canRun && !closed ? (
        <div className="flex flex-col gap-3">
          {decides ? (
            <DecideReviewForm projectId={projectId} reviewId={review.id} mode="decide" />
          ) : null}
          {review.requestedByYou ? (
            <>
              <p className="m-0 text-[13px] text-fg-muted">
                Someone else signs it off: the project&apos;s manager, an owner or a super admin.
              </p>
              <DecideReviewForm projectId={projectId} reviewId={review.id} mode="withdraw" />
            </>
          ) : null}
          {decides && billsMilestones ? (
            <div className="flex flex-col gap-2">
              {link && linkUrl ? (
                <CopyLink link={linkUrl} expires={formatDateTime(link.expiresAt)} />
              ) : null}
              {(review.link?.count ?? 0) < MAX_REVIEW_LINKS ? (
                <IssueLinkForm projectId={projectId} reviewId={review.id} again={link !== null} />
              ) : (
                <p className="m-0 text-xs text-fg-muted">
                  This review has had {MAX_REVIEW_LINKS} client links, the most it can have.
                </p>
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ProjectReviewSection({
  projectId,
  overview,
  billing = true,
  kept,
  canRun,
  canSetWht = false,
  closed,
  linkUrls,
  nowMs,
}: {
  projectId: string;
  overview: PhaseReviewOverview | null;
  /** Slice 12.0: false while Clients and billing is off, so no word about amounts. */
  billing?: boolean;
  /** Slice 12.0: with billing off, the stages that still have an amount kept (never the figure). */
  kept?: ReadonlySet<string>;
  canRun: boolean;
  /** Slice 8.7 (review L2): owner, super admin or Finance set a WHT rate other than the usual. */
  canSetWht?: boolean;
  closed: boolean;
  /** The accept link of each review the reader decides, by link id (made on the server). */
  linkUrls: Record<string, string>;
  nowMs: number;
}) {
  if (overview === null) {
    return (
      <p className="m-0 text-sm text-fg-muted">Stage checks aren&apos;t shown to your role.</p>
    );
  }
  if (overview.phases.length === 0) return null;
  const runs = canRun && overview.youRun;
  const serviceTypes = milestoneServiceTypesFor(overview.servicesCompany).map((t) => ({
    value: t,
    label: SERVICE_TYPE_LABELS[t],
  }));
  return (
    <div className="flex flex-col gap-3" data-testid="phase-reviews">
      <h3 className="m-0 text-base font-semibold">
        {billing ? "Stage checks and amounts" : "Stage checks"}
      </h3>
      <p className="m-0 text-sm text-fg-muted">
        {overview.bills
          ? "A stage's amount is invoiced once a second person approves its check, at the contract's VAT and the WHT rate set here."
          : !billing
            ? "A second person approves each stage before it counts as done."
            : "Stage amounts are invoiced, so they need a client project with a contract. Stages can still be checked."}
      </p>
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {overview.phases.map((phase) => {
          const state = phaseReviewState(phase.reviews);
          const editable = runs && !closed && milestoneEditable(overview.bills, state);
          const m = phase.milestone;
          return (
            <li
              key={phase.phaseId}
              className="flex flex-col gap-3 rounded-xl border border-line p-4"
              data-testid="phase-review-panel"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 font-semibold break-words">{phase.name}</span>
                <Status tone={STATE_TONES[state]}>{STATE_LABELS[state]}</Status>
              </div>
              <p className="m-0 text-sm" data-testid="phase-milestone">
                {m ? (
                  <>
                    Amount:{" "}
                    <span className="font-semibold tabular-nums">{formatNaira(m.amountKobo)}</span>{" "}
                    before VAT · {SERVICE_TYPE_LABELS[m.serviceType] ?? m.serviceType} · WHT{" "}
                    {formatPercentBps(m.whtRateBps)}
                  </>
                ) : kept?.has(phase.phaseId) ? (
                  <span className="text-fg-muted">{STAGE_AMOUNT_KEPT}</span>
                ) : (
                  <span className="text-fg-muted">No amount</span>
                )}
              </p>
              {editable ? (
                <details>
                  <summary className="cursor-pointer text-sm font-semibold">
                    {m ? "Change the amount" : "Set an amount"}
                  </summary>
                  <div className="flex flex-col gap-4 pt-3">
                    <MilestoneForm
                      projectId={projectId}
                      phaseId={phase.phaseId}
                      serviceTypes={serviceTypes}
                      defaultServiceType={defaultMilestoneServiceType(overview.servicesCompany)}
                      canSetWht={canSetWht}
                      current={
                        m
                          ? {
                              version: m.version,
                              amount: koboToMajorString(m.amountKobo),
                              serviceType: m.serviceType,
                              whtRate: formatPercentBps(m.whtRateBps).replace("%", ""),
                            }
                          : undefined
                      }
                    />
                    {m ? (
                      <RemoveMilestoneForm
                        projectId={projectId}
                        phaseId={phase.phaseId}
                        version={m.version}
                      />
                    ) : null}
                  </div>
                </details>
              ) : null}
              {phase.milestoneVersions.length > 1 ? (
                <details>
                  <summary className="cursor-pointer text-[13px] text-fg-muted">
                    Amount history ({phase.milestoneVersions.length})
                  </summary>
                  <ul className="m-0 flex list-none flex-col gap-1 p-0 pt-2 text-[13px]">
                    {phase.milestoneVersions.map((v) => (
                      <li key={v.id} className="break-words">
                        Version {v.version}:{" "}
                        {v.removed ? (
                          "removed"
                        ) : (
                          <span className="tabular-nums">{formatNaira(v.amountKobo)}</span>
                        )}
                        , {v.createdByName}, {formatDateTime(v.createdAt)}
                        {v.reason ? `: ${v.reason}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {state === "open" && runs && !closed ? (
                <details>
                  <summary className="cursor-pointer text-sm font-semibold">
                    Ask for a stage check
                  </summary>
                  <div className="pt-3">
                    <RequestReviewForm projectId={projectId} phaseId={phase.phaseId} />
                  </div>
                </details>
              ) : null}
              {phase.reviews.length > 0 ? (
                <ul className="m-0 flex list-none flex-col gap-3 p-0">
                  {phase.reviews.map((r) => (
                    <ReviewRow
                      key={r.id}
                      projectId={projectId}
                      review={r}
                      canRun={runs}
                      closed={closed}
                      billsMilestones={overview.bills}
                      linkUrl={r.link ? (linkUrls[r.link.id] ?? null) : null}
                      nowMs={nowMs}
                    />
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
