import Link from "next/link";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate, lagosToday } from "@/lib/dates";
import {
  CONDITION_LABELS,
  EQUIPMENT_READERS,
  SET_OFF_POINTER,
  WRONG_REASON_SAYS,
  itemLabel,
} from "@/lib/equipment";
import { canAccessHref } from "@/lib/nav";
import { getStaffParts } from "@/server/identity/staff-parts";
import { loadEquipmentSites, loadPersonEquipment } from "@/server/people/equipment-data";
import type { PeoplePageContext } from "@/server/people/page-context";
import { loadPersonDocuments } from "@/server/people/staff-documents-data";

import { Section } from "./display";
import { GiveForm, OnPaperForm, ThingActions } from "./equipment-forms";
import { AnswerStatus, EquipmentHistory } from "./equipment-parts";

/**
 * What one person holds (slice 2.4), on their page and on My team: give, take back and the rest, whether
 * they confirmed each thing, and what they had before. The database says who sees and records it.
 */
export async function EquipmentSection({
  ctx,
  workerId,
  name,
  of,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  name: string;
  /** Whose it is, where the page isn't theirs (My team). */
  of?: string;
}) {
  if (!hasAnyPack(ctx.access, EQUIPMENT_READERS) || !canSeeArea(ctx.access, "people")) return null;
  const parts = await getStaffParts(ctx.organisationId);
  if (!parts.equipment) return null;
  const file = await loadPersonEquipment(ctx.supabase, ctx.organisationId, workerId);
  if (!file) return null;
  const waiting = file.can_record && file.held.some((h) => h.can_paper);
  const [sites, documents] = await Promise.all([
    loadEquipmentSites(ctx.supabase, ctx.organisationId),
    // The signed form is a paper on their file, picked from those this person may open.
    waiting && parts.documents
      ? loadPersonDocuments(ctx.supabase, ctx.organisationId, workerId)
      : Promise.resolve(null),
  ]);
  const papers = (documents?.documents ?? [])
    .filter((d) => d.status === "active" && d.opens)
    .map((d) => ({
      value: d.id,
      label: `${d.type}${d.created_at ? `, added ${formatDate(lagosToday(new Date(d.created_at)))}` : ""}`,
    }));
  const keeps = canAccessHref(ctx.access, "/app/people/equipment/new");
  const unconfirmed = file.held.filter((h) => h.answer !== "received").length;
  const agreements = hasAnyPack(ctx.access, SET_OFF_POINTER);
  return (
    <Section
      id="equipment"
      title={of ? `Equipment of ${of}` : "Equipment"}
      description={
        file.held.length === 0
          ? file.has_left
            ? "Nothing left with them."
            : "Nothing from the register is with them."
          : `${file.held.length} ${file.held.length === 1 ? "thing" : "things"} with them${unconfirmed > 0 ? ` · ${unconfirmed} not confirmed` : ""}.`
      }
    >
      {file.own ? (
        <p className="m-0 text-sm text-fg-muted">
          This is your own record: somebody else records it. Yours is in{" "}
          <Link href="/app/my-equipment">My equipment</Link>.
        </p>
      ) : null}
      {file.has_left && file.held.length > 0 ? (
        <p className="m-0 text-sm">
          They have left. Record each thing as it comes back. It never holds final pay back.
        </p>
      ) : null}
      {file.held.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="equipment-held">
          {file.held.map((h) => {
            const label = itemLabel(h);
            return (
              <li
                key={h.item_id}
                className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
                  <span className="flex min-w-0 flex-col gap-1">
                    <Link
                      href={`/app/people/equipment/${h.item_id}`}
                      className="text-[15px] font-semibold break-words text-foreground"
                    >
                      {itemLabel(h, true)}
                    </Link>
                    <span className="text-sm text-fg-muted">
                      Since {formatDate(h.since_on)} · {CONDITION_LABELS[h.condition]}
                      {h.how === "paper" ? " · signed on paper" : ""}
                    </span>
                  </span>
                  <AnswerStatus answer={h.answer} />
                </div>
                {h.answer === "wrong" ? (
                  <p className="m-0 text-sm break-words">
                    {WRONG_REASON_SAYS[h.wrong_reason ?? "other"]}
                    {h.note ? `. ${h.note}` : ""}
                  </p>
                ) : null}
                {h.confirmed_as ? (
                  <p className="m-0 text-sm break-words">
                    They confirmed “{h.confirmed_as}”. Its details changed since, so they are asked
                    again.
                  </p>
                ) : null}
                {file.can_record ? (
                  <>
                    <ThingActions
                      // A new line means a new form.
                      key={h.seen}
                      thing={{
                        itemId: h.item_id,
                        label,
                        counted: h.counted,
                        state: "with_person",
                        condition: h.condition,
                        seen: h.seen,
                        quantity: h.quantity,
                        workerId,
                      }}
                      keeps={keeps}
                      canUndo={h.can_undo}
                      agreements={agreements}
                      sites={sites.options}
                      today={ctx.today}
                    />
                    {h.movement_id && h.can_paper ? (
                      <OnPaperForm movementId={h.movement_id} label={label} papers={papers} />
                    ) : null}
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {file.can_record && !file.has_left ? (
        <GiveForm
          workerId={workerId}
          name={name}
          held={file.held.map((h) => h.item_id)}
          today={ctx.today}
          siteNames={Object.fromEntries(sites.names)}
        />
      ) : null}
      {file.lines.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer py-3 font-medium text-fg-muted">
            History · {file.lines.length}
          </summary>
          <div className="pt-1">
            <EquipmentHistory
              lines={file.lines}
              siteNames={sites.names}
              about="person"
              most={100}
            />
          </div>
        </details>
      ) : null}
    </Section>
  );
}
