import { forgetOthersAlerts } from "@/components/alerts/this-device";
import { dropEverySavedChat } from "@/lib/offline/chat-store";
import { forgetOtherIdCards } from "@/lib/offline/id-card";
import { acceptWorkerInvite } from "@/server/identity/worker-actions";

/**
 * Accepting signs this person in, so what the phone kept of anyone before them goes: saved chats,
 * the ID card and phone alerts. An accepted invite never answers here: the server sends the page on, which arrives as
 * a redirect thrown at the caller.
 */
export const acceptInvite: typeof acceptWorkerInvite = async (state, form) => {
  const begunAt = Date.now();
  try {
    return await acceptWorkerInvite(state, form);
  } catch (error) {
    const { digest } = (error ?? {}) as { digest?: unknown };
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      // Not waited for: another tab can hold a deletion up.
      void Promise.allSettled([
        dropEverySavedChat(begunAt),
        forgetOtherIdCards(null),
        forgetOthersAlerts(null),
      ]);
    }
    throw error;
  }
};
