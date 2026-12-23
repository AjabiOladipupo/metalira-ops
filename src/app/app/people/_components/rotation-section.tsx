import { pageSay } from "@/server/identity/company-words";
import {
  SetWorkerRotationForm,
  StopWorkerRotationForm,
} from "../../settings/rotations/rotation-forms";
import { billingOff, canSeeArea, hasAnyPack } from "@/lib/access";
import { addDays, formatDate } from "@/lib/dates";
import { cycleSummary } from "@/lib/roster/rotation";
import { getActiveCompany } from "@/server/identity/company-data";
import type { PeoplePageContext } from "@/server/people/page-context";
import {
  loadRotationPatterns,
  loadRotationPosts,
  loadWorkerRotations,
  OWN_ROTATION,
  ROTATION_WRITERS,
  type WorkerRotationRow,
} from "@/server/workforce/rotations";
import { ROTATION_READERS } from "@/server/workforce/rotations-read";

import { Section } from "./display";

function versionText(v: WorkerRotationRow): string {
  const posts = v.nightPostName ? `${v.postName} (days), ${v.nightPostName} (nights)` : v.postName;
  const to = v.effectiveTo ? ` to ${formatDate(v.effectiveTo)}` : "";
  return `${posts} at ${v.siteName}, from ${formatDate(v.effectiveFrom)}${to}. Cycle starts ${formatDate(v.anchorDate)}.`;
}

/**
 * The person page's Rotation section (slice L2.19): the rotation in force and any set for later,
 * the earlier ones, and for roster editors the forms to set a new one from a date or stop it.
 * Shifts module on, roles that read rotations (HR reads), and a role showing Roster and People.
 */
export async function RotationSection({
  ctx,
  workerId,
  workerActive,
  self,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  workerActive: boolean;
  /** The person's own record: since 12.10 a rotation can decide pay, so someone else sets it. */
  self: boolean;
}) {
  const say = await pageSay();
  if (
    !hasAnyPack(ctx.access, ROTATION_READERS) ||
    !canSeeArea(ctx.access, "roster") ||
    !canSeeArea(ctx.access, "people")
  ) {
    return null;
  }
  const company = await getActiveCompany();
  if (company && !company.modules.shifts) return null;
  const writer = hasAnyPack(ctx.access, ROTATION_WRITERS) && workerActive;
  const canEdit = writer && !self;
  const [versions, patterns, posts] = await Promise.all([
    loadWorkerRotations(ctx.supabase, ctx.organisationId, workerId),
    canEdit
      ? loadRotationPatterns(ctx.supabase, ctx.organisationId, ctx.today)
      : Promise.resolve([]),
    canEdit ? loadRotationPosts(ctx.supabase, ctx.organisationId) : Promise.resolve([]),
  ]);
  const current = versions.filter((v) => v.effectiveTo === null || v.effectiveTo >= ctx.today);
  const earlier = versions.filter((v) => v.effectiveTo !== null && v.effectiveTo < ctx.today);
  const running = current.length > 0;
  const open = patterns.filter((p) => !p.archived);
  const tomorrow = addDays(ctx.today, 1);

  return (
    <Section
      id="rotation"
      title="Rotation"
      description={
        current.length === 0
          ? "No rotation. Shifts come from the rota only."
          : "Shifts are added when someone applies rotations on Rota > Rotations."
      }
    >
      {current.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="worker-rotation">
          {current.map((v) => (
            <li key={v.id} className="flex flex-col gap-0.5 rounded-lg border border-line p-3">
              <span className="text-sm font-semibold">
                {v.patternName} · {cycleSummary(v.cycle)}
              </span>
              <span className="text-[13px] text-fg-muted">{versionText(v)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {earlier.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">
            Earlier rotations · {earlier.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-[13px] text-fg-muted">
            {earlier.map((v) => (
              <li key={v.id}>
                {v.patternName}: {versionText(v)}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {writer && self ? (
        <p data-testid="rotation-own" className="m-0 text-sm text-fg-muted">
          {OWN_ROTATION}
        </p>
      ) : null}
      {canEdit ? (
        billingOff(ctx.access) && posts.length === 0 ? (
          // 12.8: said first, so nobody makes a pattern they can't use.
          <p className="m-0 text-sm text-fg-muted">
            {say(
              "Rotations don't run at {offices} yet. Plan their weeks on the Rota and copy them forward.",
            )}
          </p>
        ) : open.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            Add a pattern in Settings &gt; Rotation patterns first.
          </p>
        ) : posts.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">
            {"Rotations run at clients' sites. Add an open post at a client's site first."}
          </p>
        ) : (
          <SetWorkerRotationForm
            workerId={workerId}
            patterns={open.map((p) => ({
              id: p.id,
              name: p.name,
              summary: cycleSummary(p.cycle),
              needsNightPost: p.needsNightPost,
            }))}
            posts={posts}
            tomorrow={tomorrow}
          />
        )
      ) : null}
      {canEdit && running ? <StopWorkerRotationForm workerId={workerId} today={ctx.today} /> : null}
    </Section>
  );
}
