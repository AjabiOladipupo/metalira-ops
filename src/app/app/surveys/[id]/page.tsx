import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PageHeader } from "@/components/page-header";
import { answeredText, MIN_ANSWERS, resultRows } from "@/lib/surveys";
import { peoplePageContext } from "@/server/people/page-context";
import { loadSurvey, type SurveyDetail } from "@/server/surveys/data";
import { loadGroupChoices } from "@/server/surveys/groups";

import { RouteGate } from "../../_shell/slots";
import { SurveyControl } from "../controls";
import { SurveyForm } from "../survey-form";

export const metadata: Metadata = { title: "Survey" };

function Results({ survey }: { survey: SurveyDetail }) {
  if ((survey.answers ?? 0) < MIN_ANSWERS) {
    return (
      <p className="m-0 text-[15px]" data-testid="survey-too-few">
        Fewer than {MIN_ANSWERS} people answered, so there are no results. Their answers were
        deleted.
      </p>
    );
  }
  return (
    <ol className="m-0 flex list-none flex-col gap-4 p-0" data-testid="survey-results">
      {survey.questions.map((q, i) => {
        const r = survey.results.get(q.id);
        return (
          <li key={q.id} className="flex flex-col gap-2 rounded-xl border border-line p-4">
            <h2 className="m-0 text-base font-semibold break-words">
              {i + 1}. {q.prompt}
            </h2>
            {!r ? (
              <p className="m-0 text-sm text-fg-muted">
                Fewer than {MIN_ANSWERS} answers to this question, so it isn&apos;t shown.
              </p>
            ) : (
              <>
                <p className="m-0 text-sm text-fg-muted">{r.answers} answers</p>
                {q.kind === "text" ? (
                  r.texts.length === 0 ? (
                    <p className="m-0 text-sm text-fg-muted">
                      The written answers were deleted 12 months after the survey closed.
                    </p>
                  ) : (
                    <ul className="m-0 flex flex-col gap-1 pl-5 text-[15px] break-words">
                      {r.texts.map((t, n) => (
                        <li key={n}>{t}</li>
                      ))}
                    </ul>
                  )
                ) : (
                  <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 text-[15px]">
                    {resultRows(q, r.counts).map((row) => (
                      <div key={row.label} className="contents">
                        <dt className="break-words">{row.label}</dt>
                        <dd className="m-0 text-right font-semibold tabular-nums">{row.count}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}

async function Survey({ params }: { params: Promise<{ id: string }> }) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const ctx = await peoplePageContext();
  const survey = await loadSurvey(ctx.supabase, ctx.organisationId, id.data);
  if (!survey) notFound();
  const header = (
    <PageHeader
      back={{ href: "/app/surveys", label: "Surveys" }}
      title={survey.title}
      description={
        survey.status === "draft"
          ? "Draft. Nobody has been asked yet."
          : `${survey.status === "open" ? "Open" : "Closed"}. ${answeredText(survey.status, survey.answers, survey.asked)}.`
      }
    />
  );
  if (survey.status === "draft") {
    const groups = await loadGroupChoices(ctx.supabase, ctx.organisationId);
    return (
      <>
        {header}
        <SurveyForm
          groups={groups}
          draft={{
            id: survey.id,
            title: survey.title,
            intro: survey.intro ?? "",
            groupId: groups.some((g) => g.id === survey.groupId) ? (survey.groupId ?? "") : "",
            questions: survey.questions.map((q) => ({
              kind: q.kind,
              prompt: q.prompt,
              options: q.options.join("\n"),
            })),
          }}
        />
        <SurveyControl id={survey.id} step="open" />
        <SurveyControl id={survey.id} step="delete" />
      </>
    );
  }
  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      {header}
      {survey.status === "open" ? (
        <>
          <p className="m-0 text-[15px]">
            Results show after you close it, once {MIN_ANSWERS} or more have answered. The count
            moves in steps of {MIN_ANSWERS}, and the app doesn&apos;t show who has answered. Someone
            who knows or controls the other answers could still work one out.
          </p>
          <SurveyControl id={survey.id} step="close" />
        </>
      ) : (
        <Results survey={survey} />
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return (
    <RouteGate href="/app/surveys/new">
      <div className="flex flex-col gap-4">
        <Survey params={params} />
      </div>
    </RouteGate>
  );
}
