"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  archiveEquipmentKindAction,
  saveEquipmentKindAction,
} from "@/server/people/equipment-actions";
import type { EquipmentKind } from "@/server/people/equipment-data";

const HOW = [
  { value: "no", label: "One by one, each with a tag" },
  { value: "yes", label: "In numbers, such as 2 shirts" },
];

function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const save = (
    run: () => Promise<{ ok: true } | { ok: false; message: string }>,
    after?: () => void,
  ) => {
    setError(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        after?.();
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  };
  return { save, error, pending };
}

/** Adds a kind, or renames one. How it is handed out is fixed: its items were added that way. */
export function KindForm({ kind, onDone }: { kind?: EquipmentKind; onDone?: () => void }) {
  const form = useRef<HTMLFormElement>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { save, error, pending } = useSave();
  return (
    <form
      ref={form}
      noValidate
      aria-label={kind ? `Rename ${kind.name}` : "Add a kind"}
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        setSaved(null);
        save(
          () =>
            saveEquipmentKindAction({
              kindId: kind?.id ?? "",
              name: f.name,
              counted: kind?.counted ?? f.counted,
            }),
          () => {
            if (kind) return onDone?.();
            setSaved(`${String(f.name)} added.`);
            form.current?.reset();
          },
        );
      }}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-4">
        <Field
          label="Name"
          name="name"
          maxLength={60}
          autoComplete="off"
          defaultValue={kind?.name ?? ""}
          placeholder="Till key"
        />
        {kind ? null : (
          <SelectField
            label="Handed out"
            name="counted"
            options={HOW}
            defaultValue="no"
            hint="It can't change later."
          />
        )}
      </div>
      <FormAlert message={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" className="h-11 rounded-lg px-5" disabled={pending}>
          {pending ? "Saving…" : kind ? "Save" : "Add it"}
        </Button>
        {onDone ? (
          <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
        <span role="status" className="text-sm font-medium">
          {saved}
        </span>
      </div>
    </form>
  );
}

export function KindRow({ kind }: { kind: EquipmentKind }) {
  const [open, setOpen] = useState(false);
  const { save, error, pending } = useSave();
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3">
      {open ? (
        <KindForm kind={kind} onDone={() => setOpen(false)} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <span className="flex min-w-0 flex-col">
            <span className="text-[15px] font-semibold break-words">{kind.name}</span>
            <span className="text-sm text-fg-muted">
              {kind.counted ? "In numbers" : "One by one, with a tag"}
            </span>
          </span>
          <span className="flex gap-2">
            {kind.archived ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                aria-label={`Rename ${kind.name}`}
                onClick={() => setOpen(true)}
              >
                Rename
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11"
              disabled={pending}
              aria-label={`${kind.archived ? "Bring back" : "Archive"} ${kind.name}`}
              onClick={() =>
                save(() => archiveEquipmentKindAction({ kindId: kind.id, archive: !kind.archived }))
              }
            >
              {kind.archived ? "Bring back" : "Archive"}
            </Button>
          </span>
        </div>
      )}
      <FormAlert message={error} />
    </li>
  );
}
