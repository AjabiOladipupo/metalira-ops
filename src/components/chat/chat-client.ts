import type { ChatResult } from "@/lib/chat-types";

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
): Promise<ChatResult<T>> {
  const nothing: ChatResult<T> = {
    ok: false,
    code: NO_ANSWER,
    message: "No connection. Check your network and try again.",
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetcher(`${base}/api/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ as: `${me.organisationId}:${me.userId}`, input }),
      cache: "no-store",
      // A signed-out session is sent to the sign-in page: not an answer to follow.
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      return { ok: false, code: SIGNED_OUT, message: "Sign in again to use team chat." };
    }
    if (response.status >= 500) return nothing;
    const body = (await response.json()) as ChatResult<T> | null;
    return body && typeof body === "object" && "ok" in body ? body : nothing;
  } catch {
    return nothing;
  } finally {
    clearTimeout(timer);
  }
}
