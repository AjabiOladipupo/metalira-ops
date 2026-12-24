"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import {
  CONDITION_LABELS,
  CONDITION_OPTIONS,
  MAX_EQUIPMENT_REASON,
  MOST_HELD,
  NOT_FROM_PAY,
  heldWarning,
  itemLabel,
  type Condition,
  type EquipmentAction,
  type EquipmentState,
  type FreeItem,
} from "@/lib/equipment";
import {
  equipmentOnPaperAction,
  findEquipmentAction,
  findEquipmentPersonAction,
  recordEquipmentAction,
  undoEquipmentAction,
} from "@/server/people/equipment-actions";
import type { FoundHolder } from "@/server/people/equipment";

type Result = { ok: true } | { ok: false; message: string };
type Site = { value: string; label: string };

/**
 * Runs one action, then shows what the server now says. `press` is one number for what is on the screen: a
 * second tap, or a retry after a lost connection, records nothing twice. A new one is made once it worked.
 */
function useRecord() {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const press = useRef<string | null>(null);
  function save(run: (press: string) => Promise<Result>, after?: () => void) {
    setError(undefined);
    press.current ??= crypto.randomUUID();
    const number = press.current;
    start(async () => {
      try {
        const result = await run(number);
        if (!result.ok) {
          press.current = null;
          return setError(result.message);
        }
        press.current = null;
        after?.();
        router.refresh();
      } catch {
        // It may have arrived: the same number goes again.
        setError("No connection. Try again: it is recorded once.");
      }
    });
  }
  return { save, error, pending };
}

const LINK =
  "inline-flex min-h-11 cursor-pointer items-center border-0 bg-transparent p-0 text-sm font-semibold text-signal underline-offset-2 hover:underline disabled:opacity-60";

/** "This takes nothing from their pay." The pointer to LW.1's agreement is for the owner and HR. */
export function NotFromPay({ agreements }: { agreements: boolean }) {
  return (
    <p className="m-0 text-sm">
      <strong>{NOT_FROM_PAY}</strong>
      {agreements ? (
        <>
          {" "}
          If they signed an agreement about company property, HR records it on their final-pay run in{" "}
          <Link href="/app/payroll">Payroll</Link>, under Set-off agreements.
        </>
      ) : null}
    </p>
  );
}

/** When it happened: today, unless someone opens it. */
function WhenField({ today }: { today: string }) {
  const [other, setOther] = useState(false);
  return other ? (
    <Field label="When" name="on" type="date" max={today} defaultValue={today} />
  ) : (
    <button type="button" className={LINK} onClick={() => setOther(true)}>
      Not today? Choose the day
    </button>
  );
}

