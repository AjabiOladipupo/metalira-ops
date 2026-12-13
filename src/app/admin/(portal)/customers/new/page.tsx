import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { requireAdmin } from "@/server/admin/session";

import { ProvisionForm } from "./provision-form";

export const metadata: Metadata = { title: "New company" };

async function NewCompanyInner() {
  await requireAdmin("provision");
  return (
    <>
      <PageHeader
        back={{ href: "/admin/customers", label: "Customers" }}
        title="New company"
        description="Sets up a company with no owner yet and emails the owner an invite. At most 20 a day."
      />
      <ProvisionForm />
    </>
  );
}

/** Slice AP.3: provisioning a company (owner admins). */
export default function AdminNewCompanyPage() {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <NewCompanyInner />
    </Suspense>
  );
}
