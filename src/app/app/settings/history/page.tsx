import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { FilterDisclosure } from "@/components/filter-disclosure";
import { PageHeader } from "@/components/page-header";
import { FILTER_FIELD, FilterSelect } from "@/components/people-filters-form";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import type { HistoryLine } from "@/lib/change-history/describe";
import {
  HISTORY_CHANNELS,
  HISTORY_CSV_LINES,
  HISTORY_CSV_PER_HOUR,
  HISTORY_PATH,
  historyHref,
  parseHistoryFilters,
  type HistoryFilters,
} from "@/lib/change-history/filters";
import { HISTORY_KINDS } from "@/lib/change-history/words";
import { formatDate, todayIn } from "@/lib/dates";
import { canAccessHref } from "@/lib/nav";
import { personHref } from "@/lib/person-tabs";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  findHistoryPeople,
  loadHistoryManagers,
  loadHistoryPage,
  loadHistoryPerson,
  type HistoryManager,
  type HistoryPerson,
} from "@/server/change-history/load";
import { companyZone } from "@/server/change-history/zone";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import { DownloadHistoryButton } from "./download-button";

export const metadata: Metadata = { title: "Change history" };

/** The day and the time of a line, in the company's time. */
function clock(at: string, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

function Line({ line, zone, people }: { line: HistoryLine; zone: string; people: boolean }) {
  // Someone the sentence names isn't named again under it.
  const about = line.about.filter((a) => !line.person || a.workerId !== line.person.workerId);
  return (
    <li
      className="grid grid-cols-1 gap-1 border-t border-line py-3.5 first:border-t-0 lg:grid-cols-[72px_minmax(0,1fr)] lg:gap-4"
      data-testid="history-line"
    >
      <time dateTime={line.at} className="text-[13px] text-fg-muted tabular-nums lg:pt-0.5">
        {clock(line.at, zone)}
      </time>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="m-0 text-[15px] [overflow-wrap:anywhere]">
          <span className="font-semibold">{line.who}</span>{" "}
          {line.person && people ? (
            <>
              {line.did.slice(0, line.person.from)}
              <Link href={personHref(line.person.workerId)}>
                {line.did.slice(line.person.from, line.person.to)}
              </Link>
              {line.did.slice(line.person.to)}
            </>
          ) : (
            line.did
          )}
          {line.via ? <span className="text-fg-muted"> {line.via}</span> : null}
        </p>
        {about.length > 0 ? (
          <p className="m-0 text-sm [overflow-wrap:anywhere] text-fg-muted">
            {about.map((a, i) => (
              <span key={`${a.label}-${a.name}`}>
                {i > 0 ? " · " : null}
                {a.label}:{" "}
                {a.workerId && people ? (
                  <Link href={personHref(a.workerId)}>{a.name}</Link>
                ) : (
                  a.name
                )}
              </span>
            ))}
          </p>
        ) : null}
        {line.details.length > 0 ? (
          <dl className="m-0 flex flex-wrap gap-x-4 gap-y-0.5 text-sm">
            {line.details.map((d) => (
              <div key={d.label} className="flex min-w-0 gap-1.5">
                <dt className="shrink-0 text-fg-muted">{d.label}:</dt>
                <dd className="m-0 min-w-0 [overflow-wrap:anywhere] tabular-nums">{d.text}</dd>
              </div>
            ))}
          </dl>
        ) : null}
        {line.reason ? (
          <p className="m-0 text-sm [overflow-wrap:anywhere]">
            <span className="text-fg-muted">Reason:</span> {line.reason}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function Filters({
  filters,
  person,
  managers,
  active,
  download,
}: {
  filters: HistoryFilters;
  person: HistoryPerson | null;
  managers: readonly HistoryManager[];
  active: number;
  /** There is something to download. */
  download: boolean;
}) {
  const names = new Map<string, number>();
  for (const m of managers) names.set(m.name, (names.get(m.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const label = (m: HistoryManager) => {
    const n = (seen.get(m.name) ?? 0) + 1;
    seen.set(m.name, n);
    // Two people of one name are told apart, never by an email.
    const name = (names.get(m.name) ?? 0) > 1 ? `${m.name} (${n})` : m.name;
    return m.left ? `${name}, left` : name;
  };
  return (
    <FilterDisclosure
      active={active}
      clear={
        <>
          {active > 0 ? <Link href={HISTORY_PATH}>Clear filters</Link> : null}
          {download ? (
            <div className="ml-auto">
              <DownloadHistoryButton
                href={historyHref({ ...filters, before: null }, `${HISTORY_PATH}/download`)}
              />
            </div>
          ) : null}
        </>
      }
    >
      <form
        action={HISTORY_PATH}
        method="get"
        aria-label="Filter the change history"
        className="flex flex-col gap-3 rounded-xl border border-line p-4"
      >
        <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
          {person ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <span className="text-[13px] font-medium">Person</span>
              <input type="hidden" name="person" value={person.id} />
              <span className="flex h-10 min-w-0 items-center gap-2 text-sm">
                <span className="truncate">{person.name}</span>
                <Link href={historyHref({ ...filters, person: null, before: null })}>Everyone</Link>
              </span>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor="history-q" className="text-[13px] font-medium">
                Person, by name or staff ID
              </label>
              <input
                id="history-q"
                name="q"
                type="search"
                defaultValue={filters.q}
                maxLength={100}
                autoComplete="off"
                className={FILTER_FIELD}
              />
            </div>
          )}
          <FilterSelect
            name="by"
            label="Changed by"
            value={filters.by ?? ""}
            any="Anyone"
            options={[
              ...managers.map((m) => ({ value: m.id, label: label(m) })),
              ...Object.entries(HISTORY_CHANNELS).map(([value, text]) => ({ value, label: text })),
            ]}
          />
          <FilterSelect
            name="kind"
            label="Kind of change"
            value={filters.kind ?? ""}
            any="Every kind"
            options={Object.entries(HISTORY_KINDS).map(([value, text]) => ({ value, label: text }))}
          />
          {(["from", "to"] as const).map((name) => (
            <div key={name} className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={`history-${name}`} className="text-[13px] font-medium">
                {name === "from" ? "From" : "To"}
              </label>
              <input
                id={`history-${name}`}
                name={name}
                type="date"
                defaultValue={filters[name]}
                className={FILTER_FIELD}
              />
            </div>
          ))}
        </div>
        <label className="flex min-h-11 items-center gap-2.5 text-sm">
          <input
            type="checkbox"
            name="all"
            value="1"
            defaultChecked={filters.all}
            className="size-4 accent-foreground"
          />
          Also show the app&apos;s own records, such as each clock-in and counter
        </label>
        <div>
          <Button type="submit" className="h-11 rounded-lg">
            Show changes
          </Button>
        </div>
      </form>
    </FilterDisclosure>
  );
}

/**
 * Settings > Change history (slice 2.6b, docs/PHASE_12_WAVE_2.md): who changed what, when and why, in
 * plain words, from the log the app has always kept. Owners, super admins and admins, each as far as the
 * database lets them read the log.
 */
async function ChangeHistory({
  searchParams,
}: {
  searchParams: PageProps<"/app/settings/history">["searchParams"];
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const zone = await companyZone(supabase, organisationId);
  const today = todayIn(zone);
  const filters = parseHistoryFilters(await searchParams, today);

  // A name or staff ID that is one person's shows them; more than one asks which.
  const found = filters.q ? await findHistoryPeople(supabase, organisationId, filters.q) : [];
  const [only] = found;
  if (only && found.length === 1) redirect(historyHref({ ...filters, person: only.id, q: "" }));

  const choosing = filters.q !== "";
  const [person, managers, page] = await Promise.all([
    filters.person ? loadHistoryPerson(supabase, organisationId, filters.person) : null,
    loadHistoryManagers(supabase, organisationId),
    choosing ? null : loadHistoryPage(supabase, organisationId, filters, { say, zone }),
  ]);
  const defaults = parseHistoryFilters({}, today);
  const active =
    (filters.person || filters.q ? 1 : 0) +
    (filters.by ? 1 : 0) +
    (filters.kind ? 1 : 0) +
    (filters.from !== defaults.from || filters.to !== defaults.to ? 1 : 0) +
    (filters.all ? 1 : 0);

  const days: { day: string; lines: HistoryLine[] }[] = [];
  for (const line of page?.lines ?? []) {
    const day = todayIn(zone, new Date(line.at));
    const last = days.at(-1);
    if (last?.day === day) last.lines.push(line);
    else days.push({ day, lines: [line] });
  }
  const people = canAccessHref(access, "/app/people");

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Change history"
        description={
          person
            ? `What changed on ${person.name}'s record, who did it and when.`
            : "Who changed what, when and why. Nothing here can be edited."
        }
      />
      <Filters
        filters={filters}
        person={person}
        managers={managers}
        active={active}
        download={page !== null && page.lines.length > 0}
      />
      {choosing ? (
        found.length > 0 ? (
          <section aria-labelledby="which-person" className="flex flex-col gap-3">
            <h2 id="which-person" className="m-0 type-h3">
              {found.length > 10 ? "Many people match. Type more of the name." : "Which person?"}
            </h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {found.slice(0, 10).map((p) => (
                <li key={p.id}>
                  <Link
                    href={historyHref({ ...filters, person: p.id, q: "" })}
                    className="flex min-h-11 items-center"
                  >
                    {p.name}
                    {p.staffId ? `, ${p.staffId}` : ""}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <EmptyState
            message={`Nobody is called “${filters.q}”, and no staff ID holds it.`}
            noAction="The filter above clears it."
            secondary={
              <Button asChild variant="outline" className="h-11 rounded-lg">
                <Link href={historyHref({ ...filters, q: "" })}>Show everyone</Link>
              </Button>
            }
          />
        )
      ) : page && page.lines.length > 0 ? (
        <div className="flex flex-col gap-6" data-testid="history">
          {days.map(({ day, lines }) => (
            <section key={day} aria-labelledby={`day-${day}`} className="flex flex-col gap-1">
              <h2 id={`day-${day}`} className="m-0 type-h3">
                {day === today ? "Today" : formatDate(day)}
              </h2>
              <ol className="m-0 flex list-none flex-col p-0">
                {lines.map((line) => (
                  <Line key={line.id} line={line} zone={zone} people={people} />
                ))}
              </ol>
            </section>
          ))}
          <nav aria-label="Pages" className="flex flex-wrap gap-2 border-t border-line pt-4">
            {filters.before ? (
              <Button asChild variant="outline" className="h-11 rounded-lg">
                <Link href={historyHref({ ...filters, before: null })}>Newest</Link>
              </Button>
            ) : null}
            {page.older ? (
              <Button asChild variant="outline" className="h-11 rounded-lg">
                <Link href={historyHref({ ...filters, before: page.older })} rel="next">
                  Older changes
                </Link>
              </Button>
            ) : (
              <p className="m-0 text-sm text-fg-muted">
                No changes before this, from {formatDate(filters.from)}.
              </p>
            )}
          </nav>
        </div>
      ) : (
        <EmptyState
          message={active > 0 ? "No changes fit these filters." : "No changes in the last 90 days."}
          noAction="A record of what others do: nothing to add here."
          help="change-history"
        />
      )}
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        Phone numbers, emails, addresses and other private details read “changed”, without what they
        were.{" "}
        {hasAnyPack(access, ["owner", "super_admin"])
          ? null
          : "Pay and other parts your role doesn't show are left out. "}
        A download holds up to {HISTORY_CSV_LINES.toLocaleString("en-NG")} lines,{" "}
        {HISTORY_CSV_PER_HOUR} times an hour, and is itself listed here.
      </p>
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/settings/history">) {
  return (
    <RouteGate href="/app/settings/history">
      <ChangeHistory searchParams={searchParams} />
    </RouteGate>
  );
}
