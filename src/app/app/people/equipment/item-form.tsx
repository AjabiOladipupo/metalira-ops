"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { CONDITION_OPTIONS } from "@/lib/equipment";
import {
  saveEquipmentItemAction,
  stopEquipmentItemAction,
} from "@/server/people/equipment-actions";

export interface KindChoice {
  id: string;
  name: string;
  counted: boolean;
}

export interface ItemNow {
  id: string;
  kindId: string;
  name: string;
  tag: string;
  counted: boolean;
  stopped: boolean;
  /** Somebody confirmed it under the name it has now. */
  asksAgain: boolean;
}

/** Adds an item, or corrects the kind, name and tag of one. After adding, the kind stays for the next. */
export function EquipmentItemForm({
  kinds,
  item,
  value,
  onDone,
}: {
  kinds: readonly KindChoice[];
  item?: ItemNow;
  /** What it cost, as typed; undefined when this person doesn't see it. */
  value?: string;
  onDone?: () => void;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [kindId, setKindId] = useState(item?.kindId ?? "");
  const [error, setError] = useState<{
    message: string;
    fields?: Partial<Record<string, string>>;
  }>();
  const [added, setAdded] = useState<{ id: string; label: string } | null>(null);
  const [pending, start] = useTransition();
  const kind = kinds.find((k) => k.id === kindId);
  const counted = item?.counted ?? kind?.counted ?? false;
  const fields = error?.fields;
  return (
    <form
      ref={form}
      noValidate
      aria-label={item ? "Correct this item" : "Add equipment"}
      className="flex max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        setError(undefined);
        setAdded(null);
        start(async () => {
          try {
            const result = await saveEquipmentItemAction({
              ...f,
              kindId,
              itemId: item?.id ?? "",
            });
            if (!result.ok) return setError(result);
            if (item) onDone?.();
            else {
              setAdded({
                id: result.id,
                label: [String(f.name || kind?.name || ""), String(f.tag ?? "")]
                  .filter(Boolean)
                  .join(" "),
              });
              form.current?.reset();
            }
            router.refresh();
          } catch {
            setError({ message: "That was not saved. Check your connection and try again." });
          }
        });
      }}
    >
      <SelectField
        label="Kind"
        name="kindId"
        placeholder="Choose"
        value={kindId}
        onChange={(e) => setKindId(e.target.value)}
        options={kinds
          .filter((k) => !item || k.counted === item.counted)
          .map((k) => ({ value: k.id, label: k.name }))}
        hint={counted ? "Handed out in numbers: you say how many each person gets." : undefined}
        error={fields?.kindId}
      />
      {counted ? null : (
        <Field
          label="Tag or serial number"
          name="tag"
          maxLength={40}
          autoComplete="off"
          autoCapitalize="characters"
          defaultValue={item?.tag ?? ""}
          hint="How you tell it from the others, such as R-014. No two items share one."
          error={fields?.tag}
        />
      )}
      <Field
        label={counted ? "Name" : "Name (optional)"}
        name="name"
        maxLength={80}
        autoComplete="off"
        defaultValue={item?.name ?? ""}
        placeholder={counted ? "Polo shirt" : "Till key, front counter"}
        error={fields?.name}
      />
      {item || counted ? null : (
        <SelectField
          label="Condition"
          name="condition"
          options={CONDITION_OPTIONS}
          defaultValue="good"
        />
      )}
      {value === undefined ? null : (
        <Field
          label="What it cost (optional, ₦)"
          name="value"
          inputMode="decimal"
          maxLength={30}
          autoComplete="off"
          defaultValue={value}
          hint="For your own reference. It reaches no cost, margin, invoice or pay. Owners, Finance and operations managers see it."
          error={fields?.value}
        />
      )}
      {item?.asksAgain ? (
        <p className="m-0 text-sm font-medium">
          Whoever confirmed it will be asked again if you change its kind, name or tag, even to fix
          the spelling. They confirmed what it says now.
        </p>
      ) : null}
      <FormAlert message={error?.message} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="h-11 rounded-lg px-5" disabled={pending}>
          {pending ? "Saving…" : item ? "Save" : "Add it"}
        </Button>
        {onDone ? (
          <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
      </div>
      {added ? (
        <p role="status" className="m-0 text-[15px]">
          {added.label} added. <Link href={`/app/people/equipment/${added.id}`}>Give it out</Link>,
          or add the next one.
        </p>
      ) : null}
    </form>
  );
}

/** Correcting an item, folded away: it is rare. */
export function EditItem({
  item,
  kinds,
  value,
}: {
  item: ItemNow;
  kinds: readonly KindChoice[];
  value?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  if (open) {
    return (
      <EquipmentItemForm item={item} kinds={kinds} value={value} onDone={() => setOpen(false)} />
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          onClick={() => setOpen(true)}
        >
          Correct the details
        </Button>
        {item.counted ? (
          <Button
            type="button"
            variant="ghost"
            className="h-11 rounded-lg"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setError(undefined);
                const r = await stopEquipmentItemAction({ itemId: item.id, stop: !item.stopped });
                if (!r.ok) return setError(r.message);
                router.refresh();
              })
            }
          >
            {item.stopped ? "Hand it out again" : "Stop handing it out"}
          </Button>
        ) : null}
      </div>
      <FormAlert message={error} />
    </div>
  );
}
