"use client";

import { labelInWords } from "@/lib/label-words";
import { useSay } from "@/components/words";
import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { keepForm } from "@/lib/keep-form";
import {
  COST_EVIDENCE_BUCKET,
  COST_SCHEDULES,
  COST_SCHEDULE_LABELS,
  COST_TAG_KINDS,
  COST_TAG_LABELS,
  type CostSchedule,
  type CostTagKind,
} from "@/lib/revenue/costs";
import { createBrowserSupabase } from "@/lib/supabase/client";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  costEvidenceLinkAction,
  logCostAction,
  reverseCostAction,
  saveCostCategoryAction,
  seedCostCategoriesAction,
  startCostEvidenceAction,
} from "@/server/revenue/cost-actions";

const GRID = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4";

export interface Option {
  value: string;
  label: string;
}

/**
 * "Log a cost" (slice 7.1): the evidence, if any, goes straight to the private bucket at the path
 * the server gave; the server checks its bytes, then logs the cost and the file together.
 */
export function LogCostForm({
  categories,
  overheadCategoryIds,
  tags,
  projects = [],
  billing = true,
  buying = false,
  today,
}: {
  categories: readonly Option[];
  /** Overhead categories take only the overhead tag; direct ones never take it (MLCSA). */
  overheadCategoryIds: readonly string[];
  tags: Record<Exclude<CostTagKind, "overhead">, readonly Option[]>;
  /** Slice 8.0: projects a cost may be tagged to (never cancelled), as well as what it is for. */
  projects?: readonly Option[];
  /** Slice 12.0: false while Clients and billing is off: no client or contract, nothing rebilled. */
  billing?: boolean;
  /** Slice 6.6: while Buying is on, paid supplier bills are added to Costs by themselves. */
  buying?: boolean;
  today: string;
}) {
  const say = useSay();
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [schedule, setSchedule] = useState<CostSchedule>("one_off");
  const [tagKind, setTagKind] = useState<CostTagKind>("site");
  const [categoryKind, setCategoryKind] = useState<"direct" | "overhead" | null>(null);
  const [phase, setPhase] = useState<"idle" | "uploading" | "checking">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const busy = phase !== "idle";

  async function submit(form: HTMLFormElement) {
    setError(null);
    setDone(null);
    const data = new FormData(form);
    const file = data.get("file");
    const hasFile = file instanceof File && file.size > 0 && Boolean(file.name);
    let upload: { fileId: string; fileExt: string; fileName: string } | null = null;
    if (hasFile) {
      const chosen = checkChosenFile(file);
      if (!chosen.ok) {
        setError({ message: chosen.message, field: "file" });
        return;
      }
      setPhase("uploading");
      const started = await startCostEvidenceAction({ fileName: file.name, size: file.size });
      if (!started.ok) {
        setPhase("idle");
        setError({ message: started.message, field: "file" });
        return;
      }
      const { error: uploadError } = await createBrowserSupabase()
        .storage.from(COST_EVIDENCE_BUCKET)
        .uploadToSignedUrl(started.path, started.token, file, {
          contentType: started.contentType,
        });
      if (uploadError) {
        setPhase("idle");
        setError({
          message: "The upload didn't finish. Check your connection and try again.",
          field: "file",
        });
        return;
      }
      upload = { fileId: started.fileId, fileExt: started.fileExt, fileName: file.name };
    }
    setPhase("checking");
    const text = (name: string) => String(data.get(name) ?? "");
    const saved = await logCostAction({
      categoryId: text("categoryId"),
      amount: text("amount"),
      entryDate: text("entryDate"),
      schedule,
      endMonth: schedule === "recurring_monthly" ? text("endMonth") : "",
      spreadMonths: schedule === "spread" ? text("spreadMonths") : "",
      tagKind,
      tagId: tagKind === "overhead" ? "" : text("tagId"),
      rebillable: tagKind !== "overhead" && data.get("rebillable") === "on",
      description: text("description"),
      projectId: text("projectId") || null,
      fileId: upload?.fileId ?? null,
      fileExt: upload?.fileExt ?? null,
      fileName: upload?.fileName ?? null,
    });
    setPhase("idle");
    if (!saved.ok) {
      const field = Object.entries(saved.fieldErrors ?? {}).find(([, v]) => Boolean(v));
      setError(field ? { message: field[1]!, field: field[0] } : { message: saved.message });
      return;
    }
    form.reset();
    setSchedule("one_off");
    setTagKind("site");
    setDone("Cost logged");
    startTransition(() => router.refresh());
  }

  const fieldError = (name: string) => (error?.field === name ? error.message : undefined);
  const tagOptions = tagKind === "overhead" ? [] : tags[tagKind];

  return (
    <form
      noValidate
      aria-label="Log a cost"
      data-testid="log-cost-form"
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      {/* 7.7 review L5: stock issued from Stores is counted already; a cost at an office is overhead. */}
      <p className="m-0 text-sm text-fg-muted" data-testid="log-cost-stores-note">
        {say(
          "Stock issued from Stores is already counted as materials, so don't log the same materials here. A cost tagged to {an office} counts as overhead.",
        )}
      </p>
      {buying ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="log-cost-bills-note">
          {say(
            "Paying a supplier bill adds it to Costs, so don't log it here as well. If you also receive what you bought into Stores and issue it to {a site}, it is counted a second time.",
          )}
        </p>
      ) : null}
      <div className={GRID}>
        <SelectField
          label="Category"
          name="categoryId"
          required
          placeholder="Choose a category"
          options={categories}
          onChange={(e) => {
            const kind = overheadCategoryIds.includes(e.target.value) ? "overhead" : "direct";
            setCategoryKind(e.target.value ? kind : null);
            if (kind === "overhead") setTagKind("overhead");
            else if (tagKind === "overhead") setTagKind("site");
          }}
          error={fieldError("categoryId")}
        />
        <Field
          label="Amount (₦)"
          name="amount"
          inputMode="decimal"
          required
          hint={
            schedule === "recurring_monthly"
              ? "What it costs each month."
              : schedule === "spread"
                ? "The whole amount, shared over the months."
                : undefined
          }
          error={fieldError("amount")}
        />
        <Field
          label="Date"
          name="entryDate"
          type="date"
          required
          defaultValue={today}
          hint="It counts from this date's month."
          error={fieldError("entryDate")}
        />
        <SelectField
          label="How it is paid"
          name="schedule"
          value={schedule}
          onChange={(e) => setSchedule(e.target.value as CostSchedule)}
          options={COST_SCHEDULES.map((s) => ({ value: s, label: COST_SCHEDULE_LABELS[s] }))}
          error={fieldError("schedule")}
        />
        {schedule === "recurring_monthly" ? (
          <Field
            label="Last month (optional)"
            name="endMonth"
            type="month"
            hint="Leave empty while it runs on."
            error={fieldError("endMonth")}
          />
        ) : null}
        {schedule === "spread" ? (
          <Field
            label="Over how many months"
            name="spreadMonths"
            type="number"
            min={1}
            max={60}
            required
            error={fieldError("spreadMonths")}
          />
        ) : null}
        <SelectField
          label="For"
          name="tagKind"
          value={tagKind}
          onChange={(e) => setTagKind(e.target.value as CostTagKind)}
          options={COST_TAG_KINDS.filter((k) => billing || (k !== "client" && k !== "contract"))
            .filter((k) =>
              categoryKind === null ? true : (k === "overhead") === (categoryKind === "overhead"),
            )
            .map((k) => ({ value: k, label: labelInWords(COST_TAG_LABELS[k], say) }))}
          error={fieldError("tagKind")}
        />
        {tagKind === "overhead" ? null : (
          <SelectField
            key={tagKind}
            label={labelInWords(COST_TAG_LABELS[tagKind], say)}
            name="tagId"
            required
            placeholder={
              tagOptions.length === 0
                ? "None yet"
                : tagKind === "site"
                  ? say("Choose {a site}")
                  : `Choose a ${labelInWords(COST_TAG_LABELS[tagKind], say).toLowerCase()}`
            }
            options={tagOptions}
            error={fieldError("tagId")}
          />
        )}
        <Field
          label="What it was"
          name="description"
          required
          maxLength={200}
          placeholder="Bleach and mops for the quarter"
          error={fieldError("description")}
        />
        {projects.length > 0 ? (
          <SelectField
            label="Project (optional)"
            name="projectId"
            placeholder="No project"
            options={projects}
            hint="Counts the cost on the project too."
            error={fieldError("projectId")}
          />
        ) : null}
        <Field
          label="Receipt or invoice (optional)"
          name="file"
          type="file"
          accept={DOCUMENT_ACCEPT}
          hint={DOCUMENT_TYPE_HINT}
          error={fieldError("file")}
        />
      </div>
      {tagKind === "overhead" || !billing ? null : (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="rebillable" className="size-4" />
          Rebill to the client
        </label>
      )}
      {error && !error.field ? <FormAlert message={error.message} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {phase === "uploading" ? "Uploading…" : phase === "checking" ? "Saving…" : "Log the cost"}
        </Button>
        {done ? (
          <p role="status" className="m-0 text-sm font-medium" data-testid="cost-logged">
            {done}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** Reverse a cost, with the reason. */
export function ReverseCostForm({ entryId }: { entryId: string }) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(reverseCostAction, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Reverse the cost"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="entryId" value={entryId} />
      <Field
        label="Why it is reversed"
        name="reason"
        required
        maxLength={500}
        error={errors?.reason}
      />
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Reversing…" className="sm:w-auto sm:self-start sm:px-5">
        Reverse
      </SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

/** "View file": a 60-second link made on the server. */
export function CostEvidenceButton({ entryId }: { entryId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={busy}
        className="cursor-pointer self-start border-0 bg-transparent p-0 text-sm font-semibold text-signal underline-offset-2 hover:underline disabled:opacity-60"
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          const result = await costEvidenceLinkAction({ entryId });
          setBusy(false);
          if (!result.ok) setMessage(result.message);
          else window.location.assign(result.url);
        }}
      >
        {busy ? "Opening…" : "View file"}
      </button>
      {message ? (
        <span role="alert" className="text-xs font-medium">
          {message}
        </span>
      ) : null}
    </span>
  );
}

/** "Add the suggested categories" for the company's industry. */
export function SeedCategoriesForm() {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    seedCostCategoriesAction,
    null,
  );
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      className="flex flex-col items-center gap-2"
    >
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:px-5">
        Add the suggested categories
      </SubmitButton>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

/** Add a category of the company's own. */
export function AddCategoryForm() {
  const say = useSay();
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    saveCostCategoryAction,
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      aria-label="Add a category"
      className="flex flex-col gap-3"
    >
      <div className={GRID}>
        <Field label="Category name" name="name" required maxLength={80} error={errors?.name} />
        <SelectField
          label="Kind"
          name="kind"
          defaultValue="direct"
          options={[
            { value: "direct", label: say("Direct ({a site}, contract, client or person)") },
            { value: "overhead", label: "Overhead (the company)" },
          ]}
          error={errors?.kind}
        />
      </div>
      {state && !state.ok && state.formError ? <FormAlert message={state.formError} /> : null}
      <SubmitButton pendingLabel="Adding…" className="sm:w-auto sm:self-start sm:px-5">
        Add category
      </SubmitButton>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

/** Archive or restore a category. */
export function ArchiveCategoryButton({
  categoryId,
  archived,
}: {
  categoryId: string;
  archived: boolean;
}) {
  const [state, formAction] = useActionState<CompanyFormState, FormData>(
    saveCostCategoryAction,
    null,
  );
  return (
    <form action={formAction} onReset={keepForm(state)} className="inline-flex flex-col gap-1">
      <input type="hidden" name="categoryId" value={categoryId} />
      <input type="hidden" name="archived" value={archived ? "no" : "yes"} />
      <Button type="submit" variant="outline" size="sm">
        {archived ? "Restore" : "Archive"}
      </Button>
      {state && !state.ok && state.formError ? (
        <span role="alert" className="text-xs font-medium">
          {state.formError}
        </span>
      ) : null}
    </form>
  );
}
