import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { refusalText } from "@/lib/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSession } from "@/server/identity/session";
import { lookupWorkerSession } from "@/server/identity/worker-session";
import type { Database } from "@/types/db";

/**
 * Slice 14.0: who is using team chat. A worker-app login in its own company, or a manager login in
 * the company they are working in. Always the person's own client (publishable key and row-level
 * security), never the secret key: the database decides who reads and sends (private.chat_caller,
 * private.chat_reach). The company comes from the session, never from input.
 */
export interface ChatContext {
  supabase: SupabaseClient<Database>;
  organisationId: string;
  userId: string;
}

/** The signed-in person, checked with the Auth server, or null when nobody is signed in. */
export async function chatContext(): Promise<ChatContext | null> {
  const worker = await lookupWorkerSession();
  if (worker.type === "worker") {
    return {
      supabase: await createServerSupabase(),
      organisationId: worker.session.organisationId,
      userId: worker.session.userId,
    };
  }
  const session = await getSession();
  if (!session?.active) return null;
  return {
    supabase: await createServerSupabase(),
    organisationId: session.active.organisationId,
    userId: session.user.id,
  };
}

/** A refusal the person can read. Never holds a message's words. */
export class ChatRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ChatRefusal";
  }
}

const NOT_YOURS = "Team chat isn't open to you. Sign in again, or ask an owner.";

/**
 * A database error as a refusal, or a plain error with its code only. The error's own message and
 * details are dropped: Postgres can put a row, and so a message's words, in them.
 */
export function chatError(error: { code?: string }, what: string): Error {
  const code = error.code ?? "";
  if (code === "42501") return new ChatRefusal(code, NOT_YOURS);
  const plain = refusalText(code);
  if (plain) return new ChatRefusal(code, plain);
  return new Error(`Team chat: could not ${what} (${/^\w{1,10}$/.test(code) ? code : "no code"})`);
}
