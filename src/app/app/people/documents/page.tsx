import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { SelectField } from "@/components/form";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { expiryLabel } from "@/lib/certificates/expiry";
import { formatDate, lagosToday } from "@/lib/dates";
import { departmentOptions } from "@/lib/departments";
import { pageWindow, parsePage } from "@/lib/pagination";
import { WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import { personHref } from "@/lib/person-tabs";
import {
  DOCUMENTS_PAGE_SIZE,
  DOCUMENT_LISTS,
  DOCUMENT_LIST_LABELS,
  STAFF_DOCUMENT_KEEPERS,
  isWorkerCategory,
  type DocumentList,
  type StaffDocumentRow,
} from "@/lib/staff-documents";
import { pageSay } from "@/server/identity/company-words";
import { peoplePageContext } from "@/server/people/page-context";
import { loadDepartments } from "@/server/people/people-data";
import { loadDocumentTypes, loadStaffDocuments } from "@/server/people/staff-documents-data";

import { RouteGate } from "../../_shell/slots";
import { AskForDocumentButton } from "../_components/document-row-forms";

export const metadata: Metadata = { title: "Documents" };

const PATH = "/app/people/documents";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

const HINTS: Record<DocumentList, string> = {
  missing: "People who must have a document and have none on file.",
  expiring: "Near its expiry date, or past it. A newer one takes a document off this list.",
  waiting:
    "Sent by people themselves. Open the person's page to look at it and accept it or send it back.",
};

const NONE: Record<DocumentList, string> = {
  missing: "Nobody is missing a document they must have.",
  expiring: "Nothing is close to its expiry date.",
  waiting: "Nothing is waiting for a check.",
};

/**
 * People > Documents (slice 2.1): whose papers are missing, running out, or waiting for a check. Owner,
 * super admin, admin, HR and ops managers; the database leaves out what a viewer may not check, and one's
 * own record but for an owner.
 */
async function Documents({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/documents">["searchParams"];
}) {
  const [query, ctx, say] = await Promise.all([searchParams, peoplePageContext(), pageSay()]);
  const list = DOCUMENT_LISTS.find((l) => l === first(query.list)) ?? "missing";
  const dept = UUID.test(first(query.dept)) ? first(query.dept) : "";
  const category = isWorkerCategory(first(query.category)) ? first(query.category) : "";
  const type = UUID.test(first(query.type)) ? first(query.type) : "";
  const page = parsePage(first(query.page));
  const filter = {
    departmentId: dept || null,
    category: isWorkerCategory(category) ? category : null,
    typeId: type || null,
  };
  const [types, departments, ...lists] = await Promise.all([
    loadDocumentTypes(ctx.supabase, ctx.organisationId),
    loadDepartments(ctx.supabase, ctx.organisationId),
    ...DOCUMENT_LISTS.map((l) =>
      loadStaffDocuments(ctx.supabase, ctx.organisationId, l, {
        ...filter,
        page: l === list ? page : 1,
        limit: l === list ? DOCUMENTS_PAGE_SIZE : 1,
      }),
    ),
  ]);
  const shown = lists[DOCUMENT_LISTS.indexOf(list)]!;
  const keeper = hasAnyPack(ctx.access, STAFF_DOCUMENT_KEEPERS);
  const active = types.filter((t) => !t.archived);
  const hrefFor = (over: Partial<Record<"list" | "page", string>>) => {
    const p = new URLSearchParams();
    const all = { list, dept, category, type, ...over };
    for (const [k, v] of Object.entries(all)) if (v) p.set(k, v);
    return `${PATH}?${p}`;
  };
  const filtered = Boolean(dept || category || type);
  const nobodyMust = active.every((t) => t.requiredOf === "nobody");
  // One type at a time can be asked of a whole page.
  const askable =
    type && list !== "waiting" ? shown.rows.filter((r) => r.can_ask && !r.asked_on) : [];
  const pages = pageWindow(shown.total, page, DOCUMENTS_PAGE_SIZE as 50);

  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Documents"
        description={HINTS[list]}
        actions={
          keeper ? (
            <Button asChild variant="outline">
              <Link href="/app/settings/document-types">Document types</Link>
            </Button>
          ) : undefined
        }
      />
      <nav aria-label="Which documents" className="flex flex-wrap gap-2">
        {DOCUMENT_LISTS.map((l, i) => (
          <Button
            key={l}
            asChild
            variant={l === list ? "default" : "outline"}
            className="h-11 rounded-lg"
          >
            <Link href={hrefFor({ list: l })} aria-current={l === list ? "page" : undefined}>
              {DOCUMENT_LIST_LABELS[l]}
              <span className="tabular-nums">{lists[i]!.total.toLocaleString("en-NG")}</span>
            </Link>
          </Button>
        ))}
      </nav>
      <form
        method="get"
        action={PATH}
        aria-label="Filter documents"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-end gap-3"
      >
        <input type="hidden" name="list" value={list} />
        <SelectField
          label="Type"
          name="type"
          defaultValue={type}
          placeholder="Any type"
          options={active.map((t) => ({ value: t.id, label: t.name }))}
        />
        <SelectField
          label="Department"
          name="dept"
          defaultValue={dept}
          placeholder="Any department"
          options={departmentOptions(departments)}
        />
        <SelectField
          label={say("{Staff|adj} category")}
          name="category"
          defaultValue={category}
          placeholder="Any category"
          options={WORKER_CATEGORY_OPTIONS}
        />
        <div className="flex gap-2">
          <Button type="submit" variant="outline" className="h-11 rounded-lg">
            Show
          </Button>
          {filtered ? (
            <Button asChild variant="ghost" className="h-11 rounded-lg">
              <Link href={`${PATH}?list=${list}`}>Clear</Link>
            </Button>
          ) : null}
        </div>
      </form>

      {shown.not_named > 0 ? (
        <p className="m-0 text-sm text-fg-muted" role="note">
          {shown.not_named} more {shown.not_named === 1 ? "is" : "are"} restricted: an owner, a
          super admin or HR checks {shown.not_named === 1 ? "it" : "them"}.
        </p>
      ) : null}

      {shown.rows.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={
            list === "missing" && nobodyMust
              ? "No document is marked as one people must have, so nothing can be missing."
              : NONE[list]
          }
          action={
            list === "missing" && nobodyMust && keeper ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/settings/document-types">Choose who must have what</Link>
              </Button>
            ) : undefined
          }
          noAction="Nothing is waiting here, or HR sets the types up."
        />
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="documents-list">
            {shown.rows.map((r) => (
              <Row
                key={`${r.worker_id}-${r.type_id}-${r.id ?? ""}`}
                row={r}
                list={list}
                today={ctx.today}
              />
            ))}
          </ul>
          <Pagination
            pages={pages}
            label="Documents pages"
            hrefFor={(n) => hrefFor({ page: String(n) })}
            sizePicker={
              askable.length > 1 ? (
                <AskForDocumentButton
                  workerIds={[...new Set(askable.map((r) => r.worker_id))]}
                  typeIds={[type]}
                  label={`Ask the ${askable.length} on this page`}
                />
              ) : undefined
            }
          />
          {!type && list === "missing" ? (
            <p className="m-0 text-sm text-fg-muted">
              Choose one type above to ask everyone on the page at once.
            </p>
          ) : null}
        </>
      )}
    </>
  );
}

