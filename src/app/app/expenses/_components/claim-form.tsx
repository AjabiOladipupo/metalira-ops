"use client";

import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import {
  EXPENSE_CATEGORIES,
  EXPENSE_NOT_CLAIMABLE,
  MAX_RECEIPT_BYTES,
  RECEIPT_MAX_SIDE,
  type Named,
} from "@/lib/expenses";
import { keepForm } from "@/lib/keep-form";
import { openPhoto, shrinkPhoto } from "@/lib/shrink-photo";
import { sendExpenseAction, type ExpenseActionState } from "@/server/people/expense-actions";

const INPUT =
  "h-12 w-full min-w-0 rounded-xl border border-line bg-background px-3 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

/** The chosen photo, drawn smaller on the phone, which also leaves behind where it was taken. */
async function smaller(file: File): Promise<Blob | null> {
  const bitmap = await openPhoto(file);
  if (!bitmap) return null;
  try {
    return (await shrinkPhoto(bitmap, RECEIPT_MAX_SIDE, MAX_RECEIPT_BYTES))?.blob ?? null;
  } finally {
    bitmap.close();
  }
}

/** "Send claim": the worker app and a linked manager's My expenses. */
export function ExpenseClaimForm({ sites, today }: { sites: Named[]; today: string }) {
  const say = useSay();
  const [state, action] = useActionState(async (prev: ExpenseActionState, data: FormData) => {
    const file = data.get("photo");
    if (file instanceof File && file.size > 0) {
      const photo = await smaller(file);
      if (!photo) return { ok: false as const, message: "That photo could not be read." };
      data.set("photo", photo, "receipt");
    }
    return sendExpenseAction(prev, data);
  }, null);

  return (
    <div className="flex flex-col gap-3">
      <form
        action={action}
        onReset={keepForm(state)}
        className="flex flex-col gap-3"
        data-testid="expense-form"
      >
        <label className="flex flex-col gap-1 text-sm font-medium">
          Photo of the receipt
          <input
            type="file"
            name="photo"
            accept="image/*"
            required
            className="min-h-11 w-full min-w-0 text-base"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Amount (₦)
          <input name="amount" inputMode="decimal" required className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Date on the receipt
          <input type="date" name="spentOn" max={today} required className={INPUT} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          What kind
          <select name="category" required defaultValue="" className={INPUT}>
            <option value="" disabled>
              Choose one
            </option>
            {EXPENSE_CATEGORIES.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          What it was for
          <input name="note" required minLength={3} maxLength={200} className={INPUT} />
        </label>
        {sites.length > 0 ? (
          <label className="flex flex-col gap-1 text-sm font-medium">
            {say("Where (if it was for one {site})")}
            <select name="siteId" defaultValue="" className={INPUT}>
              <option value="">{say("No particular {site}")}</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <p className="m-0 text-sm text-fg-muted">{EXPENSE_NOT_CLAIMABLE}</p>
        <SubmitButton pendingLabel="Sending…" size="lg">
          Send claim
        </SubmitButton>
      </form>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </div>
  );
}

export function ExpenseFormToggle(props: { sites: Named[]; today: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button type="button" className="h-12 rounded-xl" onClick={() => setOpen(true)}>
        New claim
      </Button>
    );
  }
  return <ExpenseClaimForm {...props} />;
}
