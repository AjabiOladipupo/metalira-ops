"use client";

import { useId, useState, useTransition } from "react";

import { FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  CHAT_GROUP_KINDS,
  CHAT_GROUP_LABELS,
  CHAT_GROUP_WHO,
  CHAT_LIMITS,
  type ChatGroupKind,
  type ChatGroupKinds,
  type ChatGroupWriters,
} from "@/lib/chat";
import { setCompanyChatGroupsAction } from "@/server/chat/settings-actions";
import type { ChatGroupsPreview } from "@/server/chat/settings";

const CHOICES = [
  { value: "off", label: "Off" },
  { value: "everyone", label: "On, everyone writes" },
  { value: "leaders", label: "On, only managers and supervisors write" },
];

const n = (value: number) => value.toLocaleString("en-NG");
const some = (value: number, one: string, many: string) =>
  `${n(value)} ${value === 1 ? one : many}`;

/** What a kind would hold today: "12 groups, 140 people. The biggest has 120." */
function holds(kind: ChatGroupKind, preview: ChatGroupsPreview | null): string | null {
  const now = preview?.[kind];
  if (!now) return null;
  if (now.groups === 0) return "No groups today: one starts once it has 2 people who use chat.";
  const size = `${some(now.groups, "group", "groups")}, ${some(now.people, "person", "people")}. The biggest has ${n(now.biggest)}.`;
  return now.overLimit === 0
    ? size
    : `${size} In a group of over ${CHAT_LIMITS.groupPeople}, only managers and supervisors write.`;
}

const same = (a: ChatGroupKinds, b: ChatGroupKinds) =>
  CHAT_GROUP_KINDS.every((kind) => a[kind] === b[kind]);

/** Settings > App and features > Team chat (slice 14.3): the groups the app makes and keeps up to date. */
export function ChatGroupsForm({
  groups,
  canSwitch,
  preview,
}: {
  groups: ChatGroupKinds;
  canSwitch: boolean;
  /** Null for someone who can't change it, or when it couldn't be read. */
  preview: ChatGroupsPreview | null;
}) {
  const heading = useId();
  const [saved, setSaved] = useState(groups);
  const [choice, setChoice] = useState(groups);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const closing = CHAT_GROUP_KINDS.filter((kind) => saved[kind] && !choice[kind]);

  function save() {
    setAsking(false);
    setError(undefined);
    startTransition(async () => {
      const result = await setCompanyChatGroupsAction({ groups: choice });
      if (!result.ok) return setError(result.message);
      setSaved(choice);
      setDone(true);
    });
  }

  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col gap-4 border-t border-line pt-5"
      data-testid="chat-groups"
    >
      <div className="flex flex-col gap-1">
        <h3 id={heading} className="m-0 text-base font-semibold">
          Groups the app makes
        </h3>
        <p className="m-0 text-sm text-fg-muted">
          They fill themselves and follow who joins, moves and leaves. Nobody is added by hand, and
          someone who joins reads what is sent from then on.
        </p>
      </div>
      <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {CHAT_GROUP_KINDS.map((kind) => {
          const now = holds(kind, preview);
          return (
            <li
              key={kind}
              className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,320px)] lg:items-start"
              data-testid={`chat-groups-${kind}`}
            >
              <div className="flex flex-col gap-0.5 text-sm">
                <span className="text-[15px] font-medium">{CHAT_GROUP_LABELS[kind]}</span>
                <span className="text-fg-muted">{CHAT_GROUP_WHO[kind]}</span>
                {now ? <span data-testid="chat-groups-count">{now}</span> : null}
              </div>
              <SelectField
                label={`Groups for ${CHAT_GROUP_LABELS[kind].toLowerCase()}`}
                name={`chat-groups-${kind}`}
                value={choice[kind] ?? "off"}
                disabled={!canSwitch || pending}
                options={CHOICES}
                onChange={(event) => {
                  const value = event.target.value;
                  setDone(false);
                  setAsking(false);
                  setChoice((before) => {
                    const next = { ...before };
                    if (value === "off") delete next[kind];
                    else next[kind] = value as ChatGroupWriters;
                    return next;
                  });
                }}
              />
            </li>
          );
        })}
      </ul>
      {asking ? (
        <div
          role="alertdialog"
          aria-label="Turn groups off"
          className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
          data-testid="chat-groups-warning"
        >
          <p className="m-0 text-sm">
            {closing.map((kind) => CHAT_GROUP_LABELS[kind]).join(", ")}: these groups close, and
            nobody can read them. If you turn them on again, people read only what is sent from then
            on.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button type="button" onClick={save}>
              Close them
            </Button>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : canSwitch ? (
        <Button
          type="button"
          className="w-fit"
          disabled={pending || same(saved, choice)}
          onClick={() => (closing.length > 0 ? setAsking(true) : save())}
          data-testid="chat-groups-save"
        >
          {pending ? "Saving…" : "Save groups"}
        </Button>
      ) : null}
      <p role="status" className="m-0 text-sm font-medium" data-testid="chat-groups-saved">
        {done ? "Saved. The groups are up to date." : null}
      </p>
      <FormAlert message={error} />
    </section>
  );
}
