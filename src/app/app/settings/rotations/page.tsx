import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { AddPatternForm, AddPresetPatternForm, ArchivePatternForm } from "./rotation-forms";
import { hasAnyPack } from "@/lib/access";
import { cycleSummary, DEFAULT_ROTATION_PRESET, ROTATION_PRESETS } from "@/lib/roster/rotation";
import { peoplePageContext } from "@/server/people/page-context";
import {
  loadRotationPatterns,
  ROTATION_WRITERS,
  type RotationPattern,
} from "@/server/workforce/rotations";

import { RouteGate } from "../../_shell/slots";

export const metadata: Metadata = { title: "Rotation patterns" };

/** The cycle as small day squares: D, N or O, wrapping on a phone. */
function CycleStrip({ cycle }: { cycle: string }) {
  const days = [...cycle];
  return (
    <ol
      aria-label={cycleSummary(cycle)}
      className="m-0 flex list-none flex-wrap gap-1 p-0 font-mono text-[11px]"
    >
      {days.map((c, i) => (
        <li
          key={i}
          aria-hidden="true"
          className={
            c === "O"
              ? "grid size-5 place-items-center rounded border border-line text-fg-muted"
              : c === "N"
                ? "grid size-5 place-items-center rounded bg-foreground text-background"
                : "grid size-5 place-items-center rounded border border-foreground font-semibold"
          }
        >
          {c}
        </li>
      ))}
    </ol>
  );
}

function PatternCard({ pattern, canEdit }: { pattern: RotationPattern; canEdit: boolean }) {
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="m-0 text-base font-semibold">{pattern.name}</h3>
        <span className="text-xs text-fg-muted">
          {pattern.inUse} {pattern.inUse === 1 ? "person" : "people"} on it
        </span>
      </div>
      <p className="m-0 text-sm text-fg-muted">{cycleSummary(pattern.cycle)}</p>
      <CycleStrip cycle={pattern.cycle} />
      {pattern.needsNightPost ? (
        <p className="m-0 text-xs text-fg-muted">Needs a day post and a night post.</p>
      ) : null}
      {canEdit && !pattern.archived ? (
        <ArchivePatternForm patternId={pattern.id} inUse={pattern.inUse} />
      ) : null}
    </article>
  );
}

/**
 * Settings > Rotation patterns (slice L2.19): the company's patterns. Owner, super admin, admin
 * and ops managers add and archive; HR reads. A pattern is never edited: add a new one and move
 * people to it from a date. The default is 5 on, 2 off (owner decision 13, 3 Dec 2026).
 */
async function RotationPatterns() {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  const patterns = await loadRotationPatterns(ctx.supabase, ctx.organisationId, ctx.today);
  const canEdit = hasAnyPack(ctx.access, ROTATION_WRITERS);
  const open = patterns.filter((p) => !p.archived);
  const archived = patterns.filter((p) => p.archived);
  const names = new Set(open.map((p) => p.name.toLowerCase()));
  const presets = ROTATION_PRESETS.filter((p) => !names.has(p.name.toLowerCase()));

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Rotation patterns"
        description={say`${open.length} ${open.length === 1 ? "pattern" : "patterns"} · set one on {a worker}'s page, then apply it on Rota > Rotations.`}
      />
      <p className="m-0 max-w-prose text-sm text-fg-muted">
        {say(
          "Monthly pay covers worked days, approved off days and approved leave. A rotation day not worked and not approved is deducted at monthly gross × days ÷ working days on the rota in the cycle, shown in the run before it is submitted. Owner's rule; confirm with an adviser. {Offices} keep their usual days.",
        )}
      </p>
      {open.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="roster-empty" size="empty" decorative />}
          message={`No patterns yet. Start with ${DEFAULT_ROTATION_PRESET.name}: 5 working days and 2 off days in each 7 days.`}
          action={
            canEdit ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href={presets.length > 0 ? "#presets" : "#own"}>
                  {presets.length > 0 ? "Start from a preset" : "Add a pattern"}
                </Link>
              </Button>
            ) : undefined
          }
          noAction="HR reads patterns only; the sentence tells them where it starts."
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))] gap-4">
          {open.map((p) => (
            <PatternCard key={p.id} pattern={p} canEdit={canEdit} />
          ))}
        </div>
      )}
      {canEdit ? (
        <>
          {presets.length > 0 ? (
            <section
              aria-labelledby="presets"
              className="flex flex-col gap-3 border-t border-line pt-6"
            >
              <h2 id="presets" className="m-0 type-h3">
                Start from a preset
              </h2>
              <ul className="m-0 flex list-none flex-col gap-4 p-0">
                {presets.map((p) => (
                  <li key={p.key} className="flex flex-col gap-2">
                    <p className="m-0 text-sm">
                      <span className="font-medium">{p.name}.</span>{" "}
                      <span className="text-fg-muted">{p.note}</span>
                    </p>
                    <AddPresetPatternForm name={p.name} cycle={p.cycle} label={`Add ${p.name}`} />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section aria-labelledby="own" className="flex flex-col gap-3 border-t border-line pt-6">
            <h2 id="own" className="m-0 type-h3">
              Your own pattern
            </h2>
            <AddPatternForm defaultName="" defaultCycle={DEFAULT_ROTATION_PRESET.cycle} />
          </section>
        </>
      ) : null}
      {archived.length > 0 ? (
        <section
          aria-labelledby="archived"
          className="flex flex-col gap-3 border-t border-line pt-6"
        >
          <h2 id="archived" className="m-0 type-h3">
            Archived · {archived.length}
          </h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,360px),1fr))] gap-4">
            {archived.map((p) => (
              <PatternCard key={p.id} pattern={p} canEdit={false} />
            ))}
          </div>
        </section>
      ) : null}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/rotations">
      <RotationPatterns />
    </RouteGate>
  );
}
