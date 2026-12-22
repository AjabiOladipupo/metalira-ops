import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import { after } from "next/server";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { canSeeArea } from "@/lib/access";
import { canAccessHref } from "@/lib/nav";
import { bankCutoffText } from "@/lib/payroll/bank-cutoff";
import { getActiveCompany } from "@/server/identity/company-data";
import { sendAppliedBankChangeNotices } from "@/server/people/bank-change-notices";
import {
  applyDueBankChanges,
  loadBankChangeViewer,
  loadBankChanges,
  type BankChangeView,
  type BankChangeViewer,
} from "@/server/people/bank-changes";
import { loadHolidaysBefore, loadNextPayPeriod } from "@/server/payroll/next-pay-day";
import { peoplePageContext } from "@/server/people/page-context";
import { canSeePii } from "@/server/people/pii-access";
import { isStaffIdCorrector, loadStaffIdCorrections } from "@/server/people/staff-id-corrections";

import { RouteGate } from "../../_shell/slots";
import { BankChangeCard } from "../_components/bank-change-card";
import { plural } from "../_components/display";
import { StaffIdCorrectionCard } from "../_components/staff-id-correction-card";

export const metadata: Metadata = { title: "Bank-detail approvals" };

function Group({
  id,
  title,
  description,
  changes,
  viewer,
}: {
  id: string;
  title: string;
  description: string;
  changes: BankChangeView[];
  viewer: BankChangeViewer;
}) {
  if (changes.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4 border-t border-line pt-6">
      <div className="flex flex-col gap-1">
        <h2 id={id} className="m-0 type-h3">
          {title}
        </h2>
        <p className="m-0 text-sm text-fg-muted">{description}</p>
      </div>
      <div className="flex flex-col gap-3">
        {changes.map((change) => (
          <BankChangeCard key={change.id} change={change} viewer={viewer} showWorker />
        ))}
      </div>
    </section>
  );
}

async function Approvals() {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  // Changes whose hold has ended take effect before anything is shown (pg_cron does this too).
  await applyDueBankChanges(ctx.supabase, ctx.organisationId);
  after(() => sendAppliedBankChangeNotices(ctx.organisationId));

  const [changes, viewer, corrections, company] = await Promise.all([
    loadBankChanges(ctx.supabase, ctx.organisationId, { limit: 100 }),
    loadBankChangeViewer(
      ctx.supabase,
      ctx.organisationId,
      ctx.userId,
      ctx.access,
      canSeePii(ctx.access, "bank_account"),
    ),
    // Staff ID corrections waiting for a second person (slice 1.11): owner, admin and hr.
    isStaffIdCorrector(ctx.access)
      ? loadStaffIdCorrections(ctx.supabase, ctx.organisationId, { status: "pending" })
      : Promise.resolve([]),
    // A failed company read only drops the pay day line.
    getActiveCompany().catch(() => null),
  ]);
  const pending = changes.filter((c) => c.status === "pending");
  const onHold = changes.filter((c) => c.status === "approved");
  const decided = changes
    .filter((c) => c.status !== "pending" && c.status !== "approved")
    .slice(0, 20);

  // Slice 13.1: the last day an approval still reaches the coming pay day's bank file.
  let cutoff: string | null = null;
  if (pending.length > 0 && company?.modules.payroll && canSeeArea(ctx.access, "payroll")) {
    const { payDate } = await loadNextPayPeriod(
      ctx.supabase,
      ctx.organisationId,
      ctx.today,
      company.payCycleStartDay,
      company.payDay,
    );
    cutoff = bankCutoffText(
      ctx.today,
      payDate,
      await loadHolidaysBefore(ctx.supabase, ctx.organisationId, payDate),
    );
  }

  const title =
    pending.length === 0
      ? "No bank changes waiting"
      : `${plural(pending.length, "bank change", "bank changes")} waiting for approval`;

  return (
    <>
      <div className="flex flex-col gap-4">
        <PageHeader
          // Finance approves bank changes but can't open People: their parent is the dashboard.
          back={
            canAccessHref(ctx.access, "/app/people")
              ? { href: "/app/people", label: "People" }
              : { href: "/app", label: "dashboard" }
          }
          eyebrow="Bank-detail approvals"
          title={title}
          description={`Bank details change only when someone other than the requester approves, then wait 72 hours before payouts use them. ${
            viewer.isApprover
              ? "You can approve requests raised by others."
              : "Owner, HR or finance approve; you can see the requests."
          }`}
        />
      </div>

      {cutoff ? (
        <p className="m-0 text-sm" data-testid="bank-cutoff">
          {cutoff}
        </p>
      ) : null}

      {corrections.length > 0 ? (
        <section
          aria-labelledby="staff-id-corrections"
          className="flex min-w-0 flex-col gap-4 border-t border-line pt-6"
        >
          <div className="flex flex-col gap-1">
            <h2 id="staff-id-corrections" className="m-0 type-h3">
              Staff ID corrections ({corrections.length})
            </h2>
            <p className="m-0 text-sm text-fg-muted">
              {say(
                "A typo fix to {an employee}'s staff ID, before any clock-ins or pay. Someone other than the requester approves it.",
              )}
            </p>
          </div>
          <div className="flex flex-col gap-3">
            {corrections.map((correction) => (
              <StaffIdCorrectionCard
                key={correction.id}
                correction={correction}
                viewer={{
                  userId: ctx.userId,
                  canDecide: true,
                  ownWorkerIds: viewer.ownWorkerIds,
                }}
                showWorker
              />
            ))}
          </div>
        </section>
      ) : null}

      {changes.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="no-approvals" decorative />}
          message={say(
            "No bank changes yet. Changes raised on {an employee}'s page appear here for a second person to approve.",
          )}
          noAction={say("Changes start on {an employee}'s page; there is nothing to start here.")}
          help="bank-detail-changes"
        />
      ) : null}

      <Group
        id="pending"
        title={`Waiting for approval (${pending.length})`}
        description={say(
          "Check the new account against the {employee}'s own letter or statement before you approve.",
        )}
        changes={pending}
        viewer={viewer}
      />
      <Group
        id="on-hold"
        title={`On hold (${onHold.length})`}
        description={say(
          "Approved, and waiting out the 72 hours. Stop a change here if the {employee} did not ask for it.",
        )}
        changes={onHold}
        viewer={viewer}
      />
      <Group
        id="decided"
        title="Recent decisions"
        description="The last 20 changes that were applied, rejected, stopped or withdrawn."
        changes={decided}
        viewer={viewer}
      />
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/approvals">
      <Approvals />
    </RouteGate>
  );
}