function Row({ row, list, today }: { row: StaffDocumentRow; list: DocumentList; today: string }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Link
          href={personHref(row.worker_id, "documents")}
          className="text-[15px] font-semibold text-foreground"
        >
          {row.name}
        </Link>
        <span className="text-sm">
          {row.type}
          {row.staff_id ? <span className="text-fg-muted"> · {row.staff_id}</span> : null}
        </span>
        {list === "expiring" ? (
          <Status tone={row.expires_on && row.expires_on < today ? "action" : "partial"}>
            {/* Each row is already inside its type's own warning days. */}
            {expiryLabel(row.expires_on, 180, today)}
          </Status>
        ) : null}
        {row.asked_on ? (
          <span className="text-xs text-fg-muted">
            Asked {formatDate(lagosToday(new Date(row.asked_on)))}
          </span>
        ) : null}
        {list === "waiting" && row.created_at ? (
          <span className="text-xs text-fg-muted">
            Sent {formatDate(lagosToday(new Date(row.created_at)))}
          </span>
        ) : null}
      </div>
      {list === "waiting" ? (
        <Button asChild variant="outline" className="h-11 rounded-lg">
          <Link href={personHref(row.worker_id, "documents")}>Check it</Link>
        </Button>
      ) : row.can_ask && !row.asked_on ? (
        <AskForDocumentButton
          workerIds={[row.worker_id]}
          typeIds={[row.type_id]}
          name={`${row.type}, ${row.name}`}
        />
      ) : null}
    </li>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/documents">) {
  return (
    <RouteGate href={PATH}>
      <Documents searchParams={searchParams} />
    </RouteGate>
  );
}
