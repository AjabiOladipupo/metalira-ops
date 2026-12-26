import "server-only";

import { getPageSession } from "@/server/identity/session";

/**
 * The record a line manager is linked to, to leave out of their team's lists. For drawing a page only,
 * so it lives beside the pages and never where a Server Action can reach it.
 */
export const ownRecordToLeaveOut = async (keeps: boolean) =>
  keeps ? null : ((await getPageSession())?.active?.linkedWorkerId ?? null);
