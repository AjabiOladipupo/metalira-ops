import Link from "next/link";

import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate, lagosToday } from "@/lib/dates";
import { LETTER_KEEPERS, LETTER_MANAGERS, letterStatusLabel } from "@/lib/letters";
import { writtenStatementDue } from "@/lib/probation";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadLetters } from "@/server/people/letters-data";
import type { PeoplePageContext } from "@/server/people/page-context";

import { Section } from "./display";

const day = (at: string) => formatDate(lagosToday(new Date(at)));

/**
 * The person page's Letters list (slice 2.2a): what was sent to them and where it stands, and for owners and
 * HR their signed contract beside the date their written terms are due (L2.18). One's own record shows
 * nothing here but to an owner: theirs are under My letters.
 */
export async function LettersSection({
  ctx,
  workerId,
  workerActive,
  startDate,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  workerActive: boolean;
  startDate: string;
}) {
  if (!hasAnyPack(ctx.access, LETTER_MANAGERS) || !canSeeArea(ctx.access, "people")) return null;
  if (!(await getStaffParts(ctx.organisationId)).letters) return null;
  const keeper = hasAnyPack(ctx.access, LETTER_KEEPERS);
  const { rows, total } = await loadLetters(ctx.supabase, ctx.organisationId, "all", {
    workerId,
    limit: 30,
  });
  const contract = rows.find((r) => r.is_contract && ["signed", "paper"].includes(r.status));
  const due = writtenStatementDue(startDate);
  return (
    <Section
      id="letters"
      title="Letters"
      description={total === 0 ? "None sent." : `${total} sent.`}
      actions={
        workerActive ? (
          <Button asChild variant="outline" className="h-11 rounded-lg">
            <Link href={`/app/people/letters/send?people=${workerId}`}>Send a letter</Link>
          </Button>
        ) : undefined
      }
    >
      {keeper && workerActive ? (
        <p className="m-0 text-sm" data-testid="signed-contract">
          {contract
            ? `Contract signed ${day(contract.answered_at ?? contract.sent_at)}. `
            : "No signed contract here. "}
          <span className="text-fg-muted">
            Written terms due by {formatDate(due)} (Labour Act s.7: check with your lawyer).
          </span>
        </p>
      ) : null}
      {rows.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="person-letters">
          {rows.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-xl border border-line px-4 py-3"
            >
              <span className="flex min-w-0 flex-col gap-1">
                <Link
                  href={`/app/people/letters/${r.id}`}
                  className="text-[15px] font-semibold break-words text-foreground"
                >
                  {r.name}
                </Link>
                <Status
                  tone={
                    r.late || r.status === "declined"
                      ? "action"
                      : r.status === "sent"
                        ? "pending"
                        : ["signed", "confirmed", "paper"].includes(r.status)
                          ? "done"
                          : "partial"
                  }
                >
                  {letterStatusLabel(r.status, r.kind)}
                  {r.late && r.due_on ? `, due ${formatDate(r.due_on)}` : ""}
                </Status>
              </span>
              <span className="text-sm text-fg-muted">
                {r.answered_at ? day(r.answered_at) : `Sent ${day(r.sent_at)}`}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}
