"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { setHeadcountAction } from "@/server/people/headcount-actions";

type Option = { value: string; label: string };

/** The month the table starts from: a plain link to the same page. */
export function FirstMonth({ value, options }: { value: string; options: readonly Option[] }) {
  const router = useRouter();
  return (
    <SelectField
      label="From"
      className="w-full max-w-60"
      value={value}
      options={[...options]}
      onChange={(e) => router.push(`/app/people/headcount?from=${e.target.value}`)}
    />
  );
}

/** Plan a number for one branch or department, from a month. Nothing already entered is changed. */
export function PlanForm({
  sites,
  departments,
  titles,
  months,
  siteWord,
}: {
  sites: readonly Option[];
  departments: readonly Option[];
  titles: readonly string[];
  months: readonly Option[];
  siteWord: string;
}) {
  const router = useRouter();
  const [place, setPlace] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [fromMonth, setFromMonth] = useState(months[0]?.value ?? "");
  const [planned, setPlanned] = useState("");
  const [stop, setStop] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  function submit() {
    setError(undefined);
    setSaved(false);
    const [kind, id] = place.split(":");
    if (!id) return setError(`Choose a ${siteWord.toLowerCase()} or department.`);
    if (!stop && !/^\d{1,5}$/.test(planned.trim())) return setError("Type how many people.");
    start(async () => {
      try {
        const r = await setHeadcountAction({
          siteId: kind === "site" ? id : null,
          departmentId: kind === "department" ? id : null,
          jobTitle,
          fromMonth,
          planned: stop ? null : Number(planned.trim()),
        });
        if (!r.ok) return setError(r.message);
        setSaved(true);
        setPlanned("");
        setStop(false);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }

  return (
    <form
      noValidate
      aria-label="Set a number"
      className="flex w-full max-w-2xl flex-col gap-4 rounded-xl border border-line p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <SelectField
        label={`${siteWord} or department`}
        value={place}
        onChange={(e) => setPlace(e.target.value)}
        options={[
          { value: "", label: "Choose one" },
          ...sites.map((s) => ({ value: `site:${s.value}`, label: s.label })),
          ...departments.map((d) => ({
            value: `department:${d.value}`,
            label: `Department: ${d.label}`,
          })),
        ]}
      />
      <Field
        label="Job title (optional)"
        name="jobTitle"
        value={jobTitle}
        onChange={(e) => setJobTitle(e.target.value)}
        maxLength={200}
        list="headcount-titles"
        autoComplete="off"
        hint="Leave empty to count everyone there."
      />
      <datalist id="headcount-titles">
        {titles.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <SelectField
        label="From month"
        value={fromMonth}
        onChange={(e) => setFromMonth(e.target.value)}
        options={[...months]}
      />
      <Field
        label="People needed"
        name="planned"
        inputMode="numeric"
        value={planned}
        onChange={(e) => setPlanned(e.target.value)}
        disabled={stop}
      />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          data-kept=""
          className="size-4"
          checked={stop}
          onChange={(e) => setStop(e.target.checked)}
        />
        Stop planning this line from that month
      </label>
      <FormAlert message={error} />
      {saved ? (
        <p role="status" className="m-0 text-sm">
          Saved.
        </p>
      ) : null}
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
