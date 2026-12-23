"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { CHAT_LIMITS } from "@/lib/chat";
import type { ChatPerson } from "@/lib/chat-types";

import { chatCall, type ChatMe } from "./chat-client";
import { FIELD, PanelBar, PanelNote, PersonRow } from "./chat-parts";
import { usePeople } from "./use-people";

/** Finds people: the search box and the list under it. `skip` leaves out those already there. */
export function PeoplePicker({
  base,
  me,
  onChoose,
  chosen,
  skip,
  disabled,
  empty,
}: {
  base: string;
  me: ChatMe;
  onChoose: (person: ChatPerson) => void;
  chosen?: ReadonlySet<string>;
  skip?: ReadonlySet<string>;
  disabled?: boolean;
  empty: string;
}) {
  const [search, setSearch] = useState("");
  const { people, error, more, loadMore } = usePeople(base, me, search);
  const shown = people?.filter((p) => !skip?.has(p.userId));
  return (
    <>
      <div className="px-4 py-3">
        <input
          data-kept
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Find a person"
          aria-label="Find a person"
          autoComplete="off"
          data-testid="chat-find-person"
          className={FIELD}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="chat-people">
        {error ? <PanelNote alert>{error}</PanelNote> : null}
        {shown === undefined && !error ? <RowsSkeleton /> : null}
        {shown?.length === 0 && !error ? (
          <PanelNote>{search.trim() ? "Nobody by that name you can message." : empty}</PanelNote>
        ) : null}
        <ul className="m-0 list-none divide-y divide-line p-0">
          {shown?.map((person) => (
            <li key={person.userId}>
              <PersonRow
                person={person}
                chosen={chosen?.has(person.userId)}
                disabled={disabled}
                onChoose={() => onChoose(person)}
              />
            </li>
          ))}
        </ul>
        {more ? (
          <div className="p-4">
            <Button variant="outline" className="h-11 w-full" onClick={loadMore}>
              Show more
            </Button>
          </div>
        ) : null}
      </div>
    </>
  );
}

export function RowsSkeleton() {
  return (
    <div aria-hidden className="flex flex-col divide-y divide-line">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="flex h-16 items-center gap-3 px-4">
          <span className="size-11 rounded-full bg-surface" />
          <span className="h-4 w-40 rounded bg-surface" />
        </span>
      ))}
    </div>
  );
}

/** New chat: a person, or for a manager a group. */
export function NewChat({
  base,
  me,
  canMakeGroups,
  group,
  onGroup,
  onBack,
  onOpen,
}: {
  base: string;
  me: ChatMe;
  canMakeGroups: boolean;
  /** Making a group. */
  group: boolean;
  onGroup: () => void;
  onBack: () => void;
  onOpen: (conversationId: string) => void;
}) {
  const [name, setName] = useState("");
  const [people, setPeople] = useState<ReadonlyMap<string, ChatPerson>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go(op: "start" | "group", input: unknown) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await chatCall<{ id: string }>(base, me, op, input);
    setBusy(false);
    if (result.ok) onOpen(result.data.id);
    else setError(result.message);
  }

  function choose(person: ChatPerson) {
    if (!group) return void go("start", { userId: person.userId });
    setPeople((before) => {
      const next = new Map(before);
      if (!next.delete(person.userId)) next.set(person.userId, person);
      return next;
    });
  }

  return (
    <>
      <PanelBar
        title={group ? "New group" : "New chat"}
        detail={
          group
            ? people.size === 0
              ? "Name it and choose people"
              : `${people.size} chosen`
            : "Choose a person"
        }
        onBack={onBack}
        backLabel="Back to chats"
      />
      {error ? (
        <p role="alert" className="m-0 border-b border-line px-4 py-3 text-sm">
          {error}
        </p>
      ) : null}
      {group ? (
        <div className="flex flex-col gap-1.5 px-4 pt-3">
          <label htmlFor="chat-group-name" className="text-sm font-medium">
            Group name
          </label>
          <input
            data-kept
            id="chat-group-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={CHAT_LIMITS.groupNameChars}
            autoComplete="off"
            placeholder="For example Night team leads"
            className={FIELD}
          />
        </div>
      ) : canMakeGroups ? (
        <div className="px-4 pt-3">
          <Button variant="outline" className="h-11 w-full" onClick={onGroup}>
            New group
          </Button>
        </div>
      ) : null}
      <PeoplePicker
        base={base}
        me={me}
        onChoose={choose}
        chosen={group ? new Set(people.keys()) : undefined}
        disabled={busy}
        empty="Nobody to message yet. People show here once they can use team chat."
      />
      {group ? (
        <div className="shrink-0 border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <Button
            className="h-12 w-full text-base"
            disabled={busy || !name.trim() || people.size === 0}
            onClick={() => void go("group", { name, userIds: [...people.keys()] })}
          >
            {busy ? "Making the group…" : "Make group"}
          </Button>
        </div>
      ) : null}
    </>
  );
}
