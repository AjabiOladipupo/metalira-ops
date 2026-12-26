import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PageHeader } from "@/components/page-header";
import { APPLICANT_NOTICE, APPLY_PATH } from "@/lib/applications";
import {
  applicantPath,
  HIRING_PATH,
  noCounts,
  openingPath,
  STAGE_WORDS,
  STAGES,
  type Stage,
} from "@/lib/hiring";
import {
  APPLICANT_PAGE_SIZE,
  loadApplicants,
  loadOpening,
  loadOpeningChoices,
  loadStageCounts,
} from "@/server/people/hiring-data";
import { peoplePageContext } from "@/server/people/page-context";

import { emailAppUrl } from "@/server/email/config";
import { applicationPageUnlocked } from "@/server/people/application-public";

import { RouteGate } from "../../../_shell/slots";
import { AddApplicantForm, OpeningForm, OpeningStatus, PublicPage } from "../hiring-forms";

export const metadata: Metadata = { title: "Opening" };

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ stage?: string; page?: string }>;
};

/** One opening: its applicants by stage, adding one, and the opening itself. */
async function OpeningView({ params, searchParams }: Props) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(id).success) notFound();
  const stage = STAGES.find((s) => s === query.stage) ?? null;
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);
  const ctx = await peoplePageContext();
  const [opening, counts, applicants, choices] = await Promise.all([
    loadOpening(ctx.supabase, ctx.organisationId, id),
    loadStageCounts(ctx.supabase, ctx.organisationId, id),
    loadApplicants(ctx.supabase, ctx.organisationId, { openingId: id, stage, page }),
    loadOpeningChoices(ctx.supabase, ctx.organisationId),
  ]);
  if (!opening) notFound();
  // Both halves of the lock: the server's switch and a version the database knows.
  const unlocked =
    applicationPageUnlocked() &&
    (await ctx.supabase.rpc("applicant_page_notice")).data === APPLICANT_NOTICE.version;
  const own = counts.get(id) ?? noCounts();
  const total = STAGES.reduce((n, s) => n + own[s], 0);
  const href = (s: Stage | null, p = 1) => {
    const q = new URLSearchParams();
    if (s) q.set("stage", s);
    if (p > 1) q.set("page", String(p));
    const text = q.toString();
    return text ? `${openingPath(id)}?${text}` : openingPath(id);
  };
  const pill = (label: string, s: Stage | null, n: number) => (
    <Link
      key={label}
      href={href(s)}
      aria-current={stage === s ? "page" : undefined}
      className="rounded-full border border-line px-3 py-2 text-sm text-foreground tabular-nums no-underline aria-[current=page]:border-foreground aria-[current=page]:font-semibold"
    >
      {label} {n}
    </Link>
  );
  const cvRoom = opening.publicCode
    ? (
        await ctx.supabase.rpc("opening_cv_room", {
          p_organisation_id: ctx.organisationId,
          p_opening_id: opening.id,
        })
      ).data !== false
    : true;
  return (
    <>
      <PageHeader
        back={{ href: HIRING_PATH, label: "Hiring" }}
        eyebrow="Hiring"
        title={opening.title}
        description={`${opening.positions} to hire, ${own.hired} hired${opening.status === "closed" ? ". Closed" : ""}.`}
      />
      <nav aria-label="Stage" className="flex flex-wrap gap-2">
        {pill("All", null, total)}
        {STAGES.map((s) => pill(STAGE_WORDS[s], s, own[s]))}
      </nav>
      {applicants.rows.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {stage ? "Nobody is at this stage." : "Nobody yet. Add the first applicant below."}
        </p>
      ) : (
        <ul className="m-0 flex max-w-2xl list-none flex-col gap-2 p-0" data-testid="applicants">
          {applicants.rows.map((a) => (
            <li key={a.id}>
              <Link
                href={applicantPath(a.id)}
                className="flex flex-col gap-0.5 rounded-lg border border-line p-3 text-foreground no-underline hover:bg-surface"
              >
                <span className="font-semibold">
                  {a.firstName} {a.lastName}
                </span>
                <span className="text-sm break-all text-fg-muted">
                  {STAGE_WORDS[a.stage]}
                  {a.email ? ` · ${a.email}` : a.phone ? ` · ${a.phone}` : ""}
                  {a.cvFileName ? " · CV" : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {applicants.total > APPLICANT_PAGE_SIZE ? (
        <p className="m-0 flex gap-4 text-sm">
          {page > 1 ? <Link href={href(stage, page - 1)}>Newer</Link> : null}
          {page * APPLICANT_PAGE_SIZE < applicants.total ? (
            <Link href={href(stage, page + 1)}>Older</Link>
          ) : null}
        </p>
      ) : null}
      {opening.status === "open" ? (
        <section aria-labelledby="add" className="flex flex-col gap-3">
          <h2 id="add" className="m-0 text-lg font-bold">
            Add an applicant
          </h2>
          <AddApplicantForm openingId={opening.id} />
        </section>
      ) : null}
      {opening.status === "open" ? (
        <section aria-labelledby="public" className="flex flex-col gap-3">
          <h2 id="public" className="m-0 text-lg font-bold">
            Application page
          </h2>
          <PublicPage
            opening={opening}
            unlocked={unlocked}
            cvRoom={cvRoom}
            link={opening.publicCode ? `${emailAppUrl()}${APPLY_PATH}/${opening.publicCode}` : null}
          />
        </section>
      ) : null}
      <section aria-labelledby="opening" className="flex flex-col gap-3">
        <h2 id="opening" className="m-0 text-lg font-bold">
          The opening
        </h2>
        <OpeningForm opening={opening} departments={choices.departments} sites={choices.sites} />
        <OpeningStatus opening={opening} />
      </section>
    </>
  );
}

export default function Page(props: Props) {
  return (
    <RouteGate href="/app/people/hiring/[id]">
      <div className="flex flex-col gap-6">
        <OpeningView {...props} />
      </div>
    </RouteGate>
  );
}
