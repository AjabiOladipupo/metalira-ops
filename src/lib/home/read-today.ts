import { COMPANY_HEADER } from "@/lib/company-check";
import { companyTab, tabIsBehind } from "@/lib/company-tab";
import { failedToday, type TodayList } from "@/lib/home/today";

/** Where the bell reads the list when it is tapped off Home (src/app/app/today/route.ts). */
export const TODAY_PATH = "/app/today";

/**
 * The "Needs you today" list for the bell's panel. Never throws: no connection, a signed-out
 * session (the sign-in page comes back instead), the update page or anything that isn't a list is
 * a list that couldn't be read, never "all clear".
 */
export async function readToday(
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<TodayList> {
  // Slice 13.14: the list would be the company the browser is in, not this page's.
  if (tabIsBehind()) return failedToday();
  const madeFor = companyTab.madeFor();
  try {
    const response = await fetcher(TODAY_PATH, {
      headers: {
        accept: "application/json",
        ...(madeFor ? { [COMPANY_HEADER]: madeFor } : {}),
      },
      cache: "no-store",
      signal,
    });
    if (!response.ok) return failedToday();
    const list = (await response.json()) as Partial<TodayList> | null;
    return list && Array.isArray(list.rows) && Array.isArray(list.unavailable)
      ? (list as TodayList)
      : failedToday();
  } catch {
    return failedToday();
  }
}
