import { connection } from "next/server";
import { z } from "zod";

import { failedToday, type TodayList } from "@/lib/home/today";
import { createServerSupabase } from "@/lib/supabase/server";
import { sayWith } from "@/lib/words";
import { readTodayList } from "@/server/home/list";
import { getCompany } from "@/server/identity/company-data";
import { readCompanyWords } from "@/server/identity/read-company-words";
import { getSession } from "@/server/identity/session";

/**
 * The bell's panel off Home (docs/PHASE_11.md "Bell panel"): Home's own "Needs you today" list for
 * the signed-in manager and their active company, read when the panel opens. The same reads as
 * Home, as the person under their own RLS, each row only where their role, areas and the
 * company's parts allow it (`todayPlan`). Counts, dates and, for people who read Collections, the
 * total owed in overdue invoices; never a name, anyone's pay or a personal number. Never stored.
 *
 * `company` is the company the asking page's shell was drawn for. It is only compared with the
 * person's active company, never used to choose what is read: another tab may have switched
 * company since, or the person may have left it. Then the answer is 409 and the page refreshes,
 * so one company's list never shows under another's name.
 */
const answer = (list: TodayList | null, status = 200) =>
  Response.json(list, { status, headers: { "cache-control": "private, no-store" } });

const asked = z.object({ company: z.uuid() });

export async function GET(request: Request) {
  // Request-time only, and outside the try: a build's bail-out must never be read as a failure.
  await connection();
  try {
    const session = await getSession();
    const active = session?.active;
    if (!session || !active) return answer(null, 401);
    const shell = asked.safeParse({
      company: new URL(request.url).searchParams.get("company"),
    });
    if (!shell.success) return answer(null, 400);
    if (shell.data.company !== active.organisationId) return answer(null, 409);
    const company = await getCompany(active.organisationId);
    if (!company) return answer(null, 403);
    return answer(
      await readTodayList(session.user.id, active, company, async () =>
        sayWith(await readCompanyWords(await createServerSupabase(), active.organisationId)),
      ),
    );
  } catch (e) {
    console.error(`home.today_read_failed: session ${e instanceof Error ? e.name : "unknown"}`);
    return answer(failedToday());
  }
}
