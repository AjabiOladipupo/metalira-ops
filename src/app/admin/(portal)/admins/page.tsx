import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { ADMIN_ROLE_LABELS, adminCan } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { requireAdmin } from "@/server/admin/session";
import { loadAdminTeam, loadBanRequests, type AdminRequestRow } from "@/server/admin/team";

import { BanRequestActions } from "../customers/[id]/customer-actions";

import {
  AddAdminForm,
  CancelInviteForm,
  CancelRequestForm,
  ChangeRoleForm,
  ConfirmRequestForm,
  RemoveAdminForm,
  ResendInviteForm,
} from "./admin-forms";

export const metadata: Metadata = { title: "Admins" };

function Card({
  title,
  children,
  testId,
}: {
  title: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
      data-testid={testId}
    >
      <h2 className="m-0 type-h3">{title}</h2>
      {children}
    </section>
  );
}

function requestLine(r: AdminRequestRow): string {
  if (r.kind === "add")
    return `Add ${r.targetEmail} as ${r.role ? ADMIN_ROLE_LABELS[r.role] : "?"}`;
  if (r.kind === "remove") return `Remove ${r.targetEmail}`;
  const from = r.roleNow ? ADMIN_ROLE_LABELS[r.roleNow] : "?";
  const to = r.role ? ADMIN_ROLE_LABELS[r.role] : "?";
  return `Change ${r.targetEmail} from ${from} to ${to}`;
}

async function AdminsInner() {
  const me = await requireAdmin("read");
  const [team, bans] = await Promise.all([loadAdminTeam(), loadBanRequests()]);
  const manage = adminCan(me.role, "manage_admins");
  const several = team.admins.length > 1;

  return (
    <>
      <PageHeader
        title="Admins"
        description={`${team.admins.length} ${team.admins.length === 1 ? "admin" : "admins"}. ${
          several
            ? "Adding, changing or removing an admin needs a second admin to confirm."
            : "With one admin, changes apply at once."
        }`}
      />

      {team.requests.length > 0 ? (
        <Card
          title={`Waiting for a second admin (${team.requests.length})`}
          testId="admin-requests"
        >
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {team.requests.map((r) => (
              <li
                key={r.id}
                className="flex flex-col gap-2 rounded-lg bg-surface p-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-semibold break-all">{requestLine(r)}</span>
                  <span className="text-xs text-fg-muted">
                    Asked by {r.mine ? "you" : (r.requestedByEmail ?? "an admin")} on{" "}
                    {formatDateTime(r.requestedAt)}. Lapses {formatDateTime(r.expiresAt)}.
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {r.canConfirm ? <ConfirmRequestForm requestId={r.id} /> : null}
                  <CancelRequestForm requestId={r.id} mine={r.mine} />
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {bans.length > 0 ? (
        <Card
          title={`Bans waiting for a second admin (${bans.length})`}
          testId="admin-ban-requests"
        >
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {bans.map((b) => (
              <li
                key={b.id}
                className="flex flex-col gap-2 rounded-lg bg-surface p-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-semibold break-all">
                    Ban{" "}
                    <Link href={`/admin/customers/${b.organisationId}`}>
                      {b.organisationName ?? "a company"}
                    </Link>
                  </span>
                  <span className="text-sm">Reason: {b.reason}</span>
                  <span className="text-xs text-fg-muted">
                    Asked by {b.mine ? "you" : (b.requestedByEmail ?? "an admin")} on{" "}
                    {formatDateTime(b.requestedAt)}. Lapses {formatDateTime(b.expiresAt)}.
                  </span>
                </div>
                <BanRequestActions requestId={b.id} mine={b.mine} canConfirm={b.canConfirm} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card title="Admin team" testId="admin-team">
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {team.admins.map((a) => (
            <li
              key={a.userId}
              className="flex flex-col gap-3 rounded-lg border border-line p-3 lg:flex-row lg:items-start lg:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-semibold break-all">
                  {a.fullName ?? a.email}
                  {a.isMe ? " (you)" : ""}
                </span>
                {a.fullName ? <span className="text-sm break-all">{a.email}</span> : null}
                <span className="text-xs text-fg-muted">
                  {ADMIN_ROLE_LABELS[a.role]} since {formatDateTime(a.addedAt)}
                  {a.addedByEmail ? `, added by ${a.addedByEmail}` : ""}
                </span>
              </div>
              {manage && !a.isMe ? (
                <div className="flex flex-wrap items-end gap-3">
                  <ChangeRoleForm userId={a.userId} role={a.role} />
                  <RemoveAdminForm userId={a.userId} />
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>

      {team.invites.length > 0 ? (
        <Card title={`Invites (${team.invites.length})`} testId="admin-invites">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {team.invites.map((i) => (
              <li
                key={i.id}
                className="flex flex-col gap-2 rounded-lg border border-line p-3 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-semibold break-all">{i.email}</span>
                  <span className="text-xs text-fg-muted">
                    {ADMIN_ROLE_LABELS[i.role]}.{" "}
                    {!i.live
                      ? "Expired: add the person again."
                      : i.issueDue
                        ? "No link sent yet: press Resend."
                        : `Link sent ${i.sends} ${i.sends === 1 ? "time" : "times"}, works until ${formatDateTime(i.expiresAt)}.`}
                  </span>
                </div>
                {manage ? (
                  <div className="flex flex-wrap gap-2">
                    {i.live ? <ResendInviteForm inviteId={i.id} /> : null}
                    <CancelInviteForm inviteId={i.id} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {manage ? (
        <Card title="Invite an admin" testId="admin-add">
          <p className="m-0 text-sm text-fg-muted">
            For Metalira staff only. The person gets an email link that works for 7 days. They sign
            in (or choose a password), then set up an authenticator app.
          </p>
          <AddAdminForm />
        </Card>
      ) : (
        <p className="m-0 text-sm text-fg-muted">Only owner admins change the admin team.</p>
      )}
    </>
  );
}

export default function AdminAdminsPage() {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <AdminsInner />
    </Suspense>
  );
}
