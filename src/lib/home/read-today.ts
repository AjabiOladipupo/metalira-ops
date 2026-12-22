import { tabIsBehind } from "@/lib/company-tab";
import { failedToday, type TodayList } from "@/lib/home/today";

/** Where the bell reads the list when it is tapped off Home (src/app/app/today/route.ts). */
export const TODAY_PATH = "/app/today";

/** The person's active company is no longer the one the page was drawn for. */
export const OTHER_COMPANY = "other_company";

/**
 * The "Needs you today" list for the bell's panel, for the company the page's shell shows, or
 * `OTHER_COMPANY` when that is no longer the active one and the page must be drawn again. Never
 * throws: no connection, a signed-out session (the sign-in page comes back instead), the update
 * page or anything that isn't a list is a list that couldn't be read, never "all clear".
 *
 * On a page still streaming in, the company comes as a promise: nothing is asked until it is there.
 */
export async function readToday(
  company: string | Promise<string>,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<TodayList | typeof OTHER_COMPANY> {
  try {
    const companyId = typeof company === "string" ? company : await unlessAborted(company, signal);
    // Slice 13.14: this tab already says it shows another company, and drawing it again would leave
    // what was typed for one company on the other's page.
    if (tabIsBehind()) return failedToday();
    const response = await fetcher(`${TODAY_PATH}?company=${encodeURIComponent(companyId)}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal,
    });
    if (response.status === 409) return OTHER_COMPANY;
    if (!response.ok) return failedToday();
    const list = (await response.json()) as Partial<TodayList> | null;
    return list && Array.isArray(list.rows) && Array.isArray(list.unavailable)
      ? (list as TodayList)
      : failedToday();
  } catch {
    return failedToday();
  }
}

/** The promise's answer, or a throw once the signal says to stop waiting. */
function unlessAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new Error("aborted"));
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject);
  });
}