function PersonFinder({
  picked,
  onPick,
  adding = 1,
  leaveOut,
}: {
  picked: FoundHolder | null;
  onPick: (p: FoundHolder | null) => void;
  adding?: number;
  /** Whoever has it now. */
  leaveOut?: string | null;
}) {
  const id = useId();
  const say = useSay();
  const [text, setText] = useState("");
  const [found, setFound] = useState<FoundHolder[] | null>(null);
  const [message, setMessage] = useState<string | undefined>();
  const [pending, start] = useTransition();
  function find() {
    setMessage(undefined);
    start(async () => {
      try {
        const result = await findEquipmentPersonAction({ text });
        if (!result.ok) return setMessage(result.message);
        setFound(result.people.filter((p) => p.id !== leaveOut));
      } catch {
        setMessage("No connection. Try again.");
      }
    });
  }
  if (picked) {
    const warning = heldWarning(picked.held, adding);
    return (
      <div className="flex flex-col gap-1">
        <p className="m-0 flex flex-wrap items-center gap-x-3 text-[15px]">
          To <strong>{picked.name}</strong>
          <span className="text-fg-muted">{picked.staffId}</span>
          <button type="button" className={LINK} onClick={() => onPick(null)}>
            Change
          </button>
        </p>
        {warning ? (
          <p role="status" className="m-0 text-sm font-medium">
            {warning.text}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[13px] font-medium">
        {say("Which {employee}?")}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          data-kept
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              find();
            }
          }}
          maxLength={80}
          autoComplete="off"
          enterKeyHint="search"
          placeholder="Name or staff ID"
          className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-background px-3 text-base"
        />
        <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={find}>
          {pending ? "Looking…" : "Find"}
        </Button>
      </div>
      <FormAlert message={message} />
      {found ? (
        found.length === 0 ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            Nobody here now by that name or staff ID.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {found.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-line bg-background px-3 text-left text-[15px] hover:border-foreground"
                  onClick={() => onPick(p)}
                >
                  <span className="font-medium">{p.name}</span>
                  <span className="text-sm text-fg-muted">
                    {p.staffId}
                    {p.held >= MOST_HELD - 5 ? ` · holds ${p.held}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

export interface ThingNow {
  itemId: string;
  label: string;
  counted: boolean;
  state: EquipmentState;
  condition: Condition;
  /** The number of its last line, which the save has to match. */
  seen: number;
  /** In numbers: how many this person holds. */
  quantity: number;
  /** Who has it. */
  workerId: string | null;
}

interface Choice {
  action: EquipmentAction;
  label: string;
  confirm: string;
}

/**
 * What can happen to one thing, from where it is now. The likely one is a button of its own, so taking a
 * radio back is two taps; the rest sit under More.
 */
export function ThingActions({
  thing,
  keeps,
  canUndo,
  agreements,
  sites,
  today,
}: {
  thing: ThingNow;
  /** Keeps the register, not only their own team's: puts things at a site, finds and writes off. */
  keeps: boolean;
  canUndo: boolean;
  agreements: boolean;
  sites: readonly Site[];
  today: string;
}) {
  const say = useSay();
  const [open, setOpen] = useState<EquipmentAction | "undo" | null>(null);
  const { state, counted, label } = thing;
  const held = state === "with_person";
  const all: (Choice & { on: boolean })[] = [
    {
      action: "take_back",
      label: held ? "Take back" : say("Take back from the {site}"),
      confirm: "Take it back",
      on: held || (state === "at_site" && keeps),
    },
    {
      action: "give",
      label: held ? "Give to someone else" : "Give",
      confirm: "Give it",
      on: !counted && (held || state === "in_hand" || state === "at_site"),
    },
    { action: "found", label: "Found", confirm: "It's found", on: keeps && state === "lost" },
    {
      action: "to_site",
      label: say("Put at {a site}"),
      confirm: "Put it there",
      on: keeps && !counted && state !== "lost" && state !== "retired" && sites.length > 0,
    },
    {
      action: "damaged",
      label: "Damaged",
      confirm: "Mark it damaged",
      on:
        !counted &&
        (held || keeps) &&
        state !== "lost" &&
        state !== "retired" &&
        thing.condition !== "damaged",
    },
    {
      action: "lost",
      label: "Lost",
      confirm: "Mark it lost",
      on: (held || keeps) && state !== "lost" && state !== "retired",
    },
    {
      action: "write_off",
      label: "Write off",
      confirm: "Write it off",
      on: keeps && state !== "retired",
    },
  ];
  const choices = all.filter((c) => c.on);
  const [likely, ...rest] = choices;
  const chosen = choices.find((c) => c.action === open);

  if (chosen) {
    return (
      <ActionForm
        key={chosen.action}
        thing={thing}
        choice={chosen}
        agreements={agreements}
        sites={sites}
        today={today}
        onDone={() => setOpen(null)}
      />
    );
  }
  if (open === "undo") {
    return <UndoForm thing={thing} onDone={() => setOpen(null)} />;
  }
  if (!likely && !canUndo) return null;
  return (
    <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-1">
      {likely ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          aria-label={`${likely.label}: ${label}`}
          onClick={() => setOpen(likely.action)}
        >
          {likely.label}
        </Button>
      ) : null}
      {rest.length > 0 || canUndo ? (
        <details>
          <summary
            aria-label={`More for ${label}`}
            className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-fg-muted"
          >
            More
          </summary>
          <div className="flex flex-wrap gap-2 pt-1 pb-2">
            {rest.map((c) => (
              <Button
                key={c.action}
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                onClick={() => setOpen(c.action)}
              >
                {c.label}
              </Button>
            ))}
            {canUndo ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-11"
                onClick={() => setOpen("undo")}
              >
                That was a mistake
              </Button>
            ) : null}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function ActionForm({
  thing,
  choice,
  agreements,
  sites,
  today,
  onDone,
}: {
  thing: ThingNow;
  choice: Choice;
  agreements: boolean;
  sites: readonly Site[];
  today: string;
  onDone: () => void;
}) {
  const say = useSay();
  const { save, error, pending } = useRecord();
  const [person, setPerson] = useState<FoundHolder | null>(null);
  const { action } = choice;
  const why = action === "lost" || action === "write_off";
  const full = person ? heldWarning(person.held, 1)?.full === true : false;
  return (
    <form
      noValidate
      aria-label={`${choice.label}: ${thing.label}`}
      className="flex w-full flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          (press) =>
            recordEquipmentAction({
              action,
              items: [{ itemId: thing.itemId, seen: thing.seen, quantity: f.quantity ?? 1 }],
              workerId: action === "give" ? (person?.id ?? "") : thing.counted ? thing.workerId : "",
              siteId: f.siteId ?? "",
              condition: f.condition ?? "",
              on: f.on ?? "",
              reason: f.reason ?? "",
              press,
            }),
          onDone,
        );
      }}
    >
      <p className="m-0 text-[15px] font-semibold">
        {choice.label}: {thing.label}
      </p>
      {action === "give" ? (
        <PersonFinder picked={person} onPick={setPerson} leaveOut={thing.workerId} />
      ) : null}
      {action === "to_site" ? (
        <SelectField
          label={say("Which {site}?")}
          name="siteId"
          placeholder="Choose"
          options={sites}
          defaultValue=""
        />
      ) : null}
      {thing.counted ? (
        <Field
          label={`How many, of ${thing.quantity}`}
          name="quantity"
          type="number"
          inputMode="numeric"
          min={1}
          max={thing.quantity}
          defaultValue={thing.quantity}
        />
      ) : null}
      {action === "take_back" || action === "give" || action === "found" ? (
        <SelectField
          label="Condition"
          name="condition"
          options={CONDITION_OPTIONS}
          defaultValue={thing.condition}
        />
      ) : null}
      {why ? (
        <Field
          label="What happened"
          name="reason"
          maxLength={MAX_EQUIPMENT_REASON}
          autoComplete="off"
          hint={say("The {employee} can read this. Leave phone and ID numbers out.")}
        />
      ) : null}
      {why && thing.workerId ? <NotFromPay agreements={agreements} /> : null}
      <WhenField today={today} />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="h-11 rounded-lg"
          disabled={pending || full || (action === "give" && !person)}
        >
          {pending ? "Saving…" : choice.confirm}
        </Button>
        <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function UndoForm({ thing, onDone }: { thing: ThingNow; onDone: () => void }) {
  const say = useSay();
  const { save, error, pending } = useRecord();
  return (
    <form
      noValidate
      aria-label={`Undo: ${thing.label}`}
      className="flex w-full flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const reason = new FormData(event.currentTarget).get("reason");
        save(
          () =>
            undoEquipmentAction({
              itemId: thing.itemId,
              workerId: thing.counted ? thing.workerId : "",
              seen: thing.seen,
              reason,
            }),
          onDone,
        );
      }}
    >
      <p className="m-0 text-[15px]">
        Takes back the last thing recorded about <strong>{thing.label}</strong> and puts it where it
        was before. Both lines stay in the history.
      </p>
      <Field
        label="What was wrong"
        name="reason"
        maxLength={MAX_EQUIPMENT_REASON}
        autoComplete="off"
        hint={say("The {employee} can read this. Leave phone and ID numbers out.")}
      />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Saving…" : "Undo it"}
        </Button>
        <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Give one person one thing or several: find by tag or name, tap each, Give. */
export function GiveForm({
  workerId,
  name,
  held,
  today,
  siteNames,
}: {
  workerId: string;
  name: string;
  /** How many things they hold now. */
  held: readonly string[];
  today: string;
  siteNames: Readonly<Record<string, string>>;
}) {
  const id = useId();
  const say = useSay();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [found, setFound] = useState<FreeItem[] | null>(null);
  const [chosen, setChosen] = useState<{ item: FreeItem; quantity: string }[]>([]);
  const [message, setMessage] = useState<string | undefined>();
  const [looking, start] = useTransition();
  const { save, error, pending } = useRecord();
  const adding = chosen.filter((c) => !held.includes(c.item.item_id)).length;
  const warning = heldWarning(held.length, adding);

  function find(q: string) {
    setMessage(undefined);
    start(async () => {
      try {
        const result = await findEquipmentAction({ text: q });
        if (!result.ok) return setMessage(result.message);
        setFound(result.items);
      } catch {
        setMessage("No connection. Try again.");
      }
    });
  }
  function close() {
    setOpen(false);
    setChosen([]);
    setFound(null);
    setText("");
  }

  if (!open) {
    return (
      <Button
        type="button"
        className="h-11 self-start rounded-lg"
        onClick={() => {
          setOpen(true);
          find("");
        }}
      >
        Give something
      </Button>
    );
  }
  const picks = (found ?? []).filter((f) => !chosen.some((c) => c.item.item_id === f.item_id));
  return (
    <form
      noValidate
      aria-label={`Give something to ${name}`}
      data-testid="give-equipment"
      className="flex w-full flex-col gap-4 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          (press) =>
            recordEquipmentAction({
              action: "give",
              items: chosen.map((c) => ({
                itemId: c.item.item_id,
                seen: c.item.seen,
                quantity: c.quantity,
              })),
              workerId,
              on: f.on ?? "",
              press,
            }),
          close,
        );
      }}
    >
      {chosen.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="To give">
          {chosen.map(({ item, quantity }) => (
            <li
              key={item.item_id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-foreground bg-background px-3 py-2"
            >
              <span className="text-[15px] font-semibold">{itemLabel(item)}</span>
              <span className="flex items-center gap-3">
                {item.counted ? (
                  <label className="flex items-center gap-2 text-sm">
                    How many
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={1000}
                      data-kept
                      value={quantity}
                      aria-label={`How many ${itemLabel(item)}`}
                      onChange={(e) =>
                        setChosen(
                          chosen.map((c) =>
                            c.item.item_id === item.item_id
                              ? { ...c, quantity: e.target.value }
                              : c,
                          ),
                        )
                      }
                      className="h-11 w-20 rounded-lg border border-line bg-background px-3 text-base tabular-nums"
                    />
                  </label>
                ) : null}
                <button
                  type="button"
                  className={LINK}
                  aria-label={`Leave out ${itemLabel(item)}`}
                  onClick={() => setChosen(chosen.filter((c) => c.item.item_id !== item.item_id))}
                >
                  Leave out
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-col gap-2">
        <label htmlFor={id} className="text-[13px] font-medium">
          {chosen.length > 0 ? "Something else too?" : "What are you giving?"}
        </label>
        <div className="flex gap-2">
          <input
            id={id}
            data-kept
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                find(text);
              }
            }}
            maxLength={80}
            autoComplete="off"
            enterKeyHint="search"
            placeholder="Tag, name or kind"
            className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-background px-3 text-base"
          />
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={looking}
            onClick={() => find(text)}
          >
            {looking ? "Looking…" : "Find"}
          </Button>
        </div>
        <FormAlert message={message} />
        {found && picks.length === 0 ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            {chosen.length > 0
              ? "Nothing else by that name is free."
              : "Nothing by that name is free to give. Somebody may have it, or it isn't in the register yet."}
          </p>
        ) : null}
        {picks.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="Free to give">
            {picks.slice(0, 8).map((item) => (
              <li key={item.item_id}>
                <button
                  type="button"
                  className="flex min-h-12 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-line bg-background px-3 text-left text-[15px] hover:border-foreground"
                  onClick={() => setChosen([...chosen, { item, quantity: "1" }])}
                >
                  <span className="min-w-0 font-medium break-words">{itemLabel(item)}</span>
                  <span className="shrink-0 text-sm text-fg-muted">
                    {item.site_id
                      ? (siteNames[item.site_id] ?? say("At {a site}"))
                      : item.counted
                        ? item.kind
                        : CONDITION_LABELS[item.condition]}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {warning ? (
        <p role="status" className="m-0 text-sm font-medium">
          {warning.text}
        </p>
      ) : null}
      {chosen.length > 0 ? <WhenField today={today} /> : null}
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          className="h-11 rounded-lg"
          disabled={pending || chosen.length === 0 || warning?.full === true}
        >
          {pending
            ? "Saving…"
            : chosen.length > 1
              ? `Give ${chosen.length} things`
              : "Give it"}
        </Button>
        <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** They signed a form instead of tapping in the app. */
export function OnPaperForm({
  movementId,
  label,
  papers,
}: {
  movementId: string;
  label: string;
  /** The papers on their file this person may open; empty when Documents is off or there are none. */
  papers: readonly { value: string; label: string }[];
}) {
  const [open, setOpen] = useState(false);
  const { save, error, pending } = useRecord();
  if (!open) {
    return (
      <button
        type="button"
        className={LINK}
        aria-label={`Signed on paper: ${label}`}
        onClick={() => setOpen(true)}
      >
        Signed on paper
      </button>
    );
  }
  return (
    <form
      noValidate
      aria-label={`Signed on paper: ${label}`}
      className="flex w-full flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const documentId = new FormData(event.currentTarget).get("documentId") ?? "";
        save(
          () => equipmentOnPaperAction({ movementId, documentId }),
          () => setOpen(false),
        );
      }}
    >
      <p className="m-0 text-[15px]">
        They signed for <strong>{label}</strong> on paper, and you have the form.
      </p>
      {papers.length > 0 ? (
        <SelectField
          label="The form, from their documents (optional)"
          name="documentId"
          options={[{ value: "", label: "Kept outside the app" }, ...papers]}
          defaultValue=""
        />
      ) : null}
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Saving…" : "Yes, they signed"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
