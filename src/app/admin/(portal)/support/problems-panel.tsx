import { ADMIN_REFUSALS } from "@/lib/admin/refusals";
import {
  CLIENT_EMAIL_KIND_LABELS,
  CLIENT_EMAIL_STATUS_LABELS,
  SUPPORT_STUCK_KEYS,
  SUPPORT_STUCK_LABELS,
} from "@/lib/admin/support";
import { formatDateTime } from "@/lib/dates";
import { loadSupportProblems } from "@/server/admin/support";
import type { SupportProblems } from "@/server/admin/support-schemas";

/**
 * Slice AP.5: what may be stuck in a company, for owner and support admins (counts and status
 * only: no amounts, names or addresses). On the support desk and the customer page.
 */

export function ProblemsBody({ p }: { p: SupportProblems }) {
  const stuck = SUPPORT_STUCK_KEYS.filter((k) => p.stuck[k].count > 0);
  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="support-problems">
      <div className="flex flex-col gap-1.5">
        <h3 className="m-0 text-sm font-semibold">Waiting longer than usual</h3>
        {stuck.length === 0 ? (
          <p className="m-0 text-fg-muted">Nothing stuck.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {stuck.map((k) => (
              <li key={k}>
                {p.stuck[k].count} · {SUPPORT_STUCK_LABELS[k]}
                {p.stuck[k].oldest ? ` (oldest ${formatDateTime(p.stuck[k].oldest)})` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <h3 className="m-0 text-sm font-semibold">Client emails that didn&apos;t go, 7 days</h3>
        {p.client_emails_7d.length === 0 ? (
          <p className="m-0 text-fg-muted">None.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {p.client_emails_7d.map((e) => (
              <li key={`${e.kind}-${e.status}`}>
                {e.count} · {CLIENT_EMAIL_KIND_LABELS[e.kind] ?? e.kind},{" "}
                {CLIENT_EMAIL_STATUS_LABELS[e.status] ?? e.status}
              </li>
            ))}
          </ul>
        )}
        <p className="m-0 text-xs text-fg-muted">
          Bounces aren&apos;t recorded. Sent in 7 days: {p.manager_emails_7d} manager emails,{" "}
          {p.team_invites_7d} team invites.
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <h3 className="m-0 text-sm font-semibold">
          Daily jobs that failed, 7 days (every company)
        </h3>
        {p.jobs_failed_7d.length === 0 ? (
          <p className="m-0 text-fg-muted">None.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {p.jobs_failed_7d.map((j) => (
              <li key={j.job}>
                {j.count} · {j.job}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export async function ProblemsPanel({ organisationId }: { organisationId: string }) {
  const result = await loadSupportProblems(organisationId);
  if (!result.ok) {
    return (
      <p className="m-0 text-sm" role="alert">
        {ADMIN_REFUSALS[result.code] ?? "The company's problems couldn't be read."}
      </p>
    );
  }
  return <ProblemsBody p={result.problems} />;
}
