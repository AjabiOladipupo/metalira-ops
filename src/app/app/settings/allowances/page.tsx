import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { listPayItems } from "@/server/payroll/pay-items";

import { RouteGate } from "../../_shell/slots";
import { AddAllowanceForm, RetireAllowanceForm } from "./allowance-forms";

export const metadata: Metadata = { title: "Named allowances" };

const PATH = "/app/settings/allowances";

async function Allowances() {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const items = await listPayItems(await createServerSupabase(), active.organisationId);
  return (
    <>
      {items.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          No named allowances yet. Basic, housing, transport and other allowances work as they do
          now. Add one, such as Night allowance, and it appears by name on each payslip.
        </p>
      ) : (
        <ul className="m-0 flex max-w-xl list-none flex-col p-0">
          {items.map((i) => (
            <li
              key={i.id}
              className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3"
            >
              <span className="flex flex-col">
                <span className="font-semibold break-words">{i.name}</span>
                <span className="text-sm text-fg-muted">
                  {i.pensionable ? "In pensionable pay" : "Not in pensionable pay"}
                  {i.retired ? " · Retired" : ""}
                </span>
              </span>
              <RetireAllowanceForm itemId={i.id} name={i.name} retired={i.retired} />
            </li>
          ))}
        </ul>
      )}
      <AddAllowanceForm />
      <p className="m-0 max-w-xl text-sm text-fg-muted">
        Set each person&apos;s monthly amount on their Pay tab, with the date it starts. Allowances
        are taxed, count for NSITF and are never in the NHF base. They are pensionable only if you
        tick it because the contract says so. A name and its pension setting can&apos;t change:
        retire it and add another. Retiring stops new use; anyone who already has it keeps it until
        you save a new pay rate without it. Confirm unusual cases with a tax adviser.
      </p>
    </>
  );
}

/** Settings > Named allowances (slice 3.6). */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Named allowances"
          description="Pay items of your own, shown by name on payslips."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Allowances />
        </Suspense>
      </div>
    </RouteGate>
  );
}
