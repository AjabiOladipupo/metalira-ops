import Link from "next/link";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate, lagosToday } from "@/lib/dates";
import { ownFieldText } from "@/lib/own-fields";
import {
  OWN_FIELD_EDITORS,
  canReadOwnFields,
  loadOwnFieldAnswers,
  loadOwnFieldHistory,
  loadOwnFields,
} from "@/server/people/own-fields";
import type { PeoplePageContext } from "@/server/people/page-context";

import { DetailList, NotSet, Section } from "./display";
import { OwnFieldsForm } from "./own-fields-form";

/**
 * The person page's "More details" (slice 2.5): the company's own fields. Row-level security decides
 * which fields and answers the viewer has: HR-only ones reach the owner, a super admin and HR alone.
 * Nobody fills in their own. Nothing shows until the company has a field.
 */
export async function OwnFieldsSection({
  ctx,
  workerId,
  own,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  /** The viewer's own employee record. */
  own: boolean;
}) {
  const { supabase, organisationId, access } = ctx;
  if (!canReadOwnFields(access)) return null;
  const fields = await loadOwnFields(supabase, organisationId);
  if (fields.length === 0) return null;
  const canFill = hasAnyPack(access, OWN_FIELD_EDITORS) && canSeeArea(access, "people");
  const [answers, history] = await Promise.all([
    loadOwnFieldAnswers(supabase, organisationId, fields, [workerId]),
    canFill ? loadOwnFieldHistory(supabase, organisationId, workerId) : Promise.resolve([]),
  ]);
  const mine = answers[workerId] ?? {};
  const byId = new Map(fields.map((f) => [f.id, f]));
  // An archived field's changes stay kept, but it is hidden everywhere.
  const changes = history.filter((h) => byId.has(h.fieldId));
  return (
    <Section
      id="own-fields"
      title="More details"
      description="Your company's own fields. Information only: pay, leave and rotas never read them."
    >
      <DetailList
        items={fields.map((f) => ({
          label: f.visibility === "hr" ? `${f.name} (HR only)` : f.name,
          value: mine[f.id] !== undefined ? ownFieldText(f.kind, mine[f.id]!) : <NotSet />,
        }))}
      />
      {!canFill ? null : own ? (
        <p className="m-0 text-sm text-fg-muted">
          Someone else fills these in for you: nobody changes their own record.
        </p>
      ) : (
        <details className="text-sm">
          <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium">
            Change these details
          </summary>
          <div className="mt-2">
            {/* Drawn again after a save, so "was" is what is saved now. */}
            <OwnFieldsForm
              key={changes[0]?.id ?? "none"}
              workerId={workerId}
              fields={fields}
              answers={mine}
            />
          </div>
        </details>
      )}
      {changes.length > 0 ? (
        <details className="text-sm">
          <summary className="flex min-h-11 w-fit cursor-pointer items-center text-fg-muted">
            Latest changes · {changes.length}
          </summary>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 text-[13px] text-fg-muted">
            {changes.map((h) => {
              const field = byId.get(h.fieldId)!;
              return (
                <li key={h.id} className="break-words">
                  {field.name}: {h.value === null ? "cleared" : ownFieldText(field.kind, h.value)}.{" "}
                  {h.byName ?? "A manager"}, {formatDate(lagosToday(new Date(h.at)))}
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
      {canFill ? (
        <Link href="/app/settings/own-fields" className="w-fit text-sm">
          Set up your own fields
        </Link>
      ) : null}
    </Section>
  );
}
