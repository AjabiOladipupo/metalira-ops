"use client";

import { useCallback, useEffect, useState } from "react";

import type { ChatPerson } from "@/lib/chat-types";

import { chatCall, type ChatMe } from "./chat-client";

const PAGE = 50;

export interface PeopleSearch {
  people: ChatPerson[] | null;
  error: string | null;
  more: boolean;
  loadMore: () => void;
}

/**
 * People the signed-in person may message, by name, a page at a time (the database decides who).
 * It waits for a pause in typing; an answer to an older search is dropped.
 */
export function usePeople(base: string, me: ChatMe, search: string, on = true): PeopleSearch {
  const [found, setFound] = useState<{ search: string; people: ChatPerson[]; more: boolean }>();
  const [error, setError] = useState<string | null>(null);
  const [after, setAfter] = useState<{ search: string; person: ChatPerson } | null>(null);
  const { organisationId, userId } = me;
  const term = search.trim();
  const from = after?.search === term ? after.person : null;

  useEffect(() => {
    if (!on) return;
    let stopped = false;
    const timer = setTimeout(
      async () => {
        const result = await chatCall<ChatPerson[]>(base, { organisationId, userId }, "people", {
          search: term || undefined,
          after: from ? { name: from.name, userId: from.userId } : undefined,
          limit: PAGE,
        });
        if (stopped) return;
        if (!result.ok) return setError(result.message);
        setError(null);
        setFound((before) => ({
          search: term,
          people: from && before ? [...before.people, ...result.data] : result.data,
          more: result.data.length === PAGE,
        }));
      },
      term && !from ? 250 : 0,
    );
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [base, organisationId, userId, term, from, on]);

  const last = found?.people.at(-1);
  const loadMore = useCallback(() => {
    if (last) setAfter({ search: term, person: last });
  }, [last, term]);
  // The last answer stays while the next search runs, so the list doesn't blink.
  return { people: found?.people ?? null, error, more: found?.more ?? false, loadMore };
}
