"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import { MAX_GROUP_NAME, hasRule, type PeopleGroup } from "@/lib/people-groups";
import { deleteGroupAction, saveGroupAction } from "@/server/people/group-actions";

type Option = { value: string; label: string };
const LIST = "/app/people/groups";
const FAILED = "That wasn't saved. Check your connection and try again.";

const FOLLOWS = "A letter reaches people who join this group.";

/** Make or change a group: a name and ticks. Nothing ticked in a kind means that kind doesn't matter. */
export function GroupForm({
  group,
  letterFollows,
  sites,
  departments,
  jobTitles,
}: {
  group: PeopleGroup | null;
  letterFollows: boolean;
  sites: readonly Option[];
  departments: readonly Option[];
  jobTitles: readonly Option[];
}) {
  const router = useRouter();
  const say = useSay();
  const [name, setName] = useState(group?.name ?? "");
  const [siteIds, setSiteIds] = useState<readonly string[]>(group?.siteIds ?? []);
  const [departmentIds, setDepartmentIds] = useState<readonly string[]>(group?.departmentIds ?? []);
  const [titles, setTitles] = useState<readonly string[]>(group?.jobTitles ?? []);
  const [categories, setCategories] = useState<readonly string[]>(group?.categories ?? []);
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const rules = { siteIds, departmentIds, jobTitles: titles, categories };

  function save() {
    setError(undefined);
    start(async () => {
      try {
        const result = await saveGroupAction({ groupId: group?.id ?? null, name, ...rules });
        if (!result.ok) return setError(result.message);
        router.push(LIST);
        router.refresh();
      } catch {
        setError(FAILED);
      }
    });
  }

  return (
    <form
      aria-label={group ? `Change ${group.name}` : "New group"}
      className="flex flex-col gap-5 rounded-xl border border-line p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {letterFollows ? <p className="m-0 text-sm">{FOLLOWS}</p> : null}
      <div className="max-w-md">
        <Field
          label="Group name"
          name="name"
          value={name}
          maxLength={MAX_GROUP_NAME}
          required
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <p className="m-0 max-w-xl text-sm text-fg-muted">
        Somebody is in the group when they match any tick in each list you use. Leave a list
        untouched and it doesn&apos;t matter.
      </p>
      <Ticks legend={say("{Sites}")} options={sites} values={siteIds} onChange={setSiteIds} />
      <Ticks
        legend="Departments"
        hint="Each with the departments under it."
        options={departments}
        values={departmentIds}
        onChange={setDepartmentIds}
      />
      <Ticks legend="Job titles" options={jobTitles} values={titles} onChange={setTitles} />
      <Ticks
        legend="Categories"
        options={WORKER_CATEGORY_OPTIONS}
        values={categories}
        onChange={setCategories}
      />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="h-11 rounded-lg px-5"
          disabled={pending || !name.trim() || !hasRule(rules)}
        >
          {pending ? "Saving…" : "Save group"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          disabled={pending}
          onClick={() => router.push(LIST)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Ticks({
  legend,
  hint,
  options,
  values,
  onChange,
}: {
  legend: string;
  hint?: string;
  options: readonly Option[];
  values: readonly string[];
  onChange: (values: string[]) => void;
}) {
  if (options.length === 0) return null;
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[13px] font-medium">{legend}</legend>
      <div className="grid max-h-56 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))] gap-x-4 overflow-y-auto">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]"
          >
            <input
              type="checkbox"
              data-kept
              checked={values.includes(o.value)}
              onChange={(e) =>
                onChange(
                  e.target.checked ? [...values, o.value] : values.filter((v) => v !== o.value),
                )
              }
              className="size-[18px] shrink-0 accent-foreground"
            />
            <span className="min-w-0 break-words">{o.label}</span>
          </label>
        ))}
      </div>
      {hint ? <p className="m-0 mt-1 text-xs text-fg-muted">{hint}</p> : null}
    </fieldset>
  );
}

/** Delete, asked twice. */
export function DeleteGroup({
  id,
  name,
  letterFollows,
}: {
  id: string;
  name: string;
  letterFollows: boolean;
}) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();

  function remove() {
    setError(undefined);
    start(async () => {
      try {
        const result = await deleteGroupAction({ groupId: id });
        if (!result.ok) return setError(result.message);
        router.refresh();
      } catch {
        setError(FAILED);
      }
    });
  }

  if (!asking) {
    return (
      <Button
        type="button"
        variant="ghost"
        className="h-11 rounded-lg"
        aria-label={`Delete ${name}`}
        onClick={() => setAsking(true)}
      >
        Delete
      </Button>
    );
  }
  return (
    <div className="flex w-full flex-col gap-2">
      <p className="m-0 text-sm">
        Delete “{name}”? Nobody&apos;s record changes.
        {letterFollows ? ` ${FOLLOWS} Deleting the group stops that.` : null}
      </p>
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="h-11 rounded-lg px-5" disabled={pending} onClick={remove}>
          {pending ? "Deleting…" : "Delete group"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          disabled={pending}
          onClick={() => setAsking(false)}
        >
          Keep it
        </Button>
      </div>
    </div>
  );
}
