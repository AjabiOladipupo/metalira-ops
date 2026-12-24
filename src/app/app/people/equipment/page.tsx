import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Field, SelectField } from "@/components/form";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { canSeeArea } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import {
  CONDITION_LABELS,
  EQUIPMENT_PAGE_SIZE,
  EQUIPMENT_VIEWS,
  EQUIPMENT_VIEW_LABELS,
  itemLabel,
  type EquipmentCounts,
  type EquipmentView,
  type RegisterRow,
} from "@/lib/equipment";
import { labelInWords } from "@/lib/label-words";
import { canAccessHref } from "@/lib/nav";
import { pageWindow, parsePage } from "@/lib/pagination";
import { personHref } from "@/lib/person-tabs";
import { pageSay } from "@/server/identity/company-words";
import {
  loadEquipmentCounts,
  loadEquipmentKinds,
  loadEquipmentSites,
  loadRegister,
} from "@/server/people/equipment-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { AnswerStatus } from "../_components/equipment-parts";

export const metadata: Metadata = { title: "Equipment" };

const PATH = "/app/people/equipment";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

const HINTS: Partial<Record<EquipmentView, string>> = {
  unconfirmed: "Given, and the person hasn't said they received it yet.",
  leavers: "Still with people who left. It never holds their final pay back.",
  wrong: "The person says something is wrong. Open their page to put it right.",
  lost: "Marked lost. Nothing is taken from anyone's pay for it.",
};

const NONE: Record<EquipmentView, string> = {
  all: "Nothing matches.",
  people: "Nothing is with anybody.",
  unconfirmed: "Everyone has confirmed what they were given.",
  leavers: "Nobody who left still has something.",
  wrong: "Nobody says anything is wrong.",
  sites: "Nothing is kept there.",
  in_hand: "Everything is given out.",
  lost: "Nothing is marked lost.",
  retired: "Nothing is written off.",
};

const countOf = (view: EquipmentView, c: EquipmentCounts): number | null =>
  view === "all" ? null : c[view];

/**
 * People > Equipment (slice 2.4): who has which laptop, radio or key. Owner, super admin, admin, HR and ops
 * managers keep it, Finance reads it, and a line manager sees their own team's; the database decides.
 */
