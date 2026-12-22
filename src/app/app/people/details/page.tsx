import { pageSay, titleInWords } from "@/server/identity/company-words";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Status, type StatusTone } from "@/components/status";
import {
  bankStepPeople,
  DETAIL_LINK_STATUS_LABELS,
  sectionsSentence,
  type DetailLinkListStatus,
} from "@/lib/worker-details";
import { lagosDate } from "@/lib/worker-invites";
import { peoplePageContext } from "@/server/people/page-context";
import {
  loadBankStepMembers,
  loadDetailLinks,
  loadWorkersMissingDetails,
} from "@/server/people/detail-links";

import { RouteGate } from "../../_shell/slots";
import { AskDetailsForm, CancelLinkForm } from "../_components/details-forms";

export const generateMetadata = titleInWords("Details from {employees}");

const TONE: Record<DetailLinkListStatus, StatusTone> = {
  sent: "pending",
  submitted: "action",
  applied: "done",
  cancelled: "pending",
  expired: "pending",
};

async function Details() {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  const links = await loadDetailLinks(ctx.supabase, ctx.organisationId);
  const missing = await loadWorkersMissingDetails(ctx.supabase, ctx.organisationId, links);
  const members = await loadBankStepMembers(ctx.supabase, ctx.organisationId);
  const waiting = links.filter((l) => l.status === "submitted");
  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title={say("Details from {employees}")}
        description={`${waiting.length.toLocaleString("en-NG")} waiting for your review · ${missing.total.toLocaleString("en-NG")} missing a bank account or RSA PIN`}
      />

      <section aria-labelledby="details-waiting" className="flex flex-col gap-2">
        <h2 id="details-waiting" className="m-0 type-h3">
          Waiting for your review
        </h2>
        {waiting.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            {say("Nothing to review. When {an employee} sends their details, they show here.")}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {waiting.map((link) => (
              <li
                key={link.id}
                data-testid="details-review-row"
                className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3 first:border-t-0"
              >
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{link.workerName}</span>
                  <span className="text-[13px] text-fg-muted">
                    {sectionsSentence(link.sections)}
                    {link.submittedAt ? ` · sent ${lagosDate(link.submittedAt)}` : ""}
                  </span>
                </div>
                <Link href={`/app/people/details/${link.id}`} className="text-sm font-medium">
                  Review
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="details-missing" className="flex flex-col gap-2">
        <h2 id="details-missing" className="m-0 type-h3">
          Missing a bank account or RSA PIN
        </h2>
        <p className="m-0 text-sm text-fg-muted">
          {say(
            "Payroll needs both. Ask the {employee} to fill them in on their phone instead of typing them yourself.",
          )}
        </p>
        {missing.rows.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            {say("Every active {employee} has both on file.")}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {missing.rows.map((row) => (
              <li
                key={row.workerId}
                data-testid="details-missing-row"
                className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-col">
                    <Link
                      href={`/app/people/${row.workerId}`}
                      className="truncate font-medium text-foreground no-underline hover:underline"
                    >
                      {row.name}
                    </Link>
                    <span className="text-[13px] text-fg-muted">
                      {row.staffId} · missing{" "}
                      {[
                        row.missingBank ? "bank account" : null,
                        row.missingRsaPin ? "RSA PIN" : null,
                      ]
                        .filter(Boolean)
                        .join(" and ")}
                    </span>
                  </div>
                  {row.link ? (
                    <Status tone={TONE[row.link.status]}>
                      {DETAIL_LINK_STATUS_LABELS[row.link.status]}
                    </Status>
                  ) : null}
                </div>
                {row.link?.status === "submitted" ? (
                  <Link href={`/app/people/details/${row.link.id}`} className="text-sm font-medium">
                    Review what they sent
                  </Link>
                ) : (
                  <details className="text-sm">
                    <summary className="min-h-11 cursor-pointer py-2 font-medium">
                      {row.link ? "Ask again" : "Ask for missing details"}
                    </summary>
                    <div className="pt-2">
                      <AskDetailsForm
                        workerId={row.workerId}
                        hasEmail={row.hasEmail}
                        ticked={[
                          ...(row.missingRsaPin ? (["pension"] as const) : []),
                          ...(row.missingBank ? (["bank"] as const) : []),
                        ]}
                        asking={row.link?.status === "sent"}
                        bankStepOk={
                          members ? bankStepPeople(ctx.userId, row.workerId, members).enough : null
                        }
                        idPrefix={`row-${row.workerId}`}
                      />
                    </div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
        {missing.total > missing.rows.length ? (
          <p className="m-0 text-sm text-fg-muted">
            Showing {missing.rows.length} of {missing.total.toLocaleString("en-NG")}. Open a person
            from People to ask the rest.
          </p>
        ) : null}
      </section>

      <section aria-labelledby="details-links" className="flex flex-col gap-2">
        <h2 id="details-links" className="m-0 type-h3">
          Links
        </h2>
        {links.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            No links yet. Open someone from People and choose Ask for their details.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col p-0">
            {links.map((link) => (
              <li
                key={link.id}
                data-testid="details-link-row"
                className="flex flex-col gap-2 border-t border-line py-3 first:border-t-0 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] lg:items-center lg:gap-6"
              >
                <div className="flex min-w-0 flex-col">
                  <Link
                    href={`/app/people/${link.workerId}`}
                    className="truncate font-medium text-foreground no-underline hover:underline"
                  >
                    {link.workerName}
                  </Link>
                  <span className="text-[13px] text-fg-muted">{link.staffId}</span>
                </div>
                <span className="text-sm">{sectionsSentence(link.sections)}</span>
                <div className="flex flex-col gap-0.5">
                  <Status tone={TONE[link.status]}>{DETAIL_LINK_STATUS_LABELS[link.status]}</Status>
                  <span className="text-xs text-fg-muted">
                    Asked {lagosDate(link.issuedAt)}
                    {link.status === "sent" ? ` · works until ${lagosDate(link.expiresAt)}` : ""}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {link.status === "submitted" ? (
                    <Link href={`/app/people/details/${link.id}`} className="text-sm font-medium">
                      Review
                    </Link>
                  ) : null}
                  {link.status === "sent" || link.status === "expired" ? (
                    <CancelLinkForm linkId={link.id} workerId={link.workerId} />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

/** Details links (slice 11.11): ask employees for their details, then review what they send. */
export default function Page() {
  return (
    <RouteGate href="/app/people/details">
      <Details />
    </RouteGate>
  );
}
