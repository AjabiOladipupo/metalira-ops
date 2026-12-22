"use client";

import { useSay } from "@/components/words";
import Link from "next/link";
import { useState } from "react";

import { Field, SelectField } from "@/components/form";

interface Values {
  kind: string;
  type: string;
  who: string;
}

/**
 * The Anomalies step's filters (slice PR.1): kind, type and worker name, sent as a plain GET form
 * so they stay in the URL. The fields follow the URL's values: a soft navigation (Clear filters,
 * the step links) shows what the page was rendered with, never a field's old value.
 */
export function AnomalyFilterForm({
  action,
  current,
  kindOptions,
  typeOptions,
  typePlaceholder,
  clearHref,
}: {
  action: string;
  current: Values;
  kindOptions: { value: string; label: string }[];
  typeOptions: { value: string; label: string }[];
  typePlaceholder: string;
  /** The URL without filters, or null when none is set. */
  clearHref: string | null;
}) {
  const say = useSay();
  const [values, setValues] = useState<Values>(current);
  const [rendered, setRendered] = useState<Values>(current);
  if (
    rendered.kind !== current.kind ||
    rendered.type !== current.type ||
    rendered.who !== current.who
  ) {
    setRendered(current);
    setValues(current);
  }
  return (
    <form
      method="get"
      action={action}
      aria-label="Filter anomalies"
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] items-end gap-3 rounded-xl border border-line p-4"
    >
      <input type="hidden" name="step" value="anomalies" />
      <SelectField
        label="Kind"
        name="sev"
        value={values.kind}
        onChange={(e) => setValues((v) => ({ ...v, kind: e.target.value }))}
        options={kindOptions}
      />
      <SelectField
        label="Type"
        name="type"
        value={values.type}
        onChange={(e) => setValues((v) => ({ ...v, type: e.target.value }))}
        placeholder={typePlaceholder}
        options={typeOptions}
      />
      <Field
        label={say("{Worker|adj} name")}
        name="who"
        maxLength={80}
        value={values.who}
        onChange={(e) => setValues((v) => ({ ...v, who: e.target.value }))}
        placeholder={say("Any {worker}")}
        autoComplete="off"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className="inline-flex h-11 items-center rounded-lg border border-foreground bg-foreground px-4 text-sm font-semibold text-background"
        >
          Filter
        </button>
        {clearHref ? (
          <Link
            href={clearHref}
            className="inline-flex h-11 items-center rounded-lg border border-line px-4 text-sm font-medium text-foreground no-underline hover:bg-surface hover:text-foreground"
          >
            Clear filters
          </Link>
        ) : null}
      </div>
    </form>
  );
}
