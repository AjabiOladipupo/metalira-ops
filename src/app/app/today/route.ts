import { connection } from "next/server";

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
 * company's parts allow it (`todayPlan`). Counts only, never stored.
 */
const answer = (list: TodayList | null, status = 200) =>
  Response.json(list, { status, headers: { "cache-control": "private, no-store" } });

export async function GET() {
  // Request-time only, and outside the try: a build's bail-out must never be read as a failure.
  await connection();
  try {
    const session = await getSession();
    const active = session?.active;
    if (!session || !active) return answer(null, 401);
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
