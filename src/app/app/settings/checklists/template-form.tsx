"use client";

import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import {
  CHECKLIST_CHECKS,
  CHECKLIST_KINDS,
  CHECKLIST_WHO_LABELS,
  CHECKS,
  MAX_CHECKLIST_DAYS,
  MAX_CHECKLIST_TASKS,
  dayWords,
  whoFor,
  type ChecklistCheck,
  type ChecklistKind,
  type ChecklistTemplate,
  type ChecklistWho,
} from "@/lib/checklists";
import { WORKER_CATEGORY_LABELS, WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import {
  archiveChecklistTemplateAction,
  saveChecklistTemplateAction,
} from "@/server/people/checklist-actions";

export interface TemplateChoices {
  managers: readonly { id: string; name: string; checks: readonly ChecklistCheck[] }[];
  departments: readonly { value: string; label: string }[];
  types: readonly {
    id: string;
    name: string;
    restricted: boolean;
    hrOnly: boolean;
    managerReads: boolean;
  }[];
  documents: boolean;
  letters: boolean;
  equipment: boolean;
}

interface TaskDraft {
  key: number;
  title: string;
  check: ChecklistCheck | null;
  documentTypeId: string;
  /** For a type archived since. */
  typeName: string | null;
  who: ChecklistWho;
  managerUserId: string;
  days: string;
}

let keys = 0;
const blank = (): TaskDraft => ({
  key: (keys += 1),
  title: "",
  check: null,
  documentTypeId: "",
  typeName: null,
  who: "hr",
  managerUserId: "",
  days: "0",
});

const draftsOf = (t: ChecklistTemplate): TaskDraft[] =>
  t.tasks.map((k) => ({
    key: (keys += 1),
    title: k.title ?? "",
    check: k.check,
    documentTypeId: k.document_type_id ?? "",
    typeName: k.document_type,
    who: k.who,
    managerUserId: k.manager_user_id ?? "",
    days: String(k.days),
  }));

/** "Contract signed", or "ID copy on file". */
function taskName(t: Pick<TaskDraft, "title" | "check" | "typeName">): string {
  if (t.check === null) return t.title;
  return t.check === "document" ? `${t.typeName ?? "A document"} on file` : CHECKS[t.check].label;
}

const partOff = (check: ChecklistCheck | null, c: TemplateChoices): string | null =>
  check === "document" && !c.documents
    ? "Documents"
    : check === "contract" && !c.letters
      ? "Letters"
      : check === "equipment" && !c.equipment
        ? "Equipment"
        : null;

export function NewTemplate({ choices }: { choices: TemplateChoices }) {
  const [kind, setKind] = useState<ChecklistKind | null>(null);
  if (kind) return <TemplateForm kind={kind} choices={choices} onDone={() => setKind(null)} />;
  return (
    <div className="flex flex-wrap gap-2">
      {CHECKLIST_KINDS.map((k) => (
        <Button
          key={k}
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          onClick={() => setKind(k)}
        >
          {k === "joiner" ? "For people joining" : "For people leaving"}
        </Button>
      ))}
    </div>
  );
}

function TemplateForm({
  template,
  kind,
  choices,
  onDone,
}: {
  template?: ChecklistTemplate;
  kind: ChecklistKind;
  choices: TemplateChoices;
  onDone: () => void;
}) {
  const router = useRouter();
  const say = useSay();
  const [appliesTo, setAppliesTo] = useState(template?.applies_to ?? "everyone");
  const [tasks, setTasks] = useState<TaskDraft[]>(() =>
    template ? draftsOf(template) : [blank()],
  );
  const [error, setError] = useState<string | undefined>();
  const [pending, begin] = useTransition();
  const change = (key: number, over: Partial<TaskDraft>) =>
    setTasks((all) => all.map((t) => (t.key === key ? { ...t, ...over } : t)));
  const move = (i: number, by: number) =>
    setTasks((all) => {
      const next = [...all];
      const [t] = next.splice(i, 1);
      next.splice(i + by, 0, t!);
      return next;
    });

  return (
    <form
      noValidate
      aria-label={template ? `Change ${template.name}` : "Write a list"}
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        setError(undefined);
        begin(async () => {
          try {
            const result = await saveChecklistTemplateAction({
              templateId: template?.id ?? "",
              version: template?.version ?? null,
              kind,
              name: f.get("name"),
              appliesTo,
              departmentIds: f.getAll("departmentIds"),
              categories: f.getAll("categories"),
              tasks: tasks.map((t) => ({
                title: t.check ? null : t.title,
                check: t.check,
                documentTypeId: t.documentTypeId,
                who: t.who,
                managerUserId: t.managerUserId,
                days: t.check === "final_pay" ? 0 : t.days,
              })),
            });
            if (!result.ok) return setError(result.message);
            router.refresh();
            onDone();
          } catch {
            setError("That was not saved. Check your connection and try again.");
          }
        });
      }}
    >
      <div className="flex flex-wrap gap-4">
        <Field
          label="Name of the list"
          name="name"
          defaultValue={template?.name ?? ""}
          maxLength={80}
          placeholder={kind === "joiner" ? "For example Drivers joining" : "For example Leaving"}
          className="min-w-[240px] flex-1"
        />
        <SelectField
          label="Who it is for"
          value={appliesTo}
          onChange={(e) => setAppliesTo(e.target.value as typeof appliesTo)}
          options={[
            { value: "everyone", label: "Everyone" },
            { value: "departments", label: "Some departments" },
            { value: "categories", label: say("Some {staff|adj} categories") },
          ]}
          className="min-w-[220px]"
        />
      </div>
      {appliesTo === "departments" ? (
        choices.departments.length > 0 ? (
          <Ticks
            legend="Departments, each with those under it"
            name="departmentIds"
            options={choices.departments}
            on={template?.department_ids ?? []}
          />
        ) : (
          <p className="m-0 text-sm">Your company has no departments yet.</p>
        )
      ) : null}
      {appliesTo === "categories" ? (
        <Ticks
          legend={say("{Staff|adj} categories")}
          name="categories"
          options={WORKER_CATEGORY_OPTIONS}
          on={template?.categories ?? []}
        />
      ) : null}

      <ol className="m-0 flex list-none flex-col gap-3 p-0" aria-label="Tasks">
        {tasks.map((t, i) => (
          <TaskRow
            key={t.key}
            task={t}
            n={i + 1}
            kind={kind}
            choices={choices}
            taken={tasks.filter((x) => x.key !== t.key).map((x) => x.check)}
            onChange={(over) => change(t.key, over)}
            onUp={i > 0 ? () => move(i, -1) : undefined}
            onDown={i < tasks.length - 1 ? () => move(i, 1) : undefined}
            onRemove={
              tasks.length > 1 ? () => setTasks(tasks.filter((x) => x.key !== t.key)) : undefined
            }
          />
        ))}
      </ol>
      {tasks.length < MAX_CHECKLIST_TASKS ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start rounded-lg"
          onClick={() => setTasks([...tasks, blank()])}
        >
          Add a task
        </Button>
      ) : null}
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg px-5" disabled={pending}>
          {pending ? "Saving…" : template ? "Save for new lists" : "Save the list"}
        </Button>
        <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TaskRow({
  task,
  n,
  kind,
  choices,
  taken,
  onChange,
  onUp,
  onDown,
  onRemove,
}: {
  task: TaskDraft;
  n: number;
  kind: ChecklistKind;
  choices: TemplateChoices;
  taken: readonly (ChecklistCheck | null)[];
  onChange: (over: Partial<TaskDraft>) => void;
  onUp?: () => void;
  onDown?: () => void;
  onRemove?: () => void;
}) {
  const type = choices.types.find((t) => t.id === task.documentTypeId);
  const who = whoFor(kind, task.check, type);
  const checks = CHECKLIST_CHECKS.filter(
    (c) =>
      c === task.check ||
      (CHECKS[c].kinds.includes(kind) &&
        (c === "document" ? choices.types.length > 0 : !taken.includes(c)) &&
        (c !== "equipment" || choices.equipment)),
  );
  // Only managers whose role shows what this task is about.
  const managers = choices.managers.filter(
    (m) =>
      task.check === null ||
      m.checks.includes(task.check) ||
      (task.check === "document" && type?.managerReads),
  );
  const off = partOff(task.check, choices);
  const days = Number(task.days);

  /** Keeps whoever does it when they still can, else HR. */
  const set = (over: Partial<TaskDraft>) => {
    const next = { ...task, ...over };
    const can = whoFor(
      kind,
      next.check,
      choices.types.find((t) => t.id === next.documentTypeId),
    );
    onChange({ ...over, ...(can.includes(next.who) ? {} : { who: "hr" as const }) });
  };

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">Task {n}</span>
        <span className="flex gap-1">
          <IconButton label={`Move task ${n} up`} onClick={onUp}>
            <ArrowUp strokeWidth={1.75} className="size-4" aria-hidden />
          </IconButton>
          <IconButton label={`Move task ${n} down`} onClick={onDown}>
            <ArrowDown strokeWidth={1.75} className="size-4" aria-hidden />
          </IconButton>
          <IconButton label={`Take out task ${n}`} onClick={onRemove}>
            <X strokeWidth={1.75} className="size-4" aria-hidden />
          </IconButton>
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-3">
        <SelectField
          label="How it is ticked"
          value={task.check ?? ""}
          onChange={(e) =>
            set({ check: (e.target.value || null) as ChecklistCheck | null, documentTypeId: "" })
          }
          options={[
            { value: "", label: "By a person" },
            ...checks.map((c) => ({ value: c, label: `The app: ${CHECKS[c].label}` })),
          ]}
        />
        {task.check === null ? (
          <Field
            label="What to do"
            value={task.title}
            maxLength={120}
            className="sm:col-span-2"
            placeholder={
              kind === "joiner" ? "For example Give a uniform" : "For example Take the keys back"
            }
            onChange={(e) => onChange({ title: e.target.value })}
          />
        ) : task.check === "document" ? (
          <SelectField
            label="Which document"
            value={task.documentTypeId}
            placeholder="Choose a type"
            onChange={(e) => set({ documentTypeId: e.target.value })}
            options={[
              ...choices.types.map((t) => ({ value: t.id, label: t.name })),
              ...(task.documentTypeId && !type
                ? [{ value: task.documentTypeId, label: `${task.typeName ?? "A type"} (archived)` }]
                : []),
            ]}
          />
        ) : null}
        <SelectField
          label="Who does it"
          value={task.who}
          onChange={(e) => onChange({ who: e.target.value as ChecklistWho })}
          options={who.map((w) => ({ value: w, label: CHECKLIST_WHO_LABELS[w] }))}
        />
        {task.who === "manager" ? (
          <SelectField
            label="Which manager"
            value={task.managerUserId}
            placeholder="Choose a manager"
            onChange={(e) => onChange({ managerUserId: e.target.value })}
            options={managers.map((m) => ({ value: m.id, label: m.name }))}
          />
        ) : null}
        {task.check === "final_pay" ? null : (
          <Field
            label={kind === "joiner" ? "Days from the start date" : "Days from the last day"}
            type="number"
            inputMode="numeric"
            min={-MAX_CHECKLIST_DAYS}
            max={MAX_CHECKLIST_DAYS}
            value={task.days}
            onChange={(e) => onChange({ days: e.target.value })}
            hint={
              Number.isInteger(days) && Math.abs(days) <= MAX_CHECKLIST_DAYS
                ? `${dayWords(kind, days)}. Use a minus for before.`
                : `Up to ${MAX_CHECKLIST_DAYS} days before or after.`
            }
          />
        )}
      </div>
      {task.check ? (
        <p className="m-0 text-sm text-fg-muted">
          {CHECKS[task.check].hint}
          {off
            ? ` ${off} is off now, so on a new list somebody ticks this by hand instead. The same people see it.`
            : ""}
        </p>
      ) : null}
    </li>
  );
}

function IconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick?: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={label}
      title={label}
      disabled={!onClick}
      onClick={onClick}
      className="size-11 rounded-lg p-0"
    >
      {children}
    </Button>
  );
}

function Ticks({
  legend,
  name,
  options,
  on,
}: {
  legend: string;
  name: string;
  options: readonly { value: string; label: string }[];
  on: readonly string[];
}) {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-1 p-0 text-[13px] font-medium">{legend}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-x-4">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]"
          >
            <input
              type="checkbox"
              name={name}
              value={o.value}
              defaultChecked={on.includes(o.value)}
              className="size-[18px] shrink-0 accent-foreground"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function forWhom(t: ChecklistTemplate, choices: TemplateChoices): string {
  if (t.applies_to === "everyone") return "Everyone";
  const names =
    t.applies_to === "departments"
      ? t.department_ids.map(
          (id) =>
            choices.departments.find((d) => d.value === id)?.label ?? "a department since removed",
        )
      : t.categories.map(
          (c) => WORKER_CATEGORY_LABELS[c as keyof typeof WORKER_CATEGORY_LABELS] ?? c,
        );
  return names.join(", ");
}

/** One list: who it is for, its tasks in order, and Change and Archive. */
export function TemplateCard({
  template,
  choices,
}: {
  template: ChecklistTemplate;
  choices: TemplateChoices;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, begin] = useTransition();
  const archived = template.status === "archived";
  const gone = template.tasks.filter((t) => t.manager_gone).length;

  function archive(on: boolean) {
    setError(undefined);
    begin(async () => {
      try {
        const result = await archiveChecklistTemplateAction({
          templateId: template.id,
          archive: on,
        });
        if (!result.ok) return setError(result.message);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }

  return (
    <li
      className="flex flex-col gap-4 rounded-xl border border-line px-4 py-4"
      data-testid="checklist-template"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="m-0 text-[15px] font-semibold break-words">{template.name}</h3>
          <span className="text-sm break-words text-fg-muted">
            {forWhom(template, choices)} · {template.tasks.length}{" "}
            {template.tasks.length === 1 ? "task" : "tasks"}
            {template.open > 0 ? ` · ${template.open} open now` : ""}
          </span>
          {gone > 0 && !archived ? (
            <Status tone="action">
              {gone === 1 ? "A task is" : `${gone} tasks are`} given to a manager who can&apos;t do
              it now, so HR gets {gone === 1 ? "it" : "them"}
            </Status>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {archived ? (
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              disabled={pending}
              aria-label={`Bring back ${template.name}`}
              onClick={() => archive(false)}
            >
              Bring back
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-lg"
                aria-expanded={open}
                aria-label={`Change ${template.name}`}
                onClick={() => setOpen(!open)}
              >
                Change
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="h-11 rounded-lg"
                disabled={pending}
                aria-label={`Archive ${template.name}`}
                onClick={() => archive(true)}
              >
                Archive
              </Button>
            </>
          )}
        </div>
      </div>
      <FormAlert message={error} />
      {open ? (
        <div className="border-t border-line pt-4">
          <TemplateForm
            template={template}
            kind={template.kind}
            choices={choices}
            onDone={() => setOpen(false)}
          />
        </div>
      ) : archived ? null : (
        <ol className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm">
          {template.tasks.map((t, i) => (
            <li key={i} className="flex flex-wrap gap-x-2">
              <span className="font-medium break-words">
                {taskName({ title: t.title ?? "", check: t.check, typeName: t.document_type })}
              </span>
              <span className="text-fg-muted">
                {t.who === "manager" ? t.manager : CHECKLIST_WHO_LABELS[t.who]}
                {t.manager_gone ? " (now HR)" : ""} ·{" "}
                {dayWords(template.kind, t.days).toLowerCase()}
                {t.check ? " · the app ticks it" : ""}
                {t.document_type_archived ? " · left out: the type is archived" : ""}
              </span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}
