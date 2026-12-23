import type { ChatReply, ChatResult } from "@/lib/chat-types";

/** Who the page was drawn for, sent with every call (src/server/chat/http.ts). */
export interface ChatMe {
  organisationId: string;
  userId: string;
}

/** Codes made here, when there was no answer to read. */
export const NO_ANSWER = "no_answer";
export const SIGNED_OUT = "signed_out";

const TIMEOUT_MS = 20_000;

/**
 * The last answers to the reads a page repeats, with the server's mark for each. The mark goes with
 * the next ask, and when nothing changed the server says so in a few bytes instead of sending it all
 * again (slice 14.2).
 */
const answers = new Map<string, { tag: string; data: unknown }>();
const MOST_ANSWERS = 30;

/** Goes up each time they are let go: an answer asked for before that isn't kept. */
let letGo = 0;

/** They are what the person may read: gone with it. */
export function forgetAnswers() {
  letGo += 1;
  answers.clear();
}

const askedAs = (me: ChatMe, op: string, input: unknown) =>
  `${me.organisationId}:${me.userId} ${op} ${JSON.stringify(input)}`;

/** With the server's mark for exactly this answer, to keep beside a copy of it. */
export type MarkedResult<T> = ChatResult<T> & { tag?: string };

/** An answer kept from another time, so an unchanged one isn't sent again. */
export function giveAnswer(me: ChatMe, op: string, input: unknown, tag: string, data: unknown) {
  answers.set(askedAs(me, op, input), { tag, data });
}

/**
 * One call to the chat route beside the page (`base` is /app/chat or /m/chat). Never throws. No
 * network, no answer in 20 seconds, the update page or a broken server are all `no_answer`: the
 * call may or may not have arrived, so a message is sent again with the same key.
 */
export async function chatCall<T>(
  base: string,
  me: ChatMe,
  op: string,
  input: unknown,
  fetcher: typeof fetch = fetch,
  timeoutMs = TIMEOUT_MS,
): Promise<MarkedResult<T>> {
  const nothing: ChatResult<T> = {
    ok: false,
    code: NO_ANSWER,
    message: "No connection. Check your network and try again.",
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const as = `${me.organisationId}:${me.userId}`;
  const asked = askedAs(me, op, input);
  const had = answers.get(asked);
  const begun = letGo;
  try {
    const response = await fetcher(`${base}/api/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ as, input, have: had?.tag }),
      cache: "no-store",
      // A signed-out session is sent to the sign-in page: not an answer to follow.
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      return { ok: false, code: SIGNED_OUT, message: "Sign in again to use team chat." };
    }
    if (response.status >= 500) return nothing;
    const body = (await response.json()) as ChatReply<T> | null;
    if (!body || typeof body !== "object" || !("ok" in body)) return nothing;
    if (!body.ok) {
      answers.delete(asked);
      return body;
    }
    if ("same" in body) return had ? { ok: true, data: had.data as T, tag: had.tag } : nothing;
    if (body.tag && begun === letGo) {
      answers.delete(asked);
      answers.set(asked, { tag: body.tag, data: body.data });
      if (answers.size > MOST_ANSWERS) answers.delete(answers.keys().next().value!);
    }
    return { ok: true, data: body.data, ...(body.tag ? { tag: body.tag } : {}) };
  } catch {
    return nothing;
  } finally {
    clearTimeout(timer);
  }
}
