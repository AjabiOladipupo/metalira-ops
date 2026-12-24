import Link from "next/link";

import { isTwoStepRule, TWO_STEP_RULES, TWO_STEP_SETTINGS } from "@/lib/auth/two-step";
import { formatDate, lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { getTwoStep } from "@/server/identity/two-step";

import { ResetTwoStepForm, TwoStepRuleForm } from "./two-step-forms";

/** Settings > Team: who has two-step sign-in on, who must, and a lost phone (slice 2.6a). */
export async function TwoStepTeam({
  organisationId,
  isOwner,
  names,
}: {
  organisationId: string;
  isOwner: boolean;
  /** Each manager's name (or address), by login. */
  names: ReadonlyMap<string, string>;
}) {
  // Off or a try-out: this database has no rule and no list yet.
  const mine = await getTwoStep();
  if (mine.mode !== "live") return null;
  const supabase = await createServerSupabase();
  const [team, rules] = await Promise.all([
    supabase.rpc("two_step_team", { p_organisation_id: organisationId }),
    supabase
      .from("two_step_rules")
      .select("who")
      .eq("organisation_id", organisationId)
      .order("seq", { ascending: false })
      .limit(1),
  ]);
  if (team.error || rules.error) {
    return (
      <p className="m-0 text-sm">Two-step sign-in can&apos;t be shown just now. Reload the page.</p>
    );
  }
  const who = rules.data[0]?.who;
  const rule = isTwoStepRule(who) ? who : "nobody";
  const rows = (team.data ?? [])
    .map((t) => ({ ...t, name: names.get(t.user_id) }))
    .filter((t): t is typeof t & { name: string } => t.name !== undefined)
    .sort((a, b) => Number(a.is_on) - Number(b.is_on) || a.name.localeCompare(b.name));
  const on = rows.filter((r) => r.is_on).length;
  return (
    <section
      aria-labelledby="team-two-step"
      className="flex flex-col gap-4"
      data-testid="team-two-step"
    >
      <div className="flex flex-col gap-1">
        <h2 id="team-two-step" className="m-0 type-h3">
          Two-step sign-in
        </h2>
        <p className="m-0 max-w-2xl text-sm text-fg-muted">
          {`${on} of ${rows.length} managers have it on. After their password they type a 6-digit code from an app on their phone, so a stolen password alone doesn't open the app. People who sign in with a staff ID and PIN are never asked.`}
        </p>
      </div>
      {isOwner ? (
        mine.on ? (
          <TwoStepRuleForm rule={rule} />
        ) : (
          <p className="m-0 max-w-2xl text-sm">
            To require it for others,{" "}
            <Link href={TWO_STEP_SETTINGS} className="font-medium underline">
              turn it on for yourself first
            </Link>
            .{rule === "nobody" ? "" : ` Now required: ${TWO_STEP_RULES[rule].toLowerCase()}.`}
          </p>
        )
      ) : (
        <p className="m-0 text-sm">{`Who must use it: ${TWO_STEP_RULES[rule].toLowerCase()}. Only an owner can change this.`}</p>
      )}
      <ul className="m-0 flex max-w-2xl list-none flex-col p-0">
        {rows.map((r) => (
          <li
            key={r.user_id}
            data-testid="two-step-person"
            className="flex flex-col gap-1 border-b border-line py-3 last:border-b-0"
          >
            <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-sm">
              <span className="min-w-0 font-medium break-words">{r.name}</span>
              <span className={r.is_on ? "" : "text-fg-muted"}>
                {r.is_on
                  ? "On"
                  : r.due_at
                    ? `Off, needed from ${formatDate(lagosToday(new Date(r.due_at)))}`
                    : "Off"}
              </span>
            </span>
            {r.can_reset ? <ResetTwoStepForm userId={r.user_id} name={r.name} /> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
