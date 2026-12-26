import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Button } from "@/components/ui/button";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { GOAL_PAGE_SIZE, GOAL_STATUS_WORDS, GOAL_STATUSES } from "@/lib/goals";
import { pageWindow, parsePage } from "@/lib/pagination";
import { loadGoals } from "@/server/people/goals-data";
import { peoplePageContext } from "@/server/people/page-context";
import { loadPeople } from "@/server/people/training-data";

import { RouteGate } from "../../_shell/slots";
import { ownRecordToLeaveOut } from "../training/own-record";
import { GoalRow } from "./goal-row";
import { SetGoalForm } from "./goal-forms";

export const metadata: Metadata = { title: "Goals" };

const PATH = "/app/people/goals";
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

/** People > Goals (slice 5.1a): proposals waiting, then the goals one may read. */
async function Goals({ searchParams }: PageProps<"/app/people/goals">) {
  const [query, ctx] = await Promise.all([searchParams, peoplePageContext()]);
  const keeps = hasAnyPack(ctx.access, ["owner", "hr"]);
  const except = await ownRecordToLeaveOut(keeps);
  const asked = first(query.list);
  const status = asked === "all" ? null : (GOAL_STATUSES.find((s) => s === asked) ?? "active");
  const page = parsePage(first(query.page));
  const [waiting, list, people] = await Promise.all([
    status === "proposed"
      ? null
      : loadGoals(ctx.supabase, ctx.organisationId, { status: "proposed", page: 1, except }),
    loadGoals(ctx.supabase, ctx.organisationId, { status, page, except }),
    loadPeople(ctx.supabase, ctx.organisationId, keeps),
  ]);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const named = (id: string) => names.get(id) ?? "Someone who has left";
  const hrefFor = (s: string, p = 1) => `${PATH}?list=${s}${p > 1 ? `&page=${p}` : ""}`;
  const shown = status ?? "all";
  return (
    <>
      <PageHeader
        back={
          canSeeArea(ctx.access, "people") ? { href: "/app/people", label: "People" } : undefined
        }
        eyebrow="People"
        title="Goals"
        description={
          keeps
            ? "What people are working towards, and how far along they are."
            : "Your team's goals, and how far along they are."
        }
      />
      {waiting && waiting.rows.length > 0 ? (
        <section aria-labelledby="waiting" className="flex max-w-2xl flex-col gap-3">
          <h2 id="waiting" className="m-0 text-lg font-bold">
            {waiting.total} waiting for approval
          </h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {waiting.rows.map((g) => (
              <GoalRow key={g.id} goal={g} person={named(g.workerId)} today={ctx.today} />
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="list" className="flex max-w-2xl flex-col gap-3">
        <h2 id="list" className="m-0 text-lg font-bold">
          Goals
        </h2>
        <nav aria-label="Which ones" className="flex flex-wrap gap-2">
          {(["active", "proposed", "done", "declined", "dropped", "all"] as const).map((s) => (
            <Button
              key={s}
              asChild
              variant={s === shown ? "default" : "outline"}
              className="h-11 rounded-lg"
            >
              <Link href={hrefFor(s)} aria-current={s === shown ? "page" : undefined}>
                {s === "all" ? "All" : GOAL_STATUS_WORDS[s]}
              </Link>
            </Button>
          ))}
        </nav>
        {list.rows.length === 0 ? (
          <EmptyState
            illustration={<Illustration name="all-covered" size="empty" decorative />}
            message="No goals here. Set one below, or people propose their own."
            noAction="The form to set a goal is below."
            help="goals"
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="goals">
            {list.rows.map((g) => (
              <GoalRow key={g.id} goal={g} person={named(g.workerId)} today={ctx.today} />
            ))}
          </ul>
        )}
        <Pagination
          label="Goals"
          pages={pageWindow(list.total, page, GOAL_PAGE_SIZE as 50)}
          hrefFor={(n) => hrefFor(shown, n)}
        />
      </section>
      {people.length > 0 ? (
        <section aria-labelledby="new-goal" className="flex flex-col gap-3">
          <h2 id="new-goal" className="m-0 text-lg font-bold">
            Set a goal
          </h2>
          <SetGoalForm people={people} />
        </section>
      ) : null}
    </>
  );
}

export default function Page(props: PageProps<"/app/people/goals">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-6">
        <Goals {...props} />
      </div>
    </RouteGate>
  );
}