async function Equipment({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/equipment">["searchParams"];
}) {
  const [query, ctx, say] = await Promise.all([searchParams, peoplePageContext(), pageSay()]);
  const view = EQUIPMENT_VIEWS.find((v) => v === first(query.list)) ?? "all";
  const kind = UUID.test(first(query.kind)) ? first(query.kind) : "";
  const site = UUID.test(first(query.site)) ? first(query.site) : "";
  const q = first(query.q).slice(0, 80);
  const page = parsePage(first(query.page));
  const [counts, kinds, sites, list] = await Promise.all([
    loadEquipmentCounts(ctx.supabase, ctx.organisationId),
    loadEquipmentKinds(ctx.supabase, ctx.organisationId),
    loadEquipmentSites(ctx.supabase, ctx.organisationId),
    loadRegister(ctx.supabase, ctx.organisationId, view, {
      kindId: kind || null,
      siteId: view === "sites" ? site || null : null,
      q: q || null,
      page,
    }),
  ]);
  const keeps = canAccessHref(ctx.access, `${PATH}/new`);
  const people = canSeeArea(ctx.access, "people");
  const hrefFor = (over: Partial<Record<"list" | "page", string>>) => {
    const p = new URLSearchParams();
    const all = { list: view, kind, site: view === "sites" ? site : "", q, ...over };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `${PATH}?${p}`;
  };
  const filtered = Boolean(kind || q || (view === "sites" && site));
  // Lists with nothing in them stay out of the way, but for the first ones.
  const views = EQUIPMENT_VIEWS.filter(
    (v) =>
      v === view ||
      v === "all" ||
      v === "people" ||
      (list.scope !== "team" && v === "in_hand") ||
      (countOf(v, counts) ?? 0) > 0,
  );
  const pages = pageWindow(list.total, page, EQUIPMENT_PAGE_SIZE as 50);

  const header = (
    <PageHeader
      back={people ? { href: "/app/people", label: "People" } : undefined}
      eyebrow="People"
      title="Equipment"
      description={
        HINTS[view] ??
        (list.scope === "team"
          ? "What your team holds."
          : "Who has each laptop, radio, key and uniform, and who had it before.")
      }
      actions={
        keeps ? (
          <>
            <Button asChild variant="outline" className="h-10 rounded-lg">
              <Link href={`${PATH}/import`}>Import a file</Link>
            </Button>
            <Button asChild className="h-10 rounded-lg">
              <Link href={`${PATH}/new`}>Add equipment</Link>
            </Button>
          </>
        ) : undefined
      }
    />
  );

  if (!counts.any) {
    return (
      <>
        {header}
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={
            keeps
              ? "Add what your company hands out: a laptop, a till key, a radio, ID lanyards."
              : "Nothing is in the register yet. HR or an operations manager adds it."
          }
          action={
            keeps ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href={`${PATH}/new`}>Add the first</Link>
              </Button>
            ) : undefined
          }
          noAction="HR or an operations manager adds equipment; the sentence says so."
          help="equipment"
        />
      </>
    );
  }

  return (
    <>
      {header}
      <nav aria-label="Which equipment" className="flex flex-wrap gap-2">
        {views.map((v) => (
          <Button
            key={v}
            asChild
            variant={v === view ? "default" : "outline"}
            className="h-11 rounded-lg"
          >
            <Link href={hrefFor({ list: v })} aria-current={v === view ? "page" : undefined}>
              {labelInWords(EQUIPMENT_VIEW_LABELS[v], say)}
              {countOf(v, counts) === null ? null : (
                <span className="tabular-nums">{countOf(v, counts)!.toLocaleString("en-NG")}</span>
              )}
            </Link>
          </Button>
        ))}
      </nav>
      <form
        method="get"
        action={PATH}
        aria-label="Find equipment"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3"
      >
        <input type="hidden" name="list" value={view} />
        <Field
          label="Find"
          name="q"
          type="search"
          maxLength={80}
          defaultValue={q}
          placeholder="Tag, name, person or staff ID"
        />
        {kinds.length > 0 ? (
          <SelectField
            label="Kind"
            name="kind"
            defaultValue={kind}
            placeholder="Any kind"
            options={kinds.map((k) => ({ value: k.id, label: k.name }))}
          />
        ) : null}
        {view === "sites" ? (
          <SelectField
            label={say("{Site}")}
            name="site"
            defaultValue={site}
            placeholder={say("Any {site}")}
            options={[...sites.names].map(([value, label]) => ({ value, label }))}
          />
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" variant="outline" className="h-11 rounded-lg">
            Show
          </Button>
          {filtered ? (
            <Button asChild variant="ghost" className="h-11 rounded-lg">
              <Link href={`${PATH}?list=${view}`}>Clear</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {list.rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={filtered ? "Nothing matches. Clear the search to see everything." : NONE[view]}
          noAction="Nothing is waiting here, or the search is cleared above."
        />
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="equipment-list">
            {list.rows.map((r) => (
              <Row
                key={`${r.item_id}-${r.worker_id ?? ""}`}
                row={r}
                site={r.site_id ? (sites.names.get(r.site_id) ?? say("{A site}")) : null}
                openPerson={people}
              />
            ))}
          </ul>
          <Pagination
            pages={pages}
            label="Equipment pages"
            hrefFor={(n) => hrefFor({ page: String(n) })}
          />
        </>
      )}
    </>
  );
}

const STATE_LABELS = { in_hand: "Not given out", lost: "Lost", retired: "Written off" } as const;

function Row({
  row,
  site,
  openPerson,
}: {
  row: RegisterRow;
  site: string | null;
  openPerson: boolean;
}) {
  const label = itemLabel(row, row.worker_id !== null);
  const held = row.worker_id !== null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3">
      <span className="flex min-w-0 flex-col gap-0.5">
        <Link
          href={`/app/people/equipment/${row.item_id}`}
          className="flex min-h-7 items-center text-[15px] font-semibold break-words text-foreground"
        >
          {label}
        </Link>
        <span className="text-sm text-fg-muted">
          {row.name && row.tag ? `${row.kind} · ` : ""}
          {row.counted && !held
            ? row.quantity === 0
              ? "None out"
              : `${row.quantity.toLocaleString("en-NG")} out, with ${row.holders} ${row.holders === 1 ? "person" : "people"}`
            : CONDITION_LABELS[row.condition]}
          {row.stopped ? " · not handed out any more" : ""}
        </span>
      </span>
      {held ? (
        <span className="flex min-w-0 flex-col gap-1 sm:items-end">
          <span className="text-[15px]">
            {openPerson ? (
              <Link
                href={personHref(row.worker_id!, "equipment")}
                className="font-medium text-foreground"
              >
                {row.worker}
              </Link>
            ) : (
              <span className="font-medium">{row.worker}</span>
            )}
            <span className="text-sm text-fg-muted"> · {row.staff_id}</span>
          </span>
          {row.has_left ? (
            <Status tone="action">
              Left{row.left_on ? ` ${formatDate(row.left_on)}` : ""}, not returned
            </Status>
          ) : (
            <AnswerStatus answer={row.answer} />
          )}
        </span>
      ) : site ? (
        <Status tone="partial">At {site}</Status>
      ) : row.counted ? null : (
        <Status tone={row.state === "lost" ? "action" : "pending"}>
          {STATE_LABELS[row.state as keyof typeof STATE_LABELS]}
        </Status>
      )}
    </li>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/equipment">) {
  return (
    <RouteGate href={PATH}>
      <Equipment searchParams={searchParams} />
    </RouteGate>
  );
}
