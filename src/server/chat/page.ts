import "server-only";

import { cache } from "react";

import type { ChatState, ChatSummary } from "@/lib/chat-types";
import { FIRST_CHATS } from "@/lib/chat-view";
import { errorSummary } from "@/lib/observability/scrub";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { lookupWorkerPageSession } from "@/server/identity/worker-session";

import type { ChatContext } from "./context";
import { listChats, loadChatState } from "./reads";

/**
 * Slice 14.1: team chat as a page reads it while it is drawn, one lookup a request however many
 * parts ask (the menu, the worker's Home, the chat page). A failed read is null: the menu then
 * leaves chat out, and the chat page tries again by itself.
 */
export interface PageChat {
  ctx: ChatContext;
  state: ChatState;
}

async function stateFor(organisationId: string, userId: string): Promise<PageChat | null> {
  try {
    const ctx = { supabase: await createServerSupabase(), organisationId, userId };
    return { ctx, state: await loadChatState(ctx) };
  } catch (error) {
    console.error("team chat: page state failed", errorSummary(error));
    return null;
  }
}

/** The signed-in manager's, in the company they are working in. */
export const managerPageChat = cache(async (): Promise<PageChat | null> => {
  const session = await getPageSession();
  return session?.active ? stateFor(session.active.organisationId, session.user.id) : null;
});

/** The signed-in worker's. */
export const workerPageChat = cache(async (): Promise<PageChat | null> => {
  const lookup = await lookupWorkerPageSession();
  return lookup.type === "worker"
    ? stateFor(lookup.session.organisationId, lookup.session.userId)
    : null;
});

/** The first chats, or null when they can't be read now. */
export async function firstChats(chat: PageChat): Promise<ChatSummary[] | null> {
  if (!chat.state.canRead) return [];
  try {
    return await listChats(chat.ctx, { limit: FIRST_CHATS });
  } catch (error) {
    console.error("team chat: first list failed", errorSummary(error));
    return null;
  }
}
