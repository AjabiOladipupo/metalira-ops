"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { deleteReportAction, saveReportAction } from "@/server/reports/builder-actions";

const LIST = "/app/reports";
const FAILED = "That wasn't saved. Check your connection and try again.";

/** Save the layout on screen: as a new report, or over the one opened when it is the person's to change. */
export function SaveReport({
  query,
  saved,
}: {
  query: string;
  saved: { id: string; name: string } | null;
}) {
  const router = useRouter();
  const [name, setName] = useState(saved?.name ?? "");
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState(false);
  const [pending, start] = useTransition();

  function run(change: () => ReturnType<typeof saveReportAction>, then: (id: string) => void) {
    setError(undefined);
    setDone(false);
    start(async () => {
      try {
        const result = await change();
        if (!result.ok) return setError(result.message);
        then(result.id);
        router.refresh();
      } catch {
        setError(FAILED);
      }
    });
  }

  return (
    <form
      aria-label="Save this report"
      className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => saveReportAction({ reportId: saved?.id ?? null, name, query }),
          (id) => {
            setDone(true);
            router.replace(`${LIST}/build?saved=${id}`);
          },
        );
      }}
    >
      <div className="max-w-md">
        <Field
          label="Report name"
          name="name"
          value={name}
          maxLength={60}
          required
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <p className="m-0 max-w-xl text-sm text-fg-muted">
        Only the layout is saved and shared. Each person sees the figures their own role allows.
      </p>
      <FormAlert message={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending} className="h-11 rounded-lg">
          {saved ? "Save changes" : "Save report"}
        </Button>
        {saved ? (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            className="h-11 rounded-lg"
            onClick={() => {
              if (!window.confirm(`Delete the report "${saved.name}"?`)) return;
              run(
                () => deleteReportAction({ reportId: saved.id }),
                () => router.push(`${LIST}/build`),
              );
            }}
          >
            Delete report
          </Button>
        ) : null}
        {done ? (
          <span role="status" className="text-sm text-fg-muted">
            Saved.
          </span>
        ) : null}
      </div>
    </form>
  );
}
