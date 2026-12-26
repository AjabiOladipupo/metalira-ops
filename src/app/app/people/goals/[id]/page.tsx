import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { formatDate } from "@/lib/dates";
import { isOpenGoal } from "@/lib/goals";
import { loadGoal, loadGoalUpdates } from "@/server/people/goals-data";
import { peoplePageContext } from "@/server/people/page-context";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../../_shell/slots";
import { DecideGoal, EditGoalForm, GoalProgressForm } from "../goal-forms";
import { goalLine } from "../goal-row";

export const metadata: Metadata = { title: "Goal" };

const PATH = "/app/people/goals";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function GoalPage({ params }: PageProps<"/app/people/goals/[id]">) {
  const [{ id }, ctx] = await Promise.all([params, peoplePageContext()]);
  const goal = UUID.test(id) ? await loadGoal(ctx.supabase, ctx.organisationId, id) : null;
  if (!goal) notFound();
  const [updates, person, session] = await Promise.all([
    loadGoalUpdates(ctx.supabase, ctx.organisationId, [goal.id], 100),
    ctx.supabase
      .from("workers")
      .select("first_name, last_name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", goal.workerId)
      .maybeSingle(),
    getPageSession(),
  ]);
  const own = session?.active?.linkedWorkerId === goal.workerId;
  const name = person.data ? `${person.data.first_name} ${person.data.last_name}` : "Someone";
  return (
    <>
      <PageHeader
        back={{ href: PATH, label: "Goals" }}
        eyebrow={name}
        title={goal.title}
        description={goalLine(goal, ctx.today)}
      />
      {goal.description ? <p className="m-0 max-w-2xl">{goal.description}</p> : null}
      {goal.reason ? <p className="m-0 max-w-2xl">Why: {goal.reason}</p> : null}
      {own ? (
        <p className="m-0">
          This is your own goal. Someone else approves and closes it. Record progress under{" "}
          <Link href="/app/my-goals">My goals</Link>.
        </p>
      ) : isOpenGoal(goal.status) ? (
        <>
          <DecideGoal goal={goal} />
          {goal.status === "active" ? <GoalProgressForm key={goal.updatedAt} goal={goal} /> : null}
        </>
      ) : null}
      <section aria-labelledby="history" className="flex max-w-2xl flex-col gap-3">
        <h2 id="history" className="m-0 text-lg font-bold">
          Progress
        </h2>
        {updates.length === 0 ? (
          <p className="m-0 text-fg-muted">Nothing recorded yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {updates.map((u) => (
              <li key={u.id} className="rounded-lg border border-line p-3">
                <span className="font-semibold tabular-nums">{u.progress}%</span>{" "}
                <span className="text-sm text-fg-muted">
                  {formatDate(u.recordedAt.slice(0, 10))}
                </span>
                {u.note ? <p className="m-0 text-sm">{u.note}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {!own && isOpenGoal(goal.status) ? (
        <section aria-labelledby="change" className="flex flex-col gap-3">
          <h2 id="change" className="m-0 text-lg font-bold">
            Change the goal
          </h2>
          <EditGoalForm key={goal.updatedAt} goal={goal} />
        </section>
      ) : null}
    </>
  );
}

export default function Page(props: PageProps<"/app/people/goals/[id]">) {
  return (
    <RouteGate href="/app/people/goals/[id]">
      <div className="flex flex-col gap-6">
        <GoalPage {...props} />
      </div>
    </RouteGate>
  );
}
