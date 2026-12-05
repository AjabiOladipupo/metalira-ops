import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  isServicesCompany,
  loadDepositContracts,
  SERVICE_TYPE_OPTIONS,
} from "@/server/business/invoicing/deposits-data";
import { INVOICE_DRAFTERS } from "@/server/business/invoicing/invoices";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import { NewDepositForm } from "../_components/deposit-forms";

export const metadata: Metadata = { title: "New deposit invoice" };

/**
 * "New deposit invoice" (Freelancer pack FP.5): a services company's advance deposit, drafted
 * like any invoice and posted from its page. Owner, Finance and the operations manager.
 */
async function NewDepositPage() {
  const session = await getPageSession();
  if (!session?.active || !hasAnyPack(session.active.access, INVOICE_DRAFTERS)) {
    redirect(NO_ACCESS_PATH);
  }
  const { organisationId } = session.active;
  const supabase = await createServerSupabase();
  if (!(await isServicesCompany(supabase, organisationId))) redirect("/app/invoices");
  const contracts = await loadDepositContracts(supabase, organisationId);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <header className="flex flex-col gap-1.5">
        <Link href="/app/invoices" className="text-[13px] text-fg-muted">
          ← Invoices
        </Link>
        <h1 className="m-0 type-h1">New deposit invoice</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          Bills an advance deposit as a tax invoice, with VAT on it now. Deduct it later on the
          final invoice of the same contract.
        </p>
      </header>
      {contracts.length === 0 ? (
        <p className="m-0 text-sm">
          Add a contract for the client first: a deposit is billed on a draft or live contract.{" "}
          <Link href="/app/clients" className="underline">
            Clients
          </Link>
        </p>
      ) : (
        <NewDepositForm contracts={contracts} serviceTypes={SERVICE_TYPE_OPTIONS} />
      )}
    </div>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/invoices">
      <NewDepositPage />
    </RouteGate>
  );
}
