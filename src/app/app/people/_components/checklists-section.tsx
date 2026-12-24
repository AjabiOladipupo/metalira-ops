import { Status } from "@/components/status";
import { canSeeArea } from "@/lib/access";
import {
  CHECKLIST_KIND_LABELS,
  endedWords,
  neverShown,
  nothingLeft,
  taskStatus,
  whoseTask,
  type ChecklistTask,
  type PersonChecklist,
} from "@/lib/checklists";
import { addDays, formatDate, lagosToday } from "@/lib/dates";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadPersonChecklists } from "@/server/people/checklists-data";
import type { PeoplePageContext } from "@/server/people/page-context";

import { StartChecklistForm, StopChecklistForm, TaskButtons } from "./checklist-forms";
import { Section } from "./display";

const day = (at: string) => formatDate(lagosToday(new Date(at)));

/**
 * The person page's joining or leaving list (slice 2.3). The database leaves out a task this viewer may not
 * know the answer to, and one's own list but for an owner, who reads it and ticks nothing.
 */
export async function ChecklistsSection({
  ctx,
  workerId,
  workerActive,
  startDate,
  endDate,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  workerActive: boolean;
  startDate: string;
  endDate: string | null;
}) {
  if (!canSeeArea(ctx.access, "people")) return null;
  if (!(await getStaffParts(ctx.organisationId)).checklists) return null;
  const { own, lists, can_start } = await loadPersonChecklists(
    ctx.supabase,
    ctx.organisationId,
    workerId,
  );
  if (lists.length === 0 && can_start.length === 0 && !own) return null;
  const open = lists.filter((l) => l.status === "open");
  const closed = lists.filter((l) => l.status !== "open");
  const seesAll = neverShown(ctx.access) === null;
  const left = open.flatMap((l) => l.tasks).filter((t) => t.state === "open").length;
  // The start date or last day when a list could still count from it, else today.
  const own_date = workerActive ? startDate : (endDate ?? ctx.today);
  const from = own_date >= addDays(ctx.today, -59) ? own_date : ctx.today;
  return (
    <Section
      id="checklists"
      title="Joining and leaving"
      description={
        // One's own: whether there is a list isn't theirs to read here.
        own && lists.length === 0
          ? undefined
          : open.length === 0
            ? "No list open."
            : left === 0
              ? `${nothingLeft(ctx.access)}.`
              : `${left} ${left === 1 ? "task" : "tasks"} left${seesAll ? "" : " that you can see"}.`
      }
    >
      {own ? (
        <p className="m-0 text-sm text-fg-muted">
          Somebody else looks after your own list. What it asks of you is under My to-do list.
        </p>
      ) : null}
      {can_start.length > 0 ? (
        <StartChecklistForm
          workerId={workerId}
          templates={can_start}
          dateLabel={workerActive ? "Start date to count from" : "Last day to count from"}
          date={from}
        />
      ) : null}
      {open.map((l) => (
        <Checklist key={l.id} list={l} seesAll={seesAll} />
      ))}
      {closed.length > 0 ? (
        <details>
          <summary className="cursor-pointer py-3 text-sm font-medium text-fg-muted">
            Closed lists · {closed.length}
          </summary>
          <div className="mt-2 flex flex-col gap-6">
            {closed.map((l) => (
              <Checklist key={l.id} list={l} seesAll={seesAll} />
            ))}
          </div>
        </details>
      ) : null}
      {lists.length > 0 && neverShown(ctx.access) ? (
        <p className="m-0 text-xs text-fg-muted">{neverShown(ctx.access)}</p>
      ) : null}
    </Section>
  );
}

function Checklist({ list, seesAll }: { list: PersonChecklist; seesAll: boolean }) {
  const counted = list.tasks.filter((t) => t.state === "open" || t.state === "done");
  const done = counted.filter((t) => t.state === "done").length;
  return (
    <div className="flex flex-col gap-3" data-testid={`checklist-${list.kind}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h3 className="m-0 text-base font-semibold break-words">{list.name}</h3>
        <span className="text-sm text-fg-muted tabular-nums">
          {counted.length > 0
            ? `${done} of ${counted.length}${seesAll ? "" : " you can see"} done · `
            : ""}
          {/* Not "Joining" twice, under a list of that name. */}
          {list.name === CHECKLIST_KIND_LABELS[list.kind]
            ? ""
            : `${CHECKLIST_KIND_LABELS[list.kind].toLowerCase()} `}
          {formatDate(list.counts_from)}
        </span>
      </div>
      {list.ended_why ? (
        <p className="m-0 text-sm">
          {endedWords[list.ended_why]}
          {list.ended_at ? `, ${day(list.ended_at)}` : ""}
          {list.ended_by ? `, by ${list.ended_by}` : ""}.{list.reason ? ` “${list.reason}”` : ""}
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {list.tasks.map((t) => (
          <Task key={t.task_id} task={t} />
        ))}
      </ul>
      {list.status === "open" ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
          <p className="m-0 text-xs text-fg-muted">
            Nothing here holds up work, pay or final pay. The list closes by itself on{" "}
            {formatDate(list.closes_on)}.
          </p>
          {list.can_stop ? <StopChecklistForm checklistId={list.id} name={list.name} /> : null}
        </div>
      ) : null}
    </div>
  );
}

function Task({ task }: { task: ChecklistTask }) {
  const status = taskStatus(task, (iso) => (iso.length > 10 ? day(iso) : formatDate(iso)));
  const buttons = task.can_tick || task.can_skip;
  return (
    <li
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3"
      data-testid="checklist-task"
      data-state={task.state}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[15px] font-semibold break-words">{task.title}</span>
        <Status tone={status.tone} className="whitespace-normal">
          {status.text}
        </Status>
        {task.note ? <span className="text-sm break-words">“{task.note}”</span> : null}
        {task.state === "open" ? (
          <span className="text-sm break-words text-fg-muted">
            {whoseTask(task)}
            {task.check_kind ? " · the app ticks it" : ""}
          </span>
        ) : null}
      </div>
      {buttons && task.state !== "past" && task.state !== "none" ? (
        <TaskButtons
          taskId={task.task_id}
          title={task.title}
          state={task.state}
          checked={task.check_kind !== null}
          canTick={task.can_tick}
          canSkip={task.can_skip}
        />
      ) : null}
    </li>
  );
}
