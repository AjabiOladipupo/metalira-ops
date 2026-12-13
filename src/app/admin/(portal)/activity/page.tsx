import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { adminActionLabel } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { requireAdmin } from "@/server/admin/session";
import { ADMIN_LOG_PAGE, loadAdminLog } from "@/server/admin/team";

export const metadata: Metadata = { title: "Activity" };

/** A before/after value in one short line (roles and ids only are ever logged here). */
function brief(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return String(value);
  const parts = Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !key.endsWith("_id"))
    .map(([key, v]) => `${key.replace(/_/g, " ")}: ${String(v)}`);
  return parts.length > 0 ? parts.join(", ") : null;
}

function beforeParam(value: string | string[] | undefined): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\d{1,15}$/.test(raw)) return null;
  return Number(raw);
}

async function ActivityInner({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin("read");
  const before = beforeParam((await searchParams).before);
  const rows = await loadAdminLog(before);
  const last = rows.at(-1);
  return (
    <>
      <PageHeader
        title="Activity"
        description="Every admin action, newest first. Nothing here is ever changed or removed."
      />
      {rows.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          Nothing logged {before ? "before this" : "yet"}.
        </p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-2 p-0" data-testid="admin-activity">
          {rows.map((r) => {
            const was = brief(r.before);
            const now = brief(r.after);
            return (
              <li
                key={r.id}
                className="flex flex-col gap-0.5 rounded-lg border border-line p-3 sm:flex-row sm:gap-4"
              >
                <span className="shrink-0 text-xs text-fg-muted tabular-nums sm:w-44">
                  {formatDateTime(r.createdAt)}
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-semibold">{adminActionLabel(r.action)}</span>
                  <span className="text-sm break-all">
                    {r.actorEmail ?? "Metalira database"}
                    {r.target ? ` · ${r.target}` : ""}
                  </span>
                  {was || now ? (
                    <span className="text-xs text-fg-muted">
                      {was ? `Was ${was}. ` : ""}
                      {now ? `Now ${now}.` : ""}
                    </span>
                  ) : null}
                  {r.reason ? <span className="text-xs text-fg-muted">{r.reason}</span> : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <div className="flex gap-4 text-sm">
        {before ? <Link href="/admin/activity">Newest</Link> : null}
        {rows.length === ADMIN_LOG_PAGE && last ? (
          <Link href={`/admin/activity?before=${last.id}`}>Older</Link>
        ) : null}
      </div>
    </>
  );
}

export default function AdminActivityPage({ searchParams }: PageProps<"/admin/activity">) {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <ActivityInner searchParams={searchParams} />
    </Suspense>
  );
}
