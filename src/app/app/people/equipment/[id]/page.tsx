import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import {
  CONDITION_LABELS,
  EQUIPMENT_VALUE_READERS,
  EQUIPMENT_VALUE_SETTERS,
  SET_OFF_POINTER,
  itemLabel,
} from "@/lib/equipment";
import { formatNaira, koboToMajorString, toKobo } from "@/lib/money";
import { personHref } from "@/lib/person-tabs";
import { pageSay } from "@/server/identity/company-words";
import {
  loadEquipmentItem,
  loadEquipmentKinds,
  loadEquipmentSites,
  loadEquipmentValue,
} from "@/server/people/equipment-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { DetailList, Section } from "../../_components/display";
import { ThingActions } from "../../_components/equipment-forms";
import { AnswerStatus, EquipmentHistory } from "../../_components/equipment-parts";
import { EditItem } from "../item-form";

export const metadata: Metadata = { title: "Equipment" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One item (slice 2.4): who has it now, what can happen to it, and who had it before. */
async function Item({ params }: { params: PageProps<"/app/people/equipment/[id]">["params"] }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const ctx = await peoplePageContext();
  const item = await loadEquipmentItem(ctx.supabase, ctx.organisationId, id);
  if (!item) notFound();
  const seesValue = hasAnyPack(ctx.access, EQUIPMENT_VALUE_READERS);
  const [sites, kinds, value] = await Promise.all([
    loadEquipmentSites(ctx.supabase, ctx.organisationId),
    item.can_keep ? loadEquipmentKinds(ctx.supabase, ctx.organisationId) : Promise.resolve([]),
    seesValue ? loadEquipmentValue(ctx.supabase, ctx.organisationId, id) : Promise.resolve(null),
  ]);
  const say = await pageSay();
  const label = itemLabel(item);
  const site = item.site_id ? (sites.names.get(item.site_id) ?? say("{a site}")) : null;
  const person = (workerId: string, name: string) =>
    canSeeArea(ctx.access, "people") ? (
      <Link href={personHref(workerId, "equipment")}>{name}</Link>
    ) : (
      name
    );
  const out = item.out ?? 0;
  const withPeople = item.people ?? 0;
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/equipment", label: "Equipment" }}
        eyebrow={item.kind}
        title={label}
        description={
          item.counted
            ? `Handed out in numbers. ${out.toLocaleString("en-NG")} out, with ${withPeople.toLocaleString("en-NG")} ${withPeople === 1 ? "person" : "people"}.`
            : undefined
        }
      />
      {item.counted ? (
        <Section id="holders" title="Who has it">
          {item.holders.length === 0 ? (
            <p className="m-0 text-sm">Nobody has one now.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="equipment-holders">
              {item.holders.map((h) => (
                <li
                  key={h.worker_id}
                  className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-xl border border-line px-4 py-3"
                >
                  <span className="text-[15px]">
                    <strong className="tabular-nums">{h.quantity}</strong> with{" "}
                    {person(h.worker_id, h.worker)}
                    <span className="text-sm text-fg-muted"> · {h.staff_id}</span>
                  </span>
                  {h.has_left ? (
                    <Status tone="action">Left, not returned</Status>
                  ) : (
                    <AnswerStatus answer={h.answer} />
                  )}
                </li>
              ))}
            </ul>
          )}
          {withPeople > item.holders.length ? (
            <p className="m-0 text-sm">
              The first {item.holders.length}.{" "}
              <Link
                href={`/app/people/equipment?list=people&q=${encodeURIComponent(item.name ?? "")}`}
              >
                See everyone
              </Link>
            </p>
          ) : null}
          <p className="m-0 text-sm text-fg-muted">
            {item.stopped
              ? "It isn't handed out any more. What people have stays with them."
              : "Give it, or take it back, on the person's page under Equipment."}
          </p>
        </Section>
      ) : (
        <section
          aria-label="Where it is"
          className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4"
          data-testid="equipment-now"
        >
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
            <p className="m-0 text-lg font-semibold">
              {item.worker_id ? (
                <>
                  With {person(item.worker_id, item.worker ?? "somebody")}
                  <span className="text-sm font-normal text-fg-muted"> · {item.staff_id}</span>
                </>
              ) : site ? (
                `At ${site}`
              ) : item.state === "lost" ? (
                "Lost"
              ) : item.state === "retired" ? (
                "Written off"
              ) : (
                "Not given out"
              )}
            </p>
            {item.worker_id ? (
              item.has_left ? (
                <Status tone="action">They left. Not returned</Status>
              ) : (
                <AnswerStatus answer={item.answer} />
              )
            ) : null}
          </div>
          <p className="m-0 text-sm text-fg-muted">
            {CONDITION_LABELS[item.condition]}
            {item.since_on ? ` · since ${formatDate(item.since_on)}` : ""}
          </p>
          {item.can_record ? (
            <ThingActions
              key={item.seen}
              thing={{
                itemId: item.item_id,
                label,
                counted: false,
                state: item.state,
                condition: item.condition,
                seen: item.seen,
                quantity: 1,
                workerId: item.worker_id,
              }}
              keeps={item.can_keep}
              canUndo={item.can_undo}
              agreements={hasAnyPack(ctx.access, SET_OFF_POINTER)}
              sites={sites.options.filter((s) => s.value !== item.site_id)}
              today={ctx.today}
            />
          ) : null}
        </section>
      )}
      {seesValue && value ? (
        <DetailList
          items={[
            {
              label: "What it cost, for your reference",
              value: formatNaira(toKobo(value)),
              testId: "equipment-value",
            },
          ]}
        />
      ) : null}
      {item.can_keep ? (
        <EditItem
          item={{
            id: item.item_id,
            kindId: item.kind_id,
            name: item.name ?? "",
            tag: item.tag ?? "",
            counted: item.counted,
            stopped: item.stopped,
            asksAgain: item.asks_again,
          }}
          kinds={kinds.filter((k) => !k.archived || k.id === item.kind_id)}
          value={
            hasAnyPack(ctx.access, EQUIPMENT_VALUE_SETTERS)
              ? value
                ? koboToMajorString(toKobo(value))
                : ""
              : undefined
          }
        />
      ) : null}
      <Section id="history" title="Who had it">
        {item.lines.length === 0 ? (
          <p className="m-0 text-sm">Nothing recorded yet.</p>
        ) : (
          <EquipmentHistory lines={item.lines} siteNames={sites.names} about="item" most={200} />
        )}
      </Section>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/people/equipment/[id]">) {
  return (
    <RouteGate href="/app/people/equipment/[id]">
      <Item params={params} />
    </RouteGate>
  );
}
