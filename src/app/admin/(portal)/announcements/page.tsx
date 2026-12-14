import type { Metadata } from "next";
import { Suspense } from "react";

import { DataTable } from "@/components/data-table";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { adminCan } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { customerExportPages } from "@/server/admin/customers";
import { loadAnnouncements, type AnnouncementRow } from "@/server/admin/platform";
import { defaultAnnouncementEnd } from "@/server/admin/platform-schemas";
import { requireAdmin } from "@/server/admin/session";

import { AnnouncementForm, WithdrawAnnouncementButton } from "../_components/platform-forms";

export const metadata: Metadata = { title: "Announcements" };

const STATE: Record<
  AnnouncementRow["state"],
  { tone: "done" | "pending" | "partial"; text: string }
> = {
  live: { tone: "done", text: "Live" },
  scheduled: { tone: "pending", text: "Scheduled" },
  ended: { tone: "partial", text: "Ended" },
  withdrawn: { tone: "partial", text: "Withdrawn" },
};

/** The companies an announcement can be aimed at (at most 500, by name). */
async function companyOptions(): Promise<{ id: string; name: string }[]> {
  for await (const page of customerExportPages({})) {
    return page.map((r) => ({ id: r.id, name: r.name }));
  }
  return [];
}

async function AnnouncementsInner() {
  const admin = await requireAdmin("read");
  const canPost = adminCan(admin.role, "announce");
  const [rows, companies] = await Promise.all([
    loadAnnouncements(),
    canPost ? companyOptions() : Promise.resolve([]),
  ]);
  const defaultEnd = defaultAnnouncementEnd();
  return (
    <>
      <PageHeader
        title="Announcements"
        description="A banner managers see at the top of the customer app, from Metalira. Plain text, at most 5 live or scheduled. Each manager can dismiss it on their own browser."
      />
      {canPost ? (
        <section className="flex flex-col gap-3 rounded-xl border border-line p-4">
          <h2 className="m-0 type-h3">New announcement</h2>
          <AnnouncementForm companies={companies} defaultEnd={defaultEnd} />
        </section>
      ) : null}
      <DataTable
        caption="Announcements"
        rows={rows}
        getRowId={(r) => r.id}
        empty="No announcements in the last 90 days."
        columns={[
          {
            key: "title",
            header: "Announcement",
            cell: (r) => (
              <div className="flex max-w-md min-w-48 flex-col gap-0.5">
                <span className="font-semibold">
                  {r.level === "warning" ? "Warning: " : ""}
                  {r.title}
                </span>
                <span className="text-sm whitespace-pre-wrap">{r.body}</span>
              </div>
            ),
          },
          {
            key: "who",
            header: "Who sees it",
            cell: (r) =>
              r.audience === "all"
                ? "Every company"
                : r.companies.map((c) => c.name).join(", ") || "Chosen companies",
          },
          {
            key: "when",
            header: "When",
            cell: (r) => (
              <div className="flex flex-col text-sm">
                <span>From {formatDateTime(r.startsAt)}</span>
                <span>To {formatDateTime(r.endsAt)}</span>
              </div>
            ),
          },
          {
            key: "state",
            header: "State",
            cell: (r) => (
              <div className="flex flex-col gap-1">
                <Status tone={STATE[r.state].tone}>{STATE[r.state].text}</Status>
                <span className="text-xs text-fg-muted">
                  {r.createdByEmail ?? "An admin"}
                  {r.withdrawnByEmail ? `, withdrawn by ${r.withdrawnByEmail}` : ""}
                </span>
              </div>
            ),
          },
          {
            key: "actions",
            header: "",
            cell: (r) =>
              canPost && (r.state === "live" || r.state === "scheduled") ? (
                <WithdrawAnnouncementButton id={r.id} />
              ) : null,
          },
        ]}
      />
    </>
  );
}

export default function AdminAnnouncementsPage() {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <AnnouncementsInner />
    </Suspense>
  );
}
