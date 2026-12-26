import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SurveyAnswerList } from "@/app/app/surveys/answer-list";
import { Button } from "@/components/ui/button";
import { canAccessHref } from "@/lib/nav";
import { answeredText } from "@/lib/surveys";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMySurveys, loadSurveys } from "@/server/surveys/data";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Surveys" };

const STATUS = { draft: "Draft", open: "Open", closed: "Closed" } as const;

/** Surveys (slice 5.5): those waiting for you, and, for whoever runs them, the company's. */
async function Surveys() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const supabase = await createServerSupabase();
  const runs = canAccessHref(active.access, "/app/surveys/new");
  const [mine, all] = await Promise.all([
    loadMySurveys(supabase, active.organisationId),
    runs ? loadSurveys(supabase, active.organisationId) : [],
  ]);
  const create = (
    <Button asChild className="h-11 rounded-lg px-5">
      <Link href="/app/surveys/new">New survey</Link>
    </Button>
  );
  return (
    <>
      <PageHeader title="Surveys" description="Short, anonymous questions." />
      <section className="flex w-full max-w-2xl flex-col gap-3">
        <h2 className="m-0 text-lg font-semibold">For you</h2>
        <SurveyAnswerList surveys={mine} from="manager" />
      </section>
      {runs ? (
        <section className="flex w-full max-w-2xl flex-col gap-3">
          <h2 className="m-0 text-lg font-semibold">Your company&apos;s surveys</h2>
          {all.length === 0 ? (
            <EmptyState
              message="No surveys yet. Ask something short, such as how the new rota is."
              action={create}
              help="surveys"
            />
          ) : (
            <>
              <div>{create}</div>
              <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="survey-list">
                {all.map((s) => (
                  <li key={s.id}>
                    <Link
                      href={`/app/surveys/${s.id}`}
                      className="flex flex-col rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
                    >
                      <span className="text-base font-semibold break-words">{s.title}</span>
                      <span className="text-sm text-fg-muted">
                        {STATUS[s.status]}
                        {s.status === "draft"
                          ? null
                          : `. ${answeredText(s.status, s.answers, s.asked)}`}
                        {s.status === "closed" && !s.answers ? ", too few to show" : null}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/surveys">
      <div className="flex flex-col gap-6">
        <Surveys />
      </div>
    </RouteGate>
  );
}
